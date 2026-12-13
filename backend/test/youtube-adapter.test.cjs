'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  YouTubeAdapter,
  YOUTUBE_MONETARY_SCOPE,
  parseReachCsv,
  fetchReachMetrics,
} = require('../dist/modules/integrations/youtube.adapter.js');

const BASE_ENV = {
  YOUTUBE_CLIENT_ID: 'yt-client',
  YOUTUBE_CLIENT_SECRET: 'yt-secret',
  APP_BASE_URL: 'https://app.example.com',
};

function makeAdapter(overrides = {}) {
  const values = { ...BASE_ENV, ...overrides };
  return new YouTubeAdapter({ get: (key) => values[key] });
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

test('default YouTube authorization requests read-only data + analytics', () => {
  const adapter = makeAdapter();
  const url = new URL(adapter.buildAuthorizeUrl('signed-state'));
  assert.equal(url.origin, 'https://accounts.google.com');
  assert.equal(url.pathname, '/o/oauth2/v2/auth');
  assert.equal(url.searchParams.get('client_id'), 'yt-client');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://app.example.com/auth/youtube/callback');
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('prompt'), 'select_account consent');
  assert.equal(url.searchParams.get('include_granted_scopes'), 'true');
  const scopes = url.searchParams.get('scope').split(' ');
  assert.ok(scopes.includes('https://www.googleapis.com/auth/youtube.readonly'));
  assert.ok(scopes.includes('https://www.googleapis.com/auth/yt-analytics.readonly'));
  assert.equal(scopes.includes(YOUTUBE_MONETARY_SCOPE), false);
});

test('includeRevenue adds the monetary scope for that authorization only', () => {
  const adapter = makeAdapter();
  const scopes = adapter.requestedScopes({ includeRevenue: true });
  assert.ok(scopes.includes(YOUTUBE_MONETARY_SCOPE));
  const url = new URL(adapter.buildAuthorizeUrl('signed-state', { includeRevenue: true }));
  assert.ok(url.searchParams.get('scope').split(' ').includes(YOUTUBE_MONETARY_SCOPE));
  // The default set stays clean for the next connection.
  assert.equal(adapter.requestedScopes().includes(YOUTUBE_MONETARY_SCOPE), false);
});

test('YOUTUBE_SCOPES overrides the default scope set', () => {
  const adapter = makeAdapter({ YOUTUBE_SCOPES: 'https://www.googleapis.com/auth/youtube.readonly' });
  assert.deepEqual(adapter.requestedScopes(), ['https://www.googleapis.com/auth/youtube.readonly']);
});

test('token exchange sends the code and uses space-separated granted scopes', async () => {
  const adapter = makeAdapter();
  const { result, calls } = await withMockFetch(
    () =>
      json({
        access_token: 'access-token',
        expires_in: 3600,
        refresh_token: 'refresh-token',
        scope: 'https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly',
        token_type: 'Bearer',
      }),
    () => adapter.exchangeCode('auth-code'),
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://oauth2.googleapis.com/token');
  const body = new URLSearchParams(calls[0].init.body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code'), 'auth-code');
  assert.equal(body.get('client_id'), 'yt-client');
  assert.equal(body.get('client_secret'), 'yt-secret');
  assert.equal(body.get('redirect_uri'), 'https://app.example.com/auth/youtube/callback');
  assert.equal(result.accessToken, 'access-token');
  assert.equal(result.refreshToken, 'refresh-token');
  assert.deepEqual(result.scopes, [
    'https://www.googleapis.com/auth/youtube.readonly',
    'https://www.googleapis.com/auth/yt-analytics.readonly',
  ]);
  assert.ok(result.expiresAt instanceof Date);
});

test('refresh without a stored refresh token requires reauthorization', async () => {
  const adapter = makeAdapter();
  await assert.rejects(() => adapter.refresh({ accessToken: 'expired' }), (error) => error.code === 'NEEDS_REAUTH');
});

test('discovery returns one account per managed channel', async () => {
  const adapter = makeAdapter();
  const { result, calls } = await withMockFetch(
    () =>
      json({
        items: [
          {
            id: 'UC-personal',
            snippet: { title: 'Personal Channel', customUrl: '@personal' },
            contentDetails: { relatedPlaylists: { uploads: 'UU-personal' } },
            statistics: { subscriberCount: '1200' },
          },
          { id: 'UC-brand', snippet: { title: 'Brand Channel' }, statistics: { subscriberCount: '50' } },
        ],
      }),
    () => adapter.discoverAccounts('access-token'),
  );

  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.origin, 'https://www.googleapis.com');
  assert.equal(url.pathname, '/youtube/v3/channels');
  assert.equal(url.searchParams.get('mine'), 'true');
  assert.equal(calls[0].init.headers.authorization, 'Bearer access-token');

  assert.equal(result.length, 2);
  assert.deepEqual(
    result.map((account) => [account.providerAccountId, account.kind, account.username]),
    [
      ['UC-personal', 'YOUTUBE_CHANNEL', 'personal'],
      ['UC-brand', 'YOUTUBE_CHANNEL', null],
    ],
  );
});

test('parseReachCsv weights CTR by impressions and filters the range', () => {
  const csv = [
    'date,channel_id,video_id,video_thumbnail_impressions,video_thumbnail_impressions_ctr',
    '2026-12-01,UC1,v1,1000,0.05',
    '2026-12-01,UC1,v2,3000,0.03',
    '2026-12-01,UC1,v3,1000,0.09',
    '2026-11-01,UC1,v4,9999,0.9',
  ].join('\n');

  const rows = parseReachCsv(csv, { since: new Date('2026-12-01T00:00:00Z'), until: new Date('2026-12-01T00:00:00Z') });
  assert.equal(rows.length, 3);
  assert.equal(rows.reduce((sum, row) => sum + row.impressions, 0), 5000);
  assert.equal(rows.reduce((sum, row) => sum + row.ctrWeighted, 0), 230);
});

test('fetchReachMetrics creates a job, downloads the report and returns weighted CTR', async () => {
  const csv = [
    'date,channel_id,video_id,video_thumbnail_impressions,video_thumbnail_impressions_ctr',
    '2026-12-01,UC1,v1,1000,0.05',
    '2026-12-01,UC1,v2,3000,0.03',
    '2026-12-01,UC1,v3,1000,0.09',
  ].join('\n');

  const { result, calls } = await withMockFetch((call) => {
    const url = new URL(call.url);
    if (url.pathname === '/v1/jobs' && call.init.method !== 'POST') return json({ jobs: [] });
    if (url.pathname === '/v1/jobs' && call.init.method === 'POST') return json({ id: 'job-1' });
    if (url.pathname === '/v1/jobs/job-1/reports') {
      return json({
        reports: [
          {
            id: 'report-1',
            downloadUrl: 'https://storage.example/report.csv',
            startTime: '2026-12-01T00:00:00Z',
            endTime: '2026-12-02T00:00:00Z',
            createTime: '2026-12-03T00:00:00Z',
          },
        ],
      });
    }
    if (url.hostname === 'storage.example') return new Response(csv, { status: 200 });
    return json({}, 404);
  }, () =>
    fetchReachMetrics('access-token', {
      since: new Date('2026-12-01T00:00:00Z'),
      until: new Date('2026-12-01T00:00:00Z'),
    }),
  );

  assert.equal(result.impressions, 5000);
  assert.ok(Math.abs(result.clickThroughRate - 4.6) < 1e-9);
  assert.equal(calls.filter((call) => new URL(call.url).pathname === '/v1/jobs').length, 2);
  assert.ok(calls.some((call) => call.url.includes('/v1/jobs/job-1/reports')));
  assert.ok(calls.some((call) => call.url === 'https://storage.example/report.csv'));
});
