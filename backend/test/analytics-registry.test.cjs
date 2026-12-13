'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  COMMON_METRICS,
  METRIC_DEFINITIONS,
  METRICS,
  canonicalMetricId,
  metricIdsForPlatform,
  metricSupportsPlatform,
  resolveMetricCapabilities,
  resolveMetricDefinition,
  isRegisteredMetric,
  isCommonMetric,
  metricCatalog,
} = require('../dist/modules/analytics/metric-registry.js');
const { formatMetricValue } = require('../dist/modules/analytics/metric-format.js');

test('every common metric carries the definition properties the API promises', () => {
  for (const definition of COMMON_METRICS) {
    assert.ok(definition.id, 'id');
    assert.ok(definition.displayName, 'displayName');
    assert.ok(definition.description.length > 10, 'description');
    assert.ok(definition.category, 'category');
    assert.ok(definition.dataType, 'dataType');
    assert.ok(definition.unit, 'unit');
    assert.ok(definition.aggregation, 'aggregation');
    assert.ok(definition.visualization, 'visualization');
    assert.ok(definition.comparisonSupport, 'comparisonSupport');
    assert.equal(definition.scope, 'common');
    assert.ok(definition.platforms.length > 0, 'platforms');
    assert.ok(definition.supportedAccountTypes.length > 0, 'supportedAccountTypes');
    assert.ok(
      ['available', 'conditional', 'derived'].includes(definition.availability),
      `${definition.id} has a truthful availability state`,
    );
  }
  assert.equal(METRICS.followerGrowth.availability, 'derived');
  assert.equal(METRICS.engagementRate.availability, 'derived');
  assert.equal(METRICS.adSpend.availability, 'conditional');
});

test('aliases resolve to one canonical metric', () => {
  assert.equal(canonicalMetricId('audienceGrowth'), 'followerGrowth');
  const resolved = resolveMetricDefinition('audienceGrowth');
  assert.equal(resolved.canonicalId, 'followerGrowth');
  assert.equal(resolved.registered, true);
});

test('similar-looking metrics with different meanings stay separate', () => {
  assert.notEqual(resolveMetricDefinition('views').canonicalId, 'impressions');
  assert.equal(resolveMetricDefinition('replies').canonicalId, 'replies');
  assert.notEqual(resolveMetricDefinition('replies').canonicalId, 'comments');
  assert.equal(resolveMetricDefinition('reactions').canonicalId, 'reactions');
  assert.notEqual(resolveMetricDefinition('reactions').canonicalId, 'likes');
  assert.equal(resolveMetricDefinition('topPinImpressions').scope, 'platform');
  assert.notEqual(resolveMetricDefinition('topPinImpressions').canonicalId, 'impressions');
});

test('unknown provider metrics are preserved, not coerced onto a common metric', () => {
  const resolved = resolveMetricDefinition('providerOnlyThing');
  assert.equal(resolved.registered, false);
  assert.equal(resolved.canonicalId, 'providerOnlyThing');
  assert.equal(resolved.scope, 'platform');
  assert.equal(isRegisteredMetric('providerOnlyThing'), false);
});

test('platform support reflects account types and structural gaps', () => {
  assert.equal(metricSupportsPlatform('followers', 'instagram', 'Media_Creator'), true);
  assert.equal(metricSupportsPlatform('followers', 'instagram', 'Business'), true);
  assert.equal(metricSupportsPlatform('followers', 'website', 'website_property'), false);
  assert.equal(metricSupportsPlatform('reach', 'youtube', 'YouTube channel'), false);
  assert.equal(metricSupportsPlatform('revenue', 'youtube', 'YouTube channel'), true);

  const youtube = metricIdsForPlatform('youtube', 'YouTube channel');
  assert.ok(youtube.includes('followers'));
  assert.ok(youtube.includes('views'));
  assert.ok(!youtube.includes('reach'));
  assert.ok(!youtube.includes('storyReach'));
});

test('platform-specific metrics are never part of the common catalog', () => {
  for (const definition of METRIC_DEFINITIONS.filter((entry) => entry.scope === 'platform')) {
    assert.equal(isCommonMetric(definition.id), false, definition.id);
  }
  assert.ok(isCommonMetric('followers'));
  assert.ok(isCommonMetric('engagementRate'));
  assert.ok(!isCommonMetric('storyViews'));
});

test('engagement rate documents a platform-specific formula', () => {
  const definition = METRICS.engagementRate;
  for (const [platform, entry] of Object.entries(definition.platformSupport)) {
    assert.ok(entry.engagementRateFormula, `${platform} has a documented formula`);
  }
});

test('capabilities include explicit reasons for unavailable metrics', () => {
  const capabilities = resolveMetricCapabilities({
    platform: 'youtube',
    accountType: 'YouTube channel',
    demonstrated: ['followers', 'views'],
    unavailable: [{ key: 'reach', reason: 'Not exposed by the YouTube Analytics API' }],
  });
  const byId = new Map(capabilities.map((entry) => [entry.metricId, entry]));
  assert.equal(byId.get('followers').availability, 'available');
  assert.equal(byId.get('followers').demonstrated, true);
  assert.equal(byId.get('reach').availability, 'unavailable');
  assert.match(byId.get('reach').reason, /Not exposed/);
  assert.ok(capabilities.every((entry) => entry.metricId !== 'storyReach'));
});

test('catalog exposes definitions and per-platform metric ids', () => {
  const catalog = metricCatalog();
  assert.ok(catalog.common.length >= 10);
  assert.ok(catalog.platformSpecific.length > 20);
  assert.ok(catalog.platforms.some((entry) => entry.platform === 'instagram'));
});

test('formatting metadata renders each visualization without fabricating values', () => {
  assert.equal(formatMetricValue(12480, { visualization: 'number' }), '12,480');
  assert.equal(formatMetricValue(12480, { visualization: 'compact' }), '12.5K');
  assert.equal(formatMetricValue(6.42, { visualization: 'percent' }), '6.4%');
  assert.equal(formatMetricValue(204, { visualization: 'duration' }), '3m 24s');
  assert.equal(formatMetricValue(12.5, { visualization: 'currency', currencyCode: 'USD' }), '$12.50');
  assert.equal(formatMetricValue(null, { visualization: 'number' }), null);
  assert.equal(formatMetricValue(undefined, { visualization: 'compact' }), null);
});
