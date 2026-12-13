'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SpotifyAdapter } = require('../dist/modules/integrations/spotify.adapter.js');

const BASE_ENV = {
  SPOTIFY_CLIENT_ID: 'spotify-client',
  SPOTIFY_CLIENT_SECRET: 'spotify-secret',
  APP_BASE_URL: 'https://app.example.com',
};

function makeAdapter(overrides = {}) {
  const values = { ...BASE_ENV, ...overrides };
  return new SpotifyAdapter({ get: (key) => values[key] });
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

test('Spotify authorization uses the read-only library/listening scopes', () => {
  const adapter = makeAdapter();
  const url = new URL(adapter.buildAuthorizeUrl('signed-state'));
  assert.equal(url.origin, 'https://accounts.spotify.com');
  assert.equal(url.pathname, '/authorize');
  assert.equal(url.searchParams.get('client_id'), 'spotify-client');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://app.example.com/auth/spotify/callback');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('state'), 'signed-state');
  assert.deepEqual(url.searchParams.get('scope').split(' '), [
    'user-read-private',
    'playlist-read-private',
    'user-library-read',
    'user-top-read',
    'user-read-recently-played',
  ]);
  // No write scopes, and no artist-analytics scope exists to request.
  assert.ok(!url.searchParams.get('scope').match(/modify|write|streaming/));
});

test('Spotify token exchange uses HTTP Basic and stores the refresh token', async () => {
  const adapter = makeAdapter();
  const { result, calls } = await withMockFetch(
    () => json({ access_token: 'access-1', expires_in: 3600, refresh_token: 'refresh-1', scope: 'user-read-private playlist-read-private' }),
    () => adapter.exchangeCode('auth-code'),
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://accounts.spotify.com/api/token');
  const body = new URLSearchParams(calls[0].init.body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code'), 'auth-code');
  assert.equal(body.get('redirect_uri'), 'https://app.example.com/auth/spotify/callback');
  const expectedBasic = `Basic ${Buffer.from('spotify-client:spotify-secret').toString('base64')}`;
  assert.equal(calls[0].init.headers.authorization, expectedBasic);

  assert.equal(result.accessToken, 'access-1');
  assert.equal(result.refreshToken, 'refresh-1');
  assert.deepEqual(result.scopes, ['user-read-private', 'playlist-read-private']);
  assert.ok(result.expiresAt instanceof Date);
});

test('Spotify refresh keeps the existing refresh token (Spotify does not rotate it)', async () => {
  const adapter = makeAdapter();
  const { result, calls } = await withMockFetch(
    () => json({ access_token: 'access-2', expires_in: 3600 }),
    () => adapter.refresh({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      tokenExpiresAt: new Date().toISOString(),
      scopes: 'user-read-private,playlist-read-private',
    }),
  );
  const body = new URLSearchParams(calls[0].init.body);
  assert.equal(calls[0].url, 'https://accounts.spotify.com/api/token');
  assert.equal(body.get('grant_type'), 'refresh_token');
  assert.equal(body.get('refresh_token'), 'refresh-1');
  assert.equal(result.accessToken, 'access-2');
  assert.equal(result.refreshToken, 'refresh-1');
  assert.equal(result.scopes, 'user-read-private,playlist-read-private');
});

test('Spotify discovery reads /v1/me and builds the account', async () => {
  const adapter = makeAdapter();
  const { result, calls } = await withMockFetch(
    () =>
      json({
        id: 'listener42',
        display_name: 'Listener',
        product: 'premium',
        followers: { total: 12 },
        external_urls: { spotify: 'https://open.spotify.com/user/listener42' },
      }),
    () => adapter.discoverAccounts('access-1'),
  );

  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.origin, 'https://api.spotify.com');
  assert.equal(url.pathname, '/v1/me');
  assert.equal(calls[0].init.headers.authorization, 'Bearer access-1');

  assert.equal(result.length, 1);
  assert.equal(result[0].providerAccountId, 'listener42');
  assert.equal(result[0].kind, 'SPOTIFY_ACCOUNT');
  assert.equal(result[0].displayName, 'Listener');
  assert.equal(result[0].accountType, 'Spotify premium');
  assert.equal(result[0].profileUrl, 'https://open.spotify.com/user/listener42');
});

test('Spotify is NOT configured without its own client credentials', () => {
  const adapter = makeAdapter({ SPOTIFY_CLIENT_ID: '', SPOTIFY_CLIENT_SECRET: '' });
  assert.equal(adapter.configured, false);
  assert.throws(() => adapter.buildAuthorizeUrl('state'), /SPOTIFY_CLIENT_ID/);
});
