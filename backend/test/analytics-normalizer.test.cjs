'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeMetricObservations,
  calculateEngagementRate,
} = require('../dist/modules/analytics/metric-normalizer.js');

function baseInput(overrides = {}) {
  return {
    workspaceId: 'workspace-1',
    account: {
      id: 'account-1',
      platform: 'instagram',
      providerKey: 'instagram',
      providerAccountId: 'ig-1',
      accountType: 'Media_Creator',
    },
    range: { since: new Date('2026-12-01T00:00:00.000Z'), until: new Date('2026-12-07T23:59:59.000Z') },
    metrics: [
      { key: 'followers', value: 1200 },
      { key: 'impressions', value: 3400, sourceMetric: 'impressions' },
    ],
    source: {
      provider: 'instagram',
      adapter: 'meta-insights',
      retrievedAt: new Date('2026-12-08T09:00:00.000Z'),
    },
    ...overrides,
  };
}

test('normalizes values with workspace, account, source, period and aggregation level', () => {
  const result = normalizeMetricObservations(baseInput());
  assert.equal(result.observations.length, 2);
  const followers = result.observations.find((entry) => entry.metric === 'followers');
  assert.equal(followers.value, 1200);
  assert.equal(followers.workspaceId, 'workspace-1');
  assert.equal(followers.connectedAccountId, 'account-1');
  assert.equal(followers.platform, 'instagram');
  assert.equal(followers.periodStart, '2026-12-01T00:00:00.000Z');
  assert.equal(followers.periodEnd, '2026-12-07T23:59:59.000Z');
  assert.equal(followers.aggregationLevel, 'account');
  assert.equal(followers.source.provider, 'instagram');
  assert.equal(followers.source.providerMetric, 'follower_count');
  assert.equal(followers.source.retrievedAt, '2026-12-08T09:00:00.000Z');
});

test('missing metrics are explicit unavailable entries, never zero values', () => {
  const result = normalizeMetricObservations(
    baseInput({
      unsupported: [{ key: 'reach', reason: 'Not exposed for this account' }],
    }),
  );
  assert.equal(result.observations.length, 2);
  const reach = result.unavailable.find((entry) => entry.metric === 'reach');
  assert.ok(reach);
  assert.equal(reach.reason, 'Not exposed for this account');
  assert.equal(reach.definition.dataType, 'count');
  assert.equal(result.observations.some((entry) => entry.metric === 'reach'), false);
});

test('unknown provider metrics survive normalization', () => {
  const result = normalizeMetricObservations(
    baseInput({
      metrics: [{ key: 'someNewProviderField', value: 7 }],
      unsupported: [],
    }),
  );
  assert.equal(result.observations.length, 1);
  assert.equal(result.observations[0].metric, 'someNewProviderField');
  assert.equal(result.observations[0].value, 7);
  assert.equal(result.unavailable.length, 0);
});

test('non-finite provider values become unavailable instead of zero', () => {
  const result = normalizeMetricObservations(
    baseInput({ metrics: [{ key: 'views', value: Number.NaN }], unsupported: [] }),
  );
  assert.equal(result.observations.length, 0);
  assert.equal(result.unavailable.length, 1);
  assert.match(result.unavailable[0].reason, /non-finite/i);
});

test('an alias is never stored alongside its canonical metric', () => {
  const result = normalizeMetricObservations(
    baseInput({
      metrics: [
        { key: 'audienceGrowth', value: 50 },
        { key: 'followerGrowth', value: 50 },
      ],
      unsupported: [],
    }),
  );
  assert.deepEqual(result.observations.map((entry) => entry.metric), ['followerGrowth']);
  assert.equal(result.observations.length, 1);
});

test('calculateEngagementRate uses the platform formula and denominator', () => {
  const instagram = calculateEngagementRate('instagram', {
    likes: 10,
    comments: 5,
    saves: 2,
    shares: 3,
    reach: 100,
    impressions: 1000,
  });
  assert.equal(instagram.basis, 'reach');
  assert.equal(instagram.value, 20);

  const youtube = calculateEngagementRate('youtube', { likes: 10, comments: 5, shares: 5, views: 100 });
  assert.equal(youtube.basis, 'views');
  assert.equal(youtube.value, 20);

  const tiktokMissing = calculateEngagementRate('tiktok', { likes: 10, comments: 5, shares: 5 });
  assert.equal(tiktokMissing, null);
});

test('engagement rate is null when the denominator is zero or absent', () => {
  assert.equal(calculateEngagementRate('instagram', { likes: 10, comments: 0, saves: 0, shares: 0, reach: 0 }), null);
  assert.equal(calculateEngagementRate('x', { likes: 10 }), null);
  assert.equal(calculateEngagementRate('website', {}), null);
});
