'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ThreadsAdapter } = require('../dist/modules/integrations/threads.adapter.js');

const BASE_ENV = {
  THREADS_APP_ID: 'th-app',
  THREADS_APP_SECRET: 'th-secret',
  APP_BASE_URL: 'https://app.example.com',
};

function makeAdapter(overrides = {}) {
  const values = { ...BASE_ENV, ...overrides };
  return new ThreadsAdapter({ get: (key) => values[key] });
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

test('Threads authorization requests only basic + insights scopes', () => {
  const adapter = makeAdapter();
  const url = new URL(adapter.buildAuthorizeUrl('signed-state'));
  assert.equal(url.origin, 'https://threads.com');
  assert.equal(url.pathname, '/oauth/authorize');
  assert.equal(url.searchParams.get('client_id'), 'th-app');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://app.example.com/auth/threads/callback');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.deepEqual(url.searchParams.get('scope').split(','), [
    'threads_basic',
    'threads_manage_insights',
  ]);
  assert.ok(!url.searchParams.get('scope').includes('publish'));
});

test('Threads exchange sends the short-lived token to the long-lived endpoint', async () => {
  const adapter = makeAdapter();
  const { result, calls } = await withMockFetch((call) => {
    const url = new URL(call.url);
    if (url.pathname === '/oauth/access_token') {
      return json({ access_token: 'short-token', expires_in: 3600, user_id: '42' });
    }
    if (url.pathname === '/access_token') {
      return json({ access_token: 'long-token', expires_in: 5183944 });
    }
    return json({}, 404);
  }, () => adapter.exchangeCode('auth-code'));

  assert.equal(calls.length, 2);
  const first = new URLSearchParams(calls[0].init.body);
  assert.equal(calls[0].url, 'https://graph.threads.net/oauth/access_token');
  assert.equal(first.get('grant_type'), 'authorization_code');
  assert.equal(first.get('client_secret'), 'th-secret');
  assert.equal(first.get('code'), 'auth-code');

  const second = new URL(calls[1].url);
  assert.equal(second.pathname, '/access_token');
  assert.equal(second.searchParams.get('grant_type'), 'th_exchange_token');
  assert.equal(second.searchParams.get('access_token'), 'short-token');
  assert.equal(result.accessToken, 'long-token');
});

test('Threads refresh uses th_refresh_token and keeps the existing bag', async () => {
  const adapter = makeAdapter();
  const { result, calls } = await withMockFetch(
    () => json({ access_token: 'refreshed', expires_in: 5183944 }),
    () => adapter.refresh({ accessToken: 'old', scopes: 'threads_basic,threads_manage_insights' }),
  );
  const url = new URL(calls[0].url);
  assert.equal(url.pathname, '/refresh_access_token');
  assert.equal(url.searchParams.get('grant_type'), 'th_refresh_token');
  assert.equal(url.searchParams.get('access_token'), 'old');
  assert.equal(result.accessToken, 'refreshed');
  assert.equal(result.scopes, 'threads_basic,threads_manage_insights');
});

test('Threads discovery reads the profile fields and builds the public URL', async () => {
  const adapter = makeAdapter();
  const { result, calls } = await withMockFetch(
    () => json({ id: '1789', username: 'deepcypher', name: 'Deepcypher' }),
    () => adapter.discoverAccounts('long-token'),
  );

  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.origin, 'https://graph.threads.net');
  assert.equal(url.pathname, '/v1.0/me');
  assert.equal(url.searchParams.get('fields'), 'id,username,name,threads_profile_picture_url,threads_biography');
  assert.equal(calls[0].init.headers.authorization, 'Bearer long-token');

  assert.equal(result.length, 1);
  assert.equal(result[0].providerAccountId, '1789');
  assert.equal(result[0].kind, 'THREADS_ACCOUNT');
  assert.equal(result[0].displayName, 'Deepcypher');
  assert.equal(result[0].username, 'deepcypher');
  assert.equal(result[0].profileUrl, 'https://www.threads.net/@deepcypher');
});
