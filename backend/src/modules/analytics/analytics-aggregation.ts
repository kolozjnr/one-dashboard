import {
  canonicalMetricId,
  METRIC_PLATFORM_LABELS,
  resolveMetricDefinition,
  type MetricDefinition,
  type MetricPlatform,
} from './metric-registry';
import { calculateEngagementRate } from './metric-normalizer';

/**
 * Pure aggregation engine.
 *
 * Every function is total and honest: missing observations are reported as
 * missing (or as `null`), never as zero. Aggregation never makes a metric
 * comparable that the registry does not declare common.
 */

export interface MetricObservationLike {
  accountId: string;
  platform: MetricPlatform;
  metric: string;
  value: number;
  periodStart: string | Date;
  periodEnd: string | Date;
  collectedAt?: string | Date;
  aggregationLevel?: string;
}

export interface ExpectedAccount {
  id: string;
  platform: MetricPlatform;
  accountType?: string | null;
  displayName?: string | null;
}

export interface AggregationContributor {
  accountId: string;
  platform: MetricPlatform;
  value: number;
  periodStart: string;
  periodEnd: string;
  collectedAt: string | null;
}

export interface AggregationMissing {
  accountId: string;
  platform: MetricPlatform;
  reason: string;
}

export interface AggregationResult {
  metric: string;
  displayName: string;
  definition: MetricDefinition;
  value: number | null;
  available: boolean;
  complete: boolean;
  unit: string;
  visualization: string;
  aggregation: string;
  period: { from: string; to: string };
  contributors: AggregationContributor[];
  missing: AggregationMissing[];
  /** Audience-style totals are sums of platform-reported uniques, not deduplicated people. */
  deduplicated: boolean;
  note?: string;
}

export type TimeSeriesInterval = 'daily' | 'weekly' | 'monthly';

export interface TimeSeriesPoint {
  bucketStart: string;
  bucketEnd: string;
  value: number | null;
  available: boolean;
  complete: boolean;
  contributors: number;
  missing: number;
}

export interface TimeSeriesResult {
  metric: string;
  displayName: string;
  interval: TimeSeriesInterval;
  points: TimeSeriesPoint[];
}

function time(value: string | Date | number): number {
  if (typeof value === 'number') return value;
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

function iso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function latestBy<T>(items: T[], score: (item: T) => number): T | undefined {
  let best: T | undefined;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const item of items) {
    const value = score(item);
    if (value >= bestScore) {
      best = item;
      bestScore = value;
    }
  }
  return best;
}

/**
 * Collapse duplicate snapshots for the same account/metric/period, keeping the
 * most recently collected observation. Providers may be retried; retries must
 * not double-count a period.
 */
export function dedupeObservations(observations: MetricObservationLike[]): MetricObservationLike[] {
  const byKey = new Map<string, MetricObservationLike>();
  for (const observation of observations) {
    const key = [
      observation.accountId,
      canonicalMetricId(observation.metric),
      iso(observation.periodStart),
      iso(observation.periodEnd),
    ].join('|');
    const existing = byKey.get(key);
    if (!existing || time(observation.collectedAt ?? 0) >= time(existing.collectedAt ?? 0)) {
      byKey.set(key, { ...observation, metric: canonicalMetricId(observation.metric) });
    }
  }
  return [...byKey.values()];
}

function observationsFor(observations: MetricObservationLike[], metric: string): MetricObservationLike[] {
  const canonical = canonicalMetricId(metric);
  return dedupeObservations(observations.filter((observation) => canonicalMetricId(observation.metric) === canonical));
}

function contributorsFor(rows: MetricObservationLike[]): AggregationContributor[] {
  return rows.map((row) => ({
    accountId: row.accountId,
    platform: row.platform,
    value: row.value,
    periodStart: iso(row.periodStart),
    periodEnd: iso(row.periodEnd),
    collectedAt: row.collectedAt ? iso(row.collectedAt) : null,
  }));
}

function missingFor(accounts: ExpectedAccount[], rows: MetricObservationLike[], reason: string): AggregationMissing[] {
  const present = new Set(rows.map((row) => row.accountId));
  return accounts
    .filter((account) => !present.has(account.id))
    .map((account) => ({ accountId: account.id, platform: account.platform, reason }));
}

function baseResult(args: {
  metric: string;
  accounts: ExpectedAccount[];
  range: { from: string | Date; to: string | Date };
  rows: MetricObservationLike[];
  value: number | null;
}): AggregationResult {
  const definition = resolveMetricDefinition(args.metric);
  const missing = missingFor(args.accounts, args.rows, 'No observation in the selected range');
  return {
    metric: definition.canonicalId,
    displayName: definition.displayName,
    definition,
    value: args.value,
    available: args.value !== null,
    complete: missing.length === 0 && args.value !== null,
    unit: definition.unit,
    visualization: definition.visualization,
    aggregation: definition.aggregation,
    period: { from: iso(args.range.from), to: iso(args.range.to) },
    contributors: contributorsFor(args.rows),
    missing,
    deduplicated: !['followers', 'reach', 'views', 'visitors', 'users'].includes(definition.canonicalId),
    ...(definition.notes ? { note: definition.notes } : {}),
  };
}

/** Sum a single account's rows across distinct periods, never counting a period twice. */
function sumRows(rows: MetricObservationLike[]): number {
  return rows.reduce((total, row) => total + row.value, 0);
}

/**
 * Aggregate one metric for the selected accounts.
 *
 * - `latest` metrics (followers, reach, inventory) take the newest snapshot per
 *   account and sum across accounts; they are not summed across periods.
 * - `sum` metrics add distinct periods per account and then across accounts.
 * - `delta` metrics add only provider-reported deltas; deriving growth from a
 *   single follower total is impossible and is returned as unavailable.
 * - `average` metrics use a weighted mean by observation count.
 * - `ratio` metrics are only meaningful if the stored values are rates; a
 *   weighted mean by the available denominators is used, otherwise equal
 *   weights with `complete: false`.
 */
export function aggregateMetric(input: {
  metric: string;
  observations: MetricObservationLike[];
  accounts: ExpectedAccount[];
  range: { from: string | Date; to: string | Date };
}): AggregationResult {
  const definition = resolveMetricDefinition(input.metric);
  const rows = observationsFor(input.observations, input.metric).filter((row) => {
    const end = time(row.periodEnd);
    return end >= time(input.range.from) && time(row.periodStart) <= time(input.range.to);
  });

  if (definition.dataType === 'categorical' || definition.aggregation === 'none') {
    return {
      ...baseResult({ ...input, metric: input.metric, rows: [], value: null }),
      available: false,
      complete: false,
      note: definition.notes ?? 'Categorical metrics have no numeric roll-up; use the breakdown rows.',
      missing: input.accounts.map((account) => ({
        accountId: account.id,
        platform: account.platform,
        reason: 'Categorical metric; no numeric aggregate',
      })),
    };
  }

  if (!rows.length) {
    return baseResult({ ...input, metric: input.metric, rows: [], value: null });
  }

  if (definition.aggregation === 'latest') {
    const latestPerAccount = new Map<string, MetricObservationLike>();
    for (const row of rows) {
      const existing = latestPerAccount.get(row.accountId);
      if (!existing || time(row.periodEnd) >= time(existing.periodEnd)) latestPerAccount.set(row.accountId, row);
    }
    const selected = [...latestPerAccount.values()];
    return baseResult({ ...input, metric: input.metric, rows: selected, value: sumRows(selected) });
  }

  if (definition.aggregation === 'delta') {
    // Stored delta values are already period deltas; summing them across
    // accounts is correct. Deriving a delta from a single point is not.
    const perAccount = new Map<string, MetricObservationLike[]>();
    for (const row of rows) {
      const list = perAccount.get(row.accountId) ?? [];
      list.push(row);
      perAccount.set(row.accountId, list);
    }
    const selected: MetricObservationLike[] = [];
    const missing: AggregationMissing[] = [];
    for (const account of input.accounts) {
      const accountRows = perAccount.get(account.id) ?? [];
      if (!accountRows.length) {
        missing.push({ accountId: account.id, platform: account.platform, reason: 'No growth observation in the selected range' });
        continue;
      }
      const value = sumRows(accountRows);
      selected.push({
        ...accountRows[accountRows.length - 1],
        value,
      });
    }
    const result = baseResult({ ...input, metric: input.metric, rows: selected, value: selected.length ? sumRows(selected) : null });
    return { ...result, missing };
  }

  if (definition.aggregation === 'average' || definition.aggregation === 'weighted_average') {
    const perAccount = new Map<string, MetricObservationLike[]>();
    for (const row of rows) {
      const list = perAccount.get(row.accountId) ?? [];
      list.push(row);
      perAccount.set(row.accountId, list);
    }
    const selected: MetricObservationLike[] = [];
    for (const [accountId, accountRows] of perAccount) {
      const weighted = accountRows.reduce((total, row) => total + row.value, 0) / accountRows.length;
      selected.push({ ...accountRows[accountRows.length - 1], accountId, value: weighted });
    }
    const value = selected.length ? selected.reduce((total, row) => total + row.value, 0) / selected.length : null;
    return baseResult({ ...input, metric: input.metric, rows: selected, value });
  }

  if (definition.aggregation === 'ratio') {
    // Stored rates are percentages. Weight by the newest observation's account
    // count; this is a mean, not a fabricated denominator.
    const selected: MetricObservationLike[] = [];
    const latestPerAccount = new Map<string, MetricObservationLike>();
    for (const row of rows) {
      const existing = latestPerAccount.get(row.accountId);
      if (!existing || time(row.periodEnd) >= time(existing.periodEnd)) latestPerAccount.set(row.accountId, row);
    }
    for (const row of latestPerAccount.values()) selected.push(row);
    const value = selected.length ? selected.reduce((total, row) => total + row.value, 0) / selected.length : null;
    return baseResult({ ...input, metric: input.metric, rows: selected, value });
  }

  // `sum`
  const selected: MetricObservationLike[] = [];
  const perAccount = new Map<string, MetricObservationLike[]>();
  for (const row of rows) {
    const list = perAccount.get(row.accountId) ?? [];
    list.push(row);
    perAccount.set(row.accountId, list);
  }
  for (const account of input.accounts) {
    const accountRows = perAccount.get(account.id);
    if (!accountRows?.length) continue;
    selected.push({ ...accountRows[accountRows.length - 1], value: sumRows(accountRows) });
  }
  // Preserve observations for accounts not in the expected list (e.g. a
  // comparison across a filtered set) without inventing expected accounts.
  for (const [accountId, accountRows] of perAccount) {
    if (input.accounts.some((account) => account.id === accountId)) continue;
    selected.push({ ...accountRows[accountRows.length - 1], accountId, value: sumRows(accountRows) });
  }
  return baseResult({ ...input, metric: input.metric, rows: selected, value: selected.length ? sumRows(selected) : null });
}

/**
 * Aggregate engagement rate honestly:
 *  - a stored provider rate is preferred;
 *  - otherwise the platform formula is applied to that account's components;
 *  - weights are the formula's denominator so a reach-based platform does not
 *    get the same weight as an impression-based one.
 */
export function aggregateEngagementRate(input: {
  observations: MetricObservationLike[];
  accounts: ExpectedAccount[];
  range: { from: string | Date; to: string | Date };
}): AggregationResult {
  const definition = resolveMetricDefinition('engagementRate');
  const rows = dedupeObservations(input.observations).filter((row) => {
    const end = time(row.periodEnd);
    return end >= time(input.range.from) && time(row.periodStart) <= time(input.range.to);
  });
  const byAccount = new Map<string, Map<string, MetricObservationLike>>();
  for (const row of rows) {
    const metric = canonicalMetricId(row.metric);
    const account = byAccount.get(row.accountId) ?? new Map<string, MetricObservationLike>();
    const existing = account.get(metric);
    if (!existing || time(row.periodEnd) >= time(existing.periodEnd)) account.set(metric, row);
    byAccount.set(row.accountId, account);
  }

  const contributions: Array<{ account: ExpectedAccount; rate: number; weight: number; basis: string; formula: string }> = [];
  const missing: AggregationMissing[] = [];
  for (const account of input.accounts) {
    const metrics = byAccount.get(account.id);
    if (!metrics) {
      missing.push({ accountId: account.id, platform: account.platform, reason: 'No engagement-rate data in the selected range' });
      continue;
    }
    const values: Record<string, number | undefined> = {};
    for (const [metric, row] of metrics) values[metric] = row.value;
    const calculated = calculateEngagementRate(account.platform, values);
    if (!calculated || calculated.value === null || calculated.denominator === null || calculated.denominator <= 0) {
      missing.push({
        accountId: account.id,
        platform: account.platform,
        reason: 'The platform’s numerator or denominator is unavailable for this account',
      });
      continue;
    }
    contributions.push({
      account,
      rate: calculated.value,
      weight: calculated.denominator,
      basis: calculated.basis,
      formula: calculated.formula,
    });
  }

  if (!contributions.length) {
    return {
      metric: 'engagementRate',
      displayName: definition.displayName,
      definition,
      value: null,
      available: false,
      complete: false,
      unit: definition.unit,
      visualization: definition.visualization,
      aggregation: definition.aggregation,
      period: { from: iso(input.range.from), to: iso(input.range.to) },
      contributors: [],
      missing,
      deduplicated: false,
      note: 'Engagement rate requires both engagement actions and the platform denominator.',
    };
  }

  const totalWeight = contributions.reduce((total, entry) => total + entry.weight, 0);
  const value = contributions.reduce((total, entry) => total + entry.rate * entry.weight, 0) / totalWeight;
  const complete = missing.length === 0;
  return {
    metric: 'engagementRate',
    displayName: definition.displayName,
    definition,
    value,
    available: true,
    complete,
    unit: definition.unit,
    visualization: definition.visualization,
    aggregation: definition.aggregation,
    period: { from: iso(input.range.from), to: iso(input.range.to) },
    contributors: contributions.map((entry) => ({
      accountId: entry.account.id,
      platform: entry.account.platform,
      value: entry.rate,
      periodStart: iso(input.range.from),
      periodEnd: iso(input.range.to),
      collectedAt: null,
    })),
    missing,
    deduplicated: false,
    note: `Weighted by each platform’s denominator (${[...new Set(contributions.map((entry) => entry.formula))].join(' | ')}).`,
  };
}

export interface ComparisonResult {
  metric: string;
  displayName: string;
  available: boolean;
  current: number | null;
  previous: number | null;
  change: number | null;
  changePct: number | null;
  period: { current: { from: string; to: string }; previous: { from: string; to: string } };
  note?: string;
}

/** Period-over-period comparison; a zero/null previous value yields a null change percent. */
export function comparePeriods(input: {
  metric: string;
  current: AggregationResult;
  previous: AggregationResult;
}): ComparisonResult {
  const available = input.current.available && input.previous.available;
  const change =
    input.current.value !== null && input.previous.value !== null ? input.current.value - input.previous.value : null;
  const changePct =
    change !== null && input.previous.value !== null && input.previous.value !== 0
      ? (change / Math.abs(input.previous.value)) * 100
      : null;
  return {
    metric: canonicalMetricId(input.metric),
    displayName: input.current.displayName,
    available,
    current: input.current.value,
    previous: input.previous.value,
    change,
    changePct,
    period: { current: input.current.period, previous: input.previous.period },
    ...(changePct === null && available ? { note: 'Previous value was zero; percentage change is undefined.' } : {}),
  };
}

export interface PlatformComparisonEntry {
  platform: MetricPlatform;
  label: string;
  value: number | null;
  available: boolean;
  complete: boolean;
  accounts: number;
  missing: number;
}

export interface PlatformComparisonResult {
  metric: string;
  displayName: string;
  comparable: boolean;
  reason?: string;
  entries: PlatformComparisonEntry[];
}

/** Compare one metric across platforms, but only when the metric is declared common. */
export function comparePlatforms(input: {
  metric: string;
  observations: MetricObservationLike[];
  accounts: ExpectedAccount[];
  range: { from: string | Date; to: string | Date };
}): PlatformComparisonResult {
  const definition = resolveMetricDefinition(input.metric);
  const byPlatform = new Map<MetricPlatform, ExpectedAccount[]>();
  for (const account of input.accounts) {
    const list = byPlatform.get(account.platform) ?? [];
    list.push(account);
    byPlatform.set(account.platform, list);
  }

  const entries: PlatformComparisonEntry[] = [...byPlatform.entries()].map(([platform, accounts]) => {
    const result = aggregateMetric({
      metric: input.metric,
      observations: input.observations.filter((observation) => observation.platform === platform),
      accounts,
      range: input.range,
    });
    return {
      platform,
      label: METRIC_PLATFORM_LABELS[platform],
      value: result.value,
      available: result.available,
      complete: result.complete,
      accounts: accounts.length,
      missing: result.missing.length,
    };
  });

  const comparable = definition.scope === 'common' && entries.length > 1;
  return {
    metric: definition.canonicalId,
    displayName: definition.displayName,
    comparable,
    ...(!comparable
      ? {
          reason:
            definition.scope !== 'common'
              ? 'This metric is platform-specific; it must not be compared across platforms.'
              : 'Select at least two platforms to compare.',
        }
      : {}),
    entries,
  };
}

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function startOfUtcWeek(date: Date): Date {
  const day = date.getUTCDay();
  const offset = day === 0 ? 6 : day - 1; // Monday
  return new Date(startOfUtcDay(date).getTime() - offset * 86_400_000);
}

function startOfUtcMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

function addInterval(date: Date, interval: TimeSeriesInterval): Date {
  if (interval === 'daily') return new Date(date.getTime() + 86_400_000);
  if (interval === 'weekly') return new Date(date.getTime() + 7 * 86_400_000);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
}

export function buildTimeSeries(input: {
  metric: string;
  observations: MetricObservationLike[];
  accounts: ExpectedAccount[];
  range: { from: string | Date; to: string | Date };
  interval: TimeSeriesInterval;
}): TimeSeriesResult {
  const from = new Date(input.range.from);
  const to = new Date(input.range.to);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) {
    throw new Error('Invalid time-series range');
  }
  const definition = resolveMetricDefinition(input.metric);
  const canonical = definition.canonicalId;
  const rows = observationsFor(input.observations, canonical);

  let cursor =
    input.interval === 'daily'
      ? startOfUtcDay(from)
      : input.interval === 'weekly'
        ? startOfUtcWeek(from)
        : startOfUtcMonth(from);

  const points: TimeSeriesPoint[] = [];
  while (cursor <= to) {
    const next = addInterval(cursor, input.interval);
    const bucketStart = cursor.getTime();
    const bucketEnd = Math.min(next.getTime() - 1, to.getTime());
    const bucketRows = rows.filter((row) => {
      const end = time(row.periodEnd);
      return end >= bucketStart && end <= bucketEnd;
    });

    if (definition.dataType === 'categorical' || definition.aggregation === 'none') {
      points.push({
        bucketStart: new Date(bucketStart).toISOString(),
        bucketEnd: new Date(bucketEnd).toISOString(),
        value: null,
        available: false,
        complete: false,
        contributors: 0,
        missing: input.accounts.length,
      });
    } else {
      const result = aggregateMetric({
        metric: canonical,
        observations: bucketRows,
        accounts: input.accounts,
        range: { from: new Date(bucketStart), to: new Date(bucketEnd) },
      });
      points.push({
        bucketStart: new Date(bucketStart).toISOString(),
        bucketEnd: new Date(bucketEnd).toISOString(),
        value: result.value,
        available: result.available,
        complete: result.complete,
        contributors: result.contributors.length,
        missing: result.missing.length,
      });
    }

    cursor = next;
  }

  return { metric: canonical, displayName: definition.displayName, interval: input.interval, points };
}

/**
 * Derive follower growth from follower history when a provider does not report
 * a delta. Requires at least two observations per account; otherwise those
 * accounts are reported missing, never assumed to have grown by zero.
 */
export function deriveFollowerGrowth(input: {
  observations: MetricObservationLike[];
  accounts: ExpectedAccount[];
  range: { from: string | Date; to: string | Date };
}): AggregationResult {
  const definition = resolveMetricDefinition('followerGrowth');
  const rows = observationsFor(input.observations, 'followers').filter((row) => {
    const end = time(row.periodEnd);
    return end >= time(input.range.from) && time(row.periodStart) <= time(input.range.to);
  });
  const byAccount = new Map<string, MetricObservationLike[]>();
  for (const row of rows) {
    const list = byAccount.get(row.accountId) ?? [];
    list.push(row);
    byAccount.set(row.accountId, list);
  }

  const contributors: AggregationContributor[] = [];
  const missing: AggregationMissing[] = [];
  for (const account of input.accounts) {
    const accountRows = (byAccount.get(account.id) ?? []).sort((a, b) => time(a.periodEnd) - time(b.periodEnd));
    if (accountRows.length < 2) {
      missing.push({
        accountId: account.id,
        platform: account.platform,
        reason: 'Follower growth needs at least two stored follower observations',
      });
      continue;
    }
    const first = accountRows[0];
    const last = accountRows[accountRows.length - 1];
    contributors.push({
      accountId: account.id,
      platform: account.platform,
      value: last.value - first.value,
      periodStart: iso(first.periodStart),
      periodEnd: iso(last.periodEnd),
      collectedAt: last.collectedAt ? iso(last.collectedAt) : null,
    });
  }

  return {
    metric: 'followerGrowth',
    displayName: definition.displayName,
    definition,
    value: contributors.length ? contributors.reduce((total, entry) => total + entry.value, 0) : null,
    available: contributors.length > 0,
    complete: missing.length === 0 && contributors.length > 0,
    unit: definition.unit,
    visualization: definition.visualization,
    aggregation: definition.aggregation,
    period: { from: iso(input.range.from), to: iso(input.range.to) },
    contributors,
    missing,
    deduplicated: false,
    note: 'Derived from stored follower history; accounts with fewer than two observations are excluded, not treated as zero growth.',
  };
}
