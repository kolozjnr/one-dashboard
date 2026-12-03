'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TikTokAdapter } = require('../dist/modules/integrations/tiktok.adapter.js');

const BASE_ENV = {
  TIKTOK_CLIENT_KEY: 'client-key',
  TIKTOK_CLIENT_SECRET: 'client-secret',
};

function makeAdapter(overrides = {}) {
  const values = { ...BASE_ENV, ...overrides };
  return new TikTokAdapter({ get: (key) => values[key] });
}

async function withMockTikTokTokenResponse(body, run) {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    return { result: await run(), calls };
  } finally {
    global.fetch = originalFetch;
  }
}

test('localhost redirect resolves to Desktop Login Kit', () => {
  const adapter = makeAdapter({ TIKTOK_REDIRECT_URI: 'http://localhost:3000/auth/tiktok/callback' });
  assert.equal(adapter.platform, 'desktop');
});

test('loopback IP redirect resolves to Desktop Login Kit', () => {
  const adapter = makeAdapter({ TIKTOK_REDIRECT_URI: 'http://127.0.0.1:3000/auth/tiktok/callback' });
  assert.equal(adapter.platform, 'desktop');
});

test('https redirect resolves to Web Login Kit', () => {
  const adapter = makeAdapter({ TIKTOK_REDIRECT_URI: 'https://app.example.com/auth/tiktok/callback' });
  assert.equal(adapter.platform, 'web');
});

test('explicit platform override wins over redirect inference', () => {
  const web = makeAdapter({
    TIKTOK_REDIRECT_URI: 'http://localhost:3000/auth/tiktok/callback',
    TIKTOK_LOGIN_KIT_PLATFORM: 'web',
  });
  const desktop = makeAdapter({
    TIKTOK_REDIRECT_URI: 'https://app.example.com/auth/tiktok/callback',
    TIKTOK_LOGIN_KIT_PLATFORM: 'desktop',
  });
  assert.equal(web.platform, 'web');
  assert.equal(desktop.platform, 'desktop');
});

test('Desktop authorization URL uses a hex code_challenge and S256', () => {
  const adapter = makeAdapter({ TIKTOK_REDIRECT_URI: 'http://localhost:3000/auth/tiktok/callback' });
  const options = adapter.prepareAuthorization();
  assert.match(options.codeVerifier, /^[A-Za-z0-9_-]{43}$/);

  const url = new URL(adapter.buildAuthorizeUrl('signed-state', options));
  assert.equal(url.origin, 'https://www.tiktok.com');
  assert.equal(url.pathname, '/v2/auth/authorize/');
  assert.equal(url.searchParams.get('client_key'), 'client-key');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:3000/auth/tiktok/callback');
  assert.equal(url.searchParams.get('state'), 'signed-state');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.match(url.searchParams.get('code_challenge'), /^[0-9a-f]{64}$/);
  assert.equal(
    url.searchParams.get('code_challenge'),
    require('node:crypto').createHash('sha256').update(options.codeVerifier, 'utf8').digest('hex'),
  );
});

test('Web authorization URL sends no PKCE parameters', () => {
  const adapter = makeAdapter({ TIKTOK_REDIRECT_URI: 'https://app.example.com/auth/tiktok/callback' });
  assert.deepEqual(adapter.prepareAuthorization(), {});

  const url = new URL(adapter.buildAuthorizeUrl('signed-state', {}));
  assert.equal(url.searchParams.get('client_key'), 'client-key');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://app.example.com/auth/tiktok/callback');
  assert.equal(url.searchParams.has('code_challenge'), false);
  assert.equal(url.searchParams.has('code_challenge_method'), false);
});

test('Desktop token exchange sends the original code_verifier', async () => {
  const adapter = makeAdapter({ TIKTOK_REDIRECT_URI: 'http://localhost:3000/auth/tiktok/callback' });
  const options = adapter.prepareAuthorization();

  const { result, calls } = await withMockTikTokTokenResponse(
    {
      access_token: 'access-token',
      expires_in: 7200,
      refresh_token: 'refresh-token',
      refresh_expires_in: 15552000,
      open_id: 'open-id',
      scope: 'user.info.basic',
      token_type: 'Bearer',
    },
    () => adapter.exchangeCode('auth-code', options),
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://open.tiktokapis.com/v2/oauth/token/');
  const body = new URLSearchParams(calls[0].init.body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code'), 'auth-code');
  assert.equal(body.get('redirect_uri'), 'http://localhost:3000/auth/tiktok/callback');
  assert.equal(body.get('code_verifier'), options.codeVerifier);
  assert.equal(body.get('client_secret'), 'client-secret');

  assert.equal(result.accessToken, 'access-token');
  assert.equal(result.refreshToken, 'refresh-token');
  assert.ok(result.refreshTokenExpiresAt instanceof Date);
});

test('Web token exchange omits code_verifier', async () => {
  const adapter = makeAdapter({ TIKTOK_REDIRECT_URI: 'https://app.example.com/auth/tiktok/callback' });

  const { calls } = await withMockTikTokTokenResponse(
    {
      access_token: 'access-token',
      expires_in: 7200,
      refresh_token: 'refresh-token',
      refresh_expires_in: 15552000,
      open_id: 'open-id',
      scope: 'user.info.basic',
      token_type: 'Bearer',
    },
    () => adapter.exchangeCode('auth-code', {}),
  );

  const body = new URLSearchParams(calls[0].init.body);
  assert.equal(body.has('code_verifier'), false);
  assert.equal(body.get('redirect_uri'), 'https://app.example.com/auth/tiktok/callback');
});

test('Desktop token exchange rejects a missing verifier before calling TikTok', async () => {
  const adapter = makeAdapter({ TIKTOK_REDIRECT_URI: 'http://localhost:3000/auth/tiktok/callback' });
  await assert.rejects(() => adapter.exchangeCode('auth-code', {}), /sign-in link is invalid/i);
});
