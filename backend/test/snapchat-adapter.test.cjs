'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  SnapchatPublicProfileAdapter,
  SnapchatAdsAdapter,
} = require('../dist/modules/integrations/snapchat.adapter.js');

const BASE_ENV = {
  SNAPCHAT_PROFILE_CLIENT_ID: 'profile-client',
  SNAPCHAT_PROFILE_CLIENT_SECRET: 'profile-secret',
  SNAPCHAT_ADS_CLIENT_ID: 'ads-client',
  SNAPCHAT_ADS_CLIENT_SECRET: 'ads-secret',
  APP_BASE_URL: 'https://app.example.com',
};

function makeProfile(overrides = {}) {
  const values = { ...BASE_ENV, ...overrides };
  return new SnapchatPublicProfileAdapter({ get: (key) => values[key] });
}

function makeAds(overrides = {}) {
  const values = { ...BASE_ENV, ...overrides };
  return new SnapchatAdsAdapter({ get: (key) => values[key] });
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

test('Snapchat products request separate scopes from the same callback', () => {
  const profile = new URL(makeProfile().buildAuthorizeUrl('signed-state'));
  assert.equal(profile.origin, 'https://accounts.snapchat.com');
  assert.equal(profile.pathname, '/login/oauth2/authorize');
  assert.equal(profile.searchParams.get('client_id'), 'profile-client');
  assert.equal(profile.searchParams.get('redirect_uri'), 'https://app.example.com/auth/snapchat/callback');
  assert.equal(profile.searchParams.get('scope'), 'snapchat-profile-api');

  const ads = new URL(makeAds().buildAuthorizeUrl('signed-state'));
  assert.equal(ads.searchParams.get('client_id'), 'ads-client');
  assert.equal(ads.searchParams.get('scope'), 'snapchat-marketing-api');
});

test('Snapchat product credentials fall back to the shared app pair', () => {
  const profile = makeProfile({
    SNAPCHAT_PROFILE_CLIENT_ID: '',
    SNAPCHAT_PROFILE_CLIENT_SECRET: '',
    SNAPCHAT_CLIENT_ID: 'shared-client',
    SNAPCHAT_CLIENT_SECRET: 'shared-secret',
  });
  const url = new URL(profile.buildAuthorizeUrl('signed-state'));
  assert.equal(url.searchParams.get('client_id'), 'shared-client');
});

test('Snapchat token exchange uses form credentials and stores the refresh token', async () => {
  const profile = makeProfile();
  const { result, calls } = await withMockFetch(
    () => json({ access_token: 'snap-access', expires_in: 3600, refresh_token: 'snap-refresh', scope: 'snapchat-profile-api' }),
    () => profile.exchangeCode('auth-code'),
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://accounts.snapchat.com/login/oauth2/access_token');
  const body = new URLSearchParams(calls[0].init.body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('client_id'), 'profile-client');
  assert.equal(body.get('client_secret'), 'profile-secret');
  assert.equal(body.get('redirect_uri'), 'https://app.example.com/auth/snapchat/callback');
  assert.equal(result.accessToken, 'snap-access');
  assert.equal(result.refreshToken, 'snap-refresh');
  assert.deepEqual(result.scopes, ['snapchat-profile-api']);
});

test('Snapchat refresh rotates the refresh token', async () => {
  const ads = makeAds();
  const { result, calls } = await withMockFetch(
    () => json({ access_token: 'new-access', expires_in: 3600, refresh_token: 'rotated' }),
    () => ads.refresh({ accessToken: 'old', refreshToken: 'old-refresh' }),
  );
  const body = new URLSearchParams(calls[0].init.body);
  assert.equal(body.get('grant_type'), 'refresh_token');
  assert.equal(body.get('refresh_token'), 'old-refresh');
  assert.equal(result.accessToken, 'new-access');
  assert.equal(result.refreshToken, 'rotated');
});

test('Snapchat Public Profile discovery reads my_profile', async () => {
  const profile = makeProfile();
  const { result, calls } = await withMockFetch(
    () =>
      json({
        request_status: 'success',
        public_profile: {
          id: 'profile-1',
          display_name: 'Deepcypher',
          snap_user_name: 'deepcypher',
          profile_tier: 'PUBLIC',
        },
      }),
    () => profile.discoverAccounts('snap-access'),
  );

  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.origin, 'https://businessapi.snapchat.com');
  assert.equal(url.pathname, '/v1/public_profiles/my_profile');
  assert.equal(calls[0].init.headers.authorization, 'Bearer snap-access');

  assert.equal(result.length, 1);
  assert.equal(result[0].providerAccountId, 'profile-1');
  assert.equal(result[0].kind, 'SNAPCHAT_PUBLIC_PROFILE');
  assert.equal(result[0].displayName, 'Deepcypher');
  assert.equal(result[0].profileUrl, 'https://www.snapchat.com/@deepcypher');
});

test('Snapchat Ads discovery lists ad accounts inside organizations', async () => {
  const ads = makeAds();
  const { result, calls } = await withMockFetch(
    () =>
      json({
        request_status: 'success',
        organizations: [
          {
            sub_request_status: 'success',
            organization: {
              id: 'org-1',
              name: 'Acme',
              ad_accounts: [
                { id: 'ad-1', name: 'Acme Ads', currency: 'USD', roles: ['ADMIN'] },
                { id: 'ad-2', name: 'Acme EU', currency: 'EUR' },
              ],
            },
          },
        ],
      }),
    () => ads.discoverAccounts('snap-access'),
  );

  const url = new URL(calls[0].url);
  assert.equal(url.origin, 'https://adsapi.snapchat.com');
  assert.equal(url.pathname, '/v1/me/organizations');
  assert.equal(url.searchParams.get('with_ad_accounts'), 'true');

  assert.equal(result.length, 2);
  assert.equal(result[0].providerAccountId, 'ad-1');
  assert.equal(result[0].kind, 'SNAPCHAT_AD_ACCOUNT');
  assert.equal(result[0].accountType, 'Ads · USD');
  assert.deepEqual(result[0].tasks, ['ADMIN']);
});

test('Snapchat Ads discovery explains an empty ad-account list', async () => {
  const ads = makeAds();
  await withMockFetch(() => json({ request_status: 'success', organizations: [] }), async () => {
    await assert.rejects(() => ads.discoverAccounts('snap-access'), (error) => error.code === 'NO_ACCOUNTS');
  });
});
