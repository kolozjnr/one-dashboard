'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  LinkedInMemberAdapter,
  LinkedInPageAdapter,
} = require('../dist/modules/integrations/linkedin.adapter.js');

const BASE_ENV = {
  LINKEDIN_CLIENT_ID: 'li-client',
  LINKEDIN_CLIENT_SECRET: 'li-secret',
  APP_BASE_URL: 'https://app.example.com',
};

function makeMember(overrides = {}) {
  const values = { ...BASE_ENV, ...overrides };
  return new LinkedInMemberAdapter({ get: (key) => values[key] });
}

function makePage(overrides = {}) {
  const values = { ...BASE_ENV, ...overrides };
  return new LinkedInPageAdapter({ get: (key) => values[key] });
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

test('member authorization requests the member analytics scopes', () => {
  const adapter = makeMember();
  const url = new URL(adapter.buildAuthorizeUrl('signed-state'));
  assert.equal(url.origin, 'https://www.linkedin.com');
  assert.equal(url.pathname, '/oauth/v2/authorization');
  assert.equal(url.searchParams.get('client_id'), 'li-client');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://app.example.com/auth/linkedin/callback');
  assert.deepEqual(url.searchParams.get('scope').split(' '), [
    'openid',
    'profile',
    'r_member_postAnalytics',
    'r_member_profileAnalytics',
  ]);
});

test('Page authorization requests the organization scopes and pins the API version', () => {
  const adapter = makePage();
  const url = new URL(adapter.buildAuthorizeUrl('signed-state'));
  assert.deepEqual(url.searchParams.get('scope').split(' '), [
    'openid',
    'profile',
    'r_organization_admin',
    'r_organization_social',
    'r_organization_followers',
  ]);
  assert.equal(adapter.apiVersion, '202611');
  assert.equal(makePage({ LINKEDIN_API_VERSION: '202601' }).apiVersion, '202601');
});

test('scope sets are env-overridable because unapproved scopes reject the whole flow', () => {
  const adapter = makeMember({ LINKEDIN_MEMBER_SCOPES: 'openid profile r_member_postAnalytics' });
  assert.deepEqual(adapter.requestedScopes(), ['openid', 'profile', 'r_member_postAnalytics']);
});

test('LinkedIn token exchange uses the form body and falls back to requested scopes', async () => {
  const adapter = makeMember();
  const { result, calls } = await withMockFetch(
    () => json({ access_token: 'li-access', expires_in: 5184000, refresh_token: 'li-refresh' }),
    () => adapter.exchangeCode('auth-code'),
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://www.linkedin.com/oauth/v2/accessToken');
  const body = new URLSearchParams(calls[0].init.body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code'), 'auth-code');
  assert.equal(body.get('client_id'), 'li-client');
  assert.equal(body.get('client_secret'), 'li-secret');
  assert.equal(body.get('redirect_uri'), 'https://app.example.com/auth/linkedin/callback');
  assert.equal(result.accessToken, 'li-access');
  assert.equal(result.refreshToken, 'li-refresh');
  assert.deepEqual(result.scopes, [
    'openid',
    'profile',
    'r_member_postAnalytics',
    'r_member_profileAnalytics',
  ]);
});

test('refresh without a refresh token requires reauthorization', async () => {
  const adapter = makePage();
  await assert.rejects(() => adapter.refresh({ accessToken: 'expired' }), (error) => error.code === 'NEEDS_REAUTH');
});

test('member discovery reads /v2/userinfo and keeps the member id', async () => {
  const adapter = makeMember();
  const { result, calls } = await withMockFetch(
    () => json({ sub: 'member-123', given_name: 'Ada', family_name: 'Lovelace', name: 'Ada Lovelace' }),
    () => adapter.discoverAccounts('li-access'),
  );

  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.origin, 'https://api.linkedin.com');
  assert.equal(url.pathname, '/v2/userinfo');
  assert.equal(calls[0].init.headers.authorization, 'Bearer li-access');

  assert.equal(result.length, 1);
  assert.equal(result[0].providerAccountId, 'member-123');
  assert.equal(result[0].kind, 'LINKEDIN_MEMBER');
  assert.equal(result[0].displayName, 'Ada Lovelace');
});

test('Page discovery lists administered organizations with the version headers', async () => {
  const adapter = makePage();
  const { result, calls } = await withMockFetch((call) => {
    const url = new URL(call.url);
    if (url.pathname === '/rest/organizationAcls') {
      return json({
        elements: [{ organization: 'urn:li:organization:123', role: 'ADMINISTRATOR', state: 'APPROVED' }],
        paging: { count: 100, start: 0, total: 1 },
      });
    }
    if (url.pathname === '/rest/organizations') {
      return json({
        results: {
          'urn:li:organization:123': {
            id: 123,
            localizedName: 'Acme Corp',
            vanityName: 'acme-corp',
          },
        },
      });
    }
    return json({}, 404);
  }, () => adapter.discoverAccounts('li-access'));

  assert.equal(result.length, 1);
  assert.equal(result[0].providerAccountId, '123');
  assert.equal(result[0].kind, 'LINKEDIN_ORGANIZATION');
  assert.equal(result[0].displayName, 'Acme Corp');
  assert.equal(result[0].username, 'acme-corp');
  assert.equal(result[0].profileUrl, 'https://www.linkedin.com/company/acme-corp');

  const aclCall = calls.find((call) => new URL(call.url).pathname === '/rest/organizationAcls');
  assert.ok(aclCall);
  const aclUrl = new URL(aclCall.url);
  assert.equal(aclUrl.searchParams.get('q'), 'roleAssignee');
  assert.equal(aclUrl.searchParams.get('role'), 'ADMINISTRATOR');
  assert.equal(aclUrl.searchParams.get('state'), 'APPROVED');
  assert.equal(aclCall.init.headers['linkedin-version'], '202611');
  assert.equal(aclCall.init.headers['x-restli-protocol-version'], '2.0.0');

  const orgCall = calls.find((call) => new URL(call.url).pathname === '/rest/organizations');
  assert.equal(new URL(orgCall.url).searchParams.get('ids'), 'List(urn:li:organization:123)');
});

test('Page discovery maps a 403 to UNSUPPORTED_ACCOUNT, not a revoked login', async () => {
  const adapter = makePage();
  await withMockFetch(
    () => json({ serviceErrorCode: 100, message: 'Not enough permissions to access organizationAcls', status: 403 }, 403),
    async () => {
      await assert.rejects(
        () => adapter.discoverAccounts('li-access'),
        (error) => error.code === 'UNSUPPORTED_ACCOUNT',
      );
    },
  );
});
