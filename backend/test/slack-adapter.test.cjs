'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SlackAdapter } = require('../dist/modules/integrations/slack.adapter.js');

const BASE_ENV = {
  SLACK_CLIENT_ID: 'slack-client',
  SLACK_CLIENT_SECRET: 'slack-secret',
  APP_BASE_URL: 'https://app.example.com',
};

function makeAdapter(overrides = {}) {
  const values = { ...BASE_ENV, ...overrides };
  return new SlackAdapter({ get: (key) => values[key] });
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

async function withMockFetch(handler, run) {
  const original = global.fetch;
  const calls = [];
  global.fetch = async (url, init) => {
    const call = { url: String(url), init };
    calls.push(call);
    return handler(call);
  };
  try {
    return { result: await run(), calls };
  } finally {
    global.fetch = original;
  }
}

test('Slack authorization requests only user scopes (workspace + public channels)', () => {
  const adapter = makeAdapter();
  const url = new URL(adapter.buildAuthorizeUrl('signed-state'));
  assert.equal(url.origin, 'https://slack.com');
  assert.equal(url.pathname, '/oauth/v2/authorize');
  assert.equal(url.searchParams.get('client_id'), 'slack-client');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://app.example.com/auth/slack/callback');
  assert.equal(url.searchParams.get('state'), 'signed-state');
  assert.deepEqual(url.searchParams.get('user_scope').split(','), ['team:read', 'channels:read']);
  // No bot `scope` parameter: the grant must reflect the person's visibility.
  assert.equal(url.searchParams.get('scope'), null);
  assert.ok(!url.searchParams.get('user_scope').match(/history|groups:read|im:read|mpim:read|users:read/));
});

test('Slack activity opt-in adds channels:history and nothing else', () => {
  const adapter = makeAdapter();
  const url = new URL(adapter.buildAuthorizeUrl('state', { includeActivity: true }));
  assert.deepEqual(url.searchParams.get('user_scope').split(','), [
    'team:read',
    'channels:read',
    'channels:history',
  ]);
});

test('Slack exchange stores the USER token, not the bot token', async () => {
  const adapter = makeAdapter();
  const { result, calls } = await withMockFetch(
    () =>
      json({
        ok: true,
        access_token: 'xoxb-bot-token',
        scope: 'bot-scope',
        authed_user: { id: 'U1', access_token: 'xoxp-user-token', scope: 'team:read,channels:read' },
      }),
    () => adapter.exchangeCode('auth-code'),
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://slack.com/api/oauth.v2.access');
  const body = new URLSearchParams(calls[0].init.body);
  assert.equal(body.get('code'), 'auth-code');
  assert.equal(body.get('client_id'), 'slack-client');
  assert.equal(body.get('client_secret'), 'slack-secret');
  assert.equal(body.get('redirect_uri'), 'https://app.example.com/auth/slack/callback');

  assert.equal(result.accessToken, 'xoxp-user-token');
  assert.equal(result.expiresAt, null);
  assert.deepEqual(result.scopes, ['team:read', 'channels:read']);
});

test('Slack refresh uses the rotating-token grant and keeps the bag', async () => {
  const adapter = makeAdapter();
  const { result, calls } = await withMockFetch(
    () => json({ ok: true, access_token: 'xoxb-new', refresh_token: 'refresh-2', expires_in: 3600 }),
    () => adapter.refresh({ accessToken: 'xoxb-old', refreshToken: 'refresh-1', scopes: 'channels:read' }),
  );
  const body = new URLSearchParams(calls[0].init.body);
  assert.equal(calls[0].url, 'https://slack.com/api/oauth.v2.access');
  assert.equal(body.get('grant_type'), 'refresh_token');
  assert.equal(body.get('refresh_token'), 'refresh-1');
  assert.equal(result.accessToken, 'xoxb-new');
  assert.equal(result.refreshToken, 'refresh-2');
  assert.equal(result.scopes, 'channels:read');
});

test('Slack discovery uses auth.test + team.info and yields one workspace', async () => {
  const adapter = makeAdapter();
  const { result, calls } = await withMockFetch((call) => {
    const url = new URL(call.url);
    if (url.pathname === '/api/auth.test') {
      return json({ ok: true, team_id: 'T123', team: 'Acme', url: 'https://acme.slack.com/' });
    }
    if (url.pathname === '/api/team.info') {
      return json({ ok: true, team: { id: 'T123', name: 'Acme Inc', domain: 'acme' } });
    }
    return json({ ok: false, error: 'unknown_method' }, 200);
  }, () => adapter.discoverAccounts('xoxp-user-token'));

  assert.equal(calls.length, 2);
  for (const call of calls) assert.equal(call.init.headers.authorization, 'Bearer xoxp-user-token');

  assert.equal(result.length, 1);
  assert.equal(result[0].providerAccountId, 'T123');
  assert.equal(result[0].kind, 'SLACK_WORKSPACE');
  assert.equal(result[0].displayName, 'Acme Inc');
  assert.equal(result[0].username, 'acme');
  assert.equal(result[0].profileUrl, 'https://acme.slack.com/');
});

test('Slack surfaces token loss as AUTH (HTTP 200 with ok:false)', async () => {
  const adapter = makeAdapter();
  await assert.rejects(
    () => withMockFetch(() => json({ ok: false, error: 'invalid_auth' }), () => adapter.discoverAccounts('bad-token')),
    (error) => error.kind === 'AUTH',
  );
});
