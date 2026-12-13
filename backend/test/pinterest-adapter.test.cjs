'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PinterestAdapter, PINTEREST_AD_ACCOUNT_PREFIX } = require('../dist/modules/integrations/pinterest.adapter.js');

const BASE_ENV = {
  PINTEREST_CLIENT_ID: 'pin-client',
  PINTEREST_CLIENT_SECRET: 'pin-secret',
  APP_BASE_URL: 'https://app.example.com',
};

function makeAdapter(overrides = {}) {
  const values = { ...BASE_ENV, ...overrides };
  return new PinterestAdapter({ get: (key) => values[key] });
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

test('Pinterest authorization requests organic scopes only by default', () => {
  const adapter = makeAdapter();
  const url = new URL(adapter.buildAuthorizeUrl('signed-state'));
  assert.equal(url.origin, 'https://www.pinterest.com');
  assert.equal(url.pathname, '/oauth/');
  assert.equal(url.searchParams.get('client_id'), 'pin-client');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://app.example.com/auth/pinterest/callback');
  assert.deepEqual(url.searchParams.get('scope').split(','), [
    'user_accounts:read',
    'boards:read',
    'pins:read',
  ]);
});

test('Pinterest ads scope is only added when includeAds is set', () => {
  const adapter = makeAdapter();
  const url = new URL(adapter.buildAuthorizeUrl('signed-state', { includeAds: true }));
  assert.deepEqual(url.searchParams.get('scope').split(','), [
    'user_accounts:read',
    'boards:read',
    'pins:read',
    'ads:read',
  ]);
  assert.ok(adapter.requestedScopes().includes('ads:read') === false);
});

test('Pinterest token exchange uses HTTP Basic and form fields', async () => {
  const adapter = makeAdapter();
  const { result, calls } = await withMockFetch(
    () => json({ access_token: 'pin-access', expires_in: 2592000, refresh_token: 'pin-refresh', scope: 'user_accounts:read,pins:read' }),
    () => adapter.exchangeCode('auth-code'),
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.pinterest.com/v5/oauth/token');
  assert.equal(
    calls[0].init.headers.authorization,
    `Basic ${Buffer.from('pin-client:pin-secret').toString('base64')}`,
  );
  const body = new URLSearchParams(calls[0].init.body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code'), 'auth-code');
  assert.equal(body.get('redirect_uri'), 'https://app.example.com/auth/pinterest/callback');
  assert.equal(result.accessToken, 'pin-access');
  assert.equal(result.refreshToken, 'pin-refresh');
  assert.deepEqual(result.scopes, ['user_accounts:read', 'pins:read']);
});

test('Pinterest refresh without a refresh token requires reauthorization', async () => {
  const adapter = makeAdapter();
  await assert.rejects(() => adapter.refresh({ accessToken: 'expired' }), (error) => error.code === 'NEEDS_REAUTH');
});

test('Pinterest discovery reads the user account and skips ad accounts without ads:read', async () => {
  const adapter = makeAdapter();
  const { result, calls } = await withMockFetch(
    () => json({ id: 'user-1', username: 'deepcypher', account_type: 'BUSINESS', follower_count: 1200 }),
    () => adapter.discoverAccounts('pin-access', { accessToken: 'pin-access', scopes: 'user_accounts:read,pins:read' }),
  );

  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.origin, 'https://api.pinterest.com');
  assert.equal(url.pathname, '/v5/user_account');
  assert.equal(calls[0].init.headers.authorization, 'Bearer pin-access');

  assert.equal(result.length, 1);
  assert.equal(result[0].providerAccountId, 'user-1');
  assert.equal(result[0].kind, 'PINTEREST_ACCOUNT');
  assert.equal(result[0].displayName, '@deepcypher');
  assert.equal(result[0].accountType, 'BUSINESS');
});

test('Pinterest discovery adds ad accounts when ads:read was granted', async () => {
  const adapter = makeAdapter();
  const { result, calls } = await withMockFetch((call) => {
    const url = new URL(call.url);
    if (url.pathname === '/v5/user_account') return json({ id: 'user-1', username: 'deepcypher' });
    if (url.pathname === '/v5/ad_accounts') {
      return json({ items: [{ id: '5497', name: 'Acme Ads', currency: 'USD', permissions: ['ADMIN'] }] });
    }
    return json({}, 404);
  }, () =>
    adapter.discoverAccounts('pin-access', { accessToken: 'pin-access', scopes: 'user_accounts:read,ads:read' }),
  );

  assert.equal(result.length, 2);
  assert.equal(result[1].providerAccountId, `${PINTEREST_AD_ACCOUNT_PREFIX}5497`);
  assert.equal(result[1].kind, 'PINTEREST_AD_ACCOUNT');
  assert.equal(result[1].displayName, 'Acme Ads');
  assert.deepEqual(result[1].tasks, ['ADMIN']);
});

test('Pinterest ad-account discovery is skipped on a 403 but a 401 surfaces', async () => {
  const adapter = makeAdapter();
  await withMockFetch((call) => {
    const url = new URL(call.url);
    if (url.pathname === '/v5/user_account') return json({ id: 'user-1', username: 'deepcypher' });
    return json({ code: 403, message: 'Not approved' }, 403);
  }, async () => {
    const accounts = await adapter.discoverAccounts('pin-access', { accessToken: 'pin-access', scopes: 'ads:read' });
    assert.equal(accounts.length, 1);
  });

  await withMockFetch((call) => {
    const url = new URL(call.url);
    if (url.pathname === '/v5/user_account') return json({ id: 'user-1', username: 'deepcypher' });
    return json({ code: 401, message: 'Invalid token' }, 401);
  }, async () => {
    await assert.rejects(
      () => adapter.discoverAccounts('pin-access', { accessToken: 'pin-access', scopes: 'ads:read' }),
      (error) => error.kind === 'AUTH',
    );
  });
});
