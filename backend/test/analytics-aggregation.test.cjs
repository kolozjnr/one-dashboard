'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  aggregateMetric,
  aggregateEngagementRate,
  buildTimeSeries,
  comparePeriods,
  comparePlatforms,
  deriveFollowerGrowth,
  dedupeObservations,
} = require('../dist/modules/analytics/analytics-aggregation.js');

const RANGE = {
  from: '2026-12-01T00:00:00.000Z',
  to: '2026-12-07T23:59:59.999Z',
};

const IG_ACCOUNTS = [
  { id: 'a1', platform: 'instagram' },
  { id: 'a2', platform: 'instagram' },
];

function observation(overrides = {}) {
  return {
    accountId: 'a1',
    platform: 'instagram',
    metric: 'followers',
    value: 100,
    periodStart: '2026-12-01T00:00:00.000Z',
    periodEnd: '2026-12-01T23:59:59.999Z',
    collectedAt: '2026-12-02T00:00:00.000Z',
    ...overrides,
  };
}

test('latest metrics take the newest snapshot per account and sum across accounts', () => {
  const result = aggregateMetric({
    metric: 'followers',
    observations: [
      observation({ accountId: 'a1', value: 100 }),
      observation({
        accountId: 'a1',
        value: 120,
        periodEnd: '2026-12-03T23:59:59.999Z',
        collectedAt: '2026-12-04T00:00:00.000Z',
      }),
      observation({ accountId: 'a2', value: 80 }),
    ],
    accounts: IG_ACCOUNTS,
    range: RANGE,
  });

  assert.equal(result.value, 200);
  assert.equal(result.available, true);
  assert.equal(result.complete, true);
  assert.equal(result.aggregation, 'latest');
  assert.equal(result.contributors.length, 2);
  assert.deepEqual(result.missing, []);
  assert.equal(result.deduplicated, false, 'follower totals are platform-reported uniques, not deduplicated people');
});

test('sum metrics add distinct periods and keep only the latest retry of a period', () => {
  const observations = [
    observation({
      metric: 'views',
      value: 10,
      periodStart: '2026-12-01T00:00:00.000Z',
      periodEnd: '2026-12-01T23:59:59.999Z',
      collectedAt: '2026-12-02T00:00:00.000Z',
    }),
    observation({
      metric: 'views',
      value: 15,
      periodStart: '2026-12-02T00:00:00.000Z',
      periodEnd: '2026-12-02T23:59:59.999Z',
      collectedAt: '2026-12-03T00:00:00.000Z',
    }),
    // Same period retried later: this value replaces the earlier 15.
    observation({
      metric: 'views',
      value: 25,
      periodStart: '2026-12-02T00:00:00.000Z',
      periodEnd: '2026-12-02T23:59:59.999Z',
      collectedAt: '2026-12-04T00:00:00.000Z',
    }),
    observation({
      accountId: 'a2',
      metric: 'views',
      value: 5,
      periodStart: '2026-12-01T00:00:00.000Z',
      periodEnd: '2026-12-01T23:59:59.999Z',
    }),
  ];

  assert.equal(dedupeObservations(observations).length, 3);

  const result = aggregateMetric({
    metric: 'views',
    observations,
    accounts: IG_ACCOUNTS,
    range: RANGE,
  });
  assert.equal(result.value, 40, '10 + 25 + 5, counting the retried period once');
  assert.equal(result.complete, true);
});

test('a metric with no observation is unavailable and null, never zero', () => {
  const result = aggregateMetric({
    metric: 'impressions',
    observations: [],
    accounts: IG_ACCOUNTS,
    range: RANGE,
  });

  assert.equal(result.value, null);
  assert.equal(result.available, false);
  assert.equal(result.complete, false);
  assert.equal(result.missing.length, 2);
  assert.deepEqual(
    result.missing.map((entry) => entry.accountId).sort(),
    ['a1', 'a2'],
  );
});

test('a partial total is marked incomplete with the missing account named', () => {
  const result = aggregateMetric({
    metric: 'views',
    observations: [
      observation({
        accountId: 'a1',
        metric: 'views',
        value: 30,
      }),
    ],
    accounts: IG_ACCOUNTS,
    range: RANGE,
  });

  assert.equal(result.value, 30);
  assert.equal(result.available, true);
  assert.equal(result.complete, false);
  assert.equal(result.missing.length, 1);
  assert.equal(result.missing[0].accountId, 'a2');
});

test('delta metrics sum provider-reported deltas and exclude accounts without one', () => {
  const result = aggregateMetric({
    metric: 'followerGrowth',
    observations: [
      observation({ metric: 'followerGrowth', value: 10 }),
      observation({
        metric: 'followerGrowth',
        value: 5,
        periodEnd: '2026-12-03T23:59:59.999Z',
        collectedAt: '2026-12-04T00:00:00.000Z',
      }),
    ],
    accounts: IG_ACCOUNTS,
    range: RANGE,
  });

  assert.equal(result.value, 15);
  assert.equal(result.complete, false);
  assert.equal(result.missing.length, 1);
  assert.equal(result.missing[0].accountId, 'a2');
});

test('average metrics mean the per-account observations, then the accounts', () => {
  const result = aggregateMetric({
    metric: 'avgWatchTime',
    observations: [
      observation({ metric: 'avgWatchTime', value: 10, platform: 'tiktok' }),
      observation({
        metric: 'avgWatchTime',
        value: 20,
        platform: 'tiktok',
        periodEnd: '2026-12-03T23:59:59.999Z',
        collectedAt: '2026-12-04T00:00:00.000Z',
      }),
      observation({ accountId: 'a2', metric: 'avgWatchTime', value: 30, platform: 'tiktok' }),
    ],
    accounts: [
      { id: 'a1', platform: 'tiktok' },
      { id: 'a2', platform: 'tiktok' },
    ],
    range: RANGE,
  });

  assert.equal(result.value, 22.5, '(10 + 20) / 2 = 15 for a1, then (15 + 30) / 2');
});

test('engagement rate is weighted by each platform denominator, not averaged blindly', () => {
  const observations = [
    // Instagram: numerator 20, reach 100 -> 20%, weight 100.
    observation({ accountId: 'a1', platform: 'instagram', metric: 'likes', value: 10 }),
    observation({ accountId: 'a1', platform: 'instagram', metric: 'comments', value: 5 }),
    observation({ accountId: 'a1', platform: 'instagram', metric: 'saves', value: 2 }),
    observation({ accountId: 'a1', platform: 'instagram', metric: 'shares', value: 3 }),
    observation({ accountId: 'a1', platform: 'instagram', metric: 'reach', value: 100 }),
    // YouTube: numerator 10, views 1000 -> 1%, weight 1000.
    observation({ accountId: 'a2', platform: 'youtube', metric: 'likes', value: 10 }),
    observation({ accountId: 'a2', platform: 'youtube', metric: 'comments', value: 0 }),
    observation({ accountId: 'a2', platform: 'youtube', metric: 'shares', value: 0 }),
    observation({ accountId: 'a2', platform: 'youtube', metric: 'views', value: 1000 }),
  ];

  const result = aggregateEngagementRate({
    observations,
    accounts: [
      { id: 'a1', platform: 'instagram' },
      { id: 'a2', platform: 'youtube' },
    ],
    range: RANGE,
  });

  assert.equal(result.available, true);
  assert.equal(result.complete, true);
  const expected = (20 * 100 + 1 * 1000) / 1100;
  assert.ok(Math.abs(result.value - expected) < 1e-9, `${result.value} should equal ${expected}`);
});

test('engagement rate is unavailable when no account has a denominator', () => {
  const result = aggregateEngagementRate({
    observations: [observation({ platform: 'tiktok', metric: 'likes', value: 10 })],
    accounts: [{ id: 'a1', platform: 'tiktok' }],
    range: RANGE,
  });

  assert.equal(result.value, null);
  assert.equal(result.available, false);
  assert.equal(result.missing.length, 1);
});

test('period comparison reports change and refuses to divide by a zero previous value', () => {
  const current = aggregateMetric({
    metric: 'followers',
    observations: [observation({ value: 120 })],
    accounts: [IG_ACCOUNTS[0]],
    range: RANGE,
  });
  const previous = aggregateMetric({
    metric: 'followers',
    observations: [observation({ value: 100 })],
    accounts: [IG_ACCOUNTS[0]],
    range: RANGE,
  });

  const comparison = comparePeriods({ metric: 'followers', current, previous });
  assert.equal(comparison.current, 120);
  assert.equal(comparison.previous, 100);
  assert.equal(comparison.change, 20);
  assert.equal(comparison.changePct, 20);
  assert.equal(comparison.available, true);

  const zeroPrevious = comparePeriods({
    metric: 'followers',
    current,
    previous: aggregateMetric({
      metric: 'followers',
      observations: [observation({ value: 0 })],
      accounts: [IG_ACCOUNTS[0]],
      range: RANGE,
    }),
  });
  assert.equal(zeroPrevious.changePct, null);
  assert.match(zeroPrevious.note ?? '', /undefined/i);
});

test('platform comparison refuses platform-specific metrics and single-platform comparisons', () => {
  const observations = [
    observation({ accountId: 'a1', platform: 'instagram', metric: 'views', value: 10 }),
    observation({ accountId: 'a2', platform: 'youtube', metric: 'views', value: 20 }),
  ];
  const accounts = [
    { id: 'a1', platform: 'instagram' },
    { id: 'a2', platform: 'youtube' },
  ];

  const common = comparePlatforms({ metric: 'views', observations, accounts, range: RANGE });
  assert.equal(common.comparable, true);
  assert.equal(common.entries.length, 2);

  const platformSpecific = comparePlatforms({
    metric: 'reelPlays',
    observations: [observation({ metric: 'reelPlays', value: 400 })],
    accounts,
    range: RANGE,
  });
  assert.equal(platformSpecific.comparable, false);
  assert.match(platformSpecific.reason ?? '', /platform-specific/i);

  const single = comparePlatforms({
    metric: 'views',
    observations: [observation({ metric: 'views', value: 10 })],
    accounts: [accounts[0]],
    range: RANGE,
  });
  assert.equal(single.comparable, false);
  assert.match(single.reason ?? '', /at least two platforms/i);
});

test('time series keeps empty buckets as null with an explicit availability flag', () => {
  const result = buildTimeSeries({
    metric: 'views',
    observations: [
      observation({
        metric: 'views',
        value: 12,
        periodStart: '2026-12-02T00:00:00.000Z',
        periodEnd: '2026-12-02T23:59:59.999Z',
      }),
    ],
    accounts: [IG_ACCOUNTS[0]],
    range: {
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-03T23:59:59.999Z',
    },
    interval: 'daily',
  });

  assert.equal(result.points.length, 3);
  assert.deepEqual(
    result.points.map((point) => point.value),
    [null, 12, null],
  );
  assert.deepEqual(
    result.points.map((point) => point.available),
    [false, true, false],
  );
  assert.equal(result.points[0].missing, 1);
  assert.equal(result.points[1].complete, true);
});

test('categorical metrics never produce a numeric roll-up', () => {
  const result = aggregateMetric({
    metric: 'followerDemographics',
    observations: [observation({ metric: 'followerDemographics', value: 99 })],
    accounts: [IG_ACCOUNTS[0]],
    range: RANGE,
  });

  assert.equal(result.value, null);
  assert.equal(result.available, false);
  assert.match(result.note ?? '', /breakdown/i);
});

test('follower growth is derived only from accounts with two follower observations', () => {
  const result = deriveFollowerGrowth({
    observations: [
      observation({ accountId: 'a1', metric: 'followers', value: 100 }),
      observation({
        accountId: 'a1',
        metric: 'followers',
        value: 130,
        periodStart: '2026-12-05T00:00:00.000Z',
        periodEnd: '2026-12-05T23:59:59.999Z',
        collectedAt: '2026-12-06T00:00:00.000Z',
      }),
      // a2 has a single point, so growth for it is unknown, not zero.
      observation({ accountId: 'a2', metric: 'followers', value: 50 }),
    ],
    accounts: IG_ACCOUNTS,
    range: RANGE,
  });

  assert.equal(result.value, 30);
  assert.equal(result.contributors.length, 1);
  assert.equal(result.missing.length, 1);
  assert.equal(result.missing[0].accountId, 'a2');
  assert.equal(result.complete, false);
});

test('derived follower growth is unavailable without follower history', () => {
  const result = deriveFollowerGrowth({
    observations: [],
    accounts: IG_ACCOUNTS,
    range: RANGE,
  });

  assert.equal(result.value, null);
  assert.equal(result.available, false);
  assert.equal(result.missing.length, 2);
});

test('date-only until ranges include the whole end day', () => {
  const { resolveAnalyticsRange } = require('../dist/modules/analytics/analytics.service.js');
  const range = resolveAnalyticsRange('2026-12-01', '2026-12-07');

  assert.equal(range.from.toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(range.to.toISOString(), '2026-12-07T23:59:59.999Z');
});
