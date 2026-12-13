# Analytics metrics and aggregation

The analytics layer turns provider-specific insight payloads into **canonical
metric observations**. A dashboard queries normalized observations; it never
calls a provider and never invents a value. The source of truth for metric
identity is `src/modules/analytics/metric-registry.ts`; the database stores the
resolved metadata for querying and export.

## Core rules

1. **One definition per meaning, not per field name.** Two metrics share a
   definition only when they mean the same thing. `views` is not `impressions`,
   `replies` is not `comments`, `reactions` is not `likes`, and `reach` is not a
   deduplicated person count.
2. **Absent data is absent.** A metric with no observation is `value: null` and
   `available: false`. It is never stored or rendered as zero. A partial total is
   `complete: false` with an explicit `missing[]` entry for every account that
   did not report the metric.
3. **Platform-specific metrics are not blended.** Only `scope: 'common'` metrics
   may be compared across platforms. `scope: 'platform'` and `scope: 'non_social'`
   metrics stay attached to their source.
4. **Aliases resolve once.** `audienceGrowth` is an alias of `followerGrowth`;
   normalization and aggregation persist the canonical id so a value cannot be
   double-counted.
5. **Raw payloads are a debugging aid, not the analytics model.** Provider
   responses are captured selectively, sanitized recursively and kept with the
   endpoint and retrieval time.

## Metric definition

Every registry entry carries:

| Field | Meaning |
| --- | --- |
| `id` / `canonicalId` | Stable canonical metric id. Aliases resolve to it. |
| `displayName` | Human label; not unique and never used as a key. |
| `description` | What the metric actually counts. |
| `category` | `audience`, `delivery`, `engagement`, `content`, `traffic`, `conversion`, `monetization`, `inventory`, `demographics`, `other`. |
| `dataType` | `count`, `rate`, `duration`, `currency`, `categorical`. |
| `unit` | `followers`, `impressions`, `views`, `interactions`, `visits`, `clicks`, `percent`, `seconds`, `hours`, `currency`, `items`, `messages`, `text`, `count`. |
| `aggregation` | `latest`, `sum`, `delta`, `average`, `weighted_average`, `ratio`, `none`. |
| `visualization` | `number`, `compact`, `percent`, `decimal`, `duration`, `currency`, `text`. |
| `comparisonSupport` | `none`, `period_over_period`, `platform`, `both`. |
| `scope` | `common`, `platform`, `non_social`. |
| `platforms` | Backend product keys that can report it. |
| `supportedAccountTypes` | Eligible account types, normalized across providers. |
| `availability` | `available`, `conditional`, `derived`, `unavailable`. |
| `platformSupport` | Per-platform provider fields, account types, caveats and (for engagement rate) the formula. |
| `formula` / `notes` | Derived-metric formula and any semantic warning. |
| `aliases` | Alternate ids that resolve to this definition. |

An unknown provider metric is preserved as an **unregistered** definition:
its values are still stored and returned under the provider's own key, but it is
not declared common and is not compared across platforms.

## Semantics that are deliberately kept separate

- **Impressions vs views.** Impressions count servings/displays; views count
  plays. A video view is not an impression unless the provider explicitly says
  so. `videoViews`, `reelPlays`, `postViews`, `storyViews`, `spotlightViews` and
  `pageViews` are their own metrics.
- **Reach.** Reach is the platform's own unique-audience figure. A workspace
  total is the **sum of platform-reported uniques**, not deduplicated people.
  Daily uniques cannot safely be added into a multi-day unique total; the
  registry notes this on the metric.
- **Followers / subscribers.** `followers` keeps the source meaning. A YouTube
  subscriber is not an Instagram follower, and a blended total is never
  presented as a deduplicated audience.
- **Likes / reactions / saves.** `likes` is the platform's like counter.
  `reactions` (for example LinkedIn) is a separate platform metric. `saves` is
  the platform's save/bookmark surface.
- **Comments / replies.** `comments` is the common comment counter; `replies` is
  the platform-specific reply counter (X, Threads, Snapchat).
- **Engagement.** `engagement` is a platform-reported count. Its components
  differ by provider, so the definition says it is not comparable one-to-one.
- **Clicks.** `clicks` is the common click/swipe counter; `linkClicks`,
  `pinClicks`, `outboundClicks` and `websiteClicks` remain distinct.
- **`followerGrowth`.** Net follower/subscriber change. It is read from a
  provider delta when available, otherwise derived from stored follower history.

## Engagement-rate formulas

`engagementRate` is a percentage (`0–100`) that always uses the platform's own
numerator and denominator. The registry documents the formula next to each
platform; the normalizer implements it in `calculateEngagementRate`.

| Platform | Formula |
| --- | --- |
| Instagram | `(likes + comments + saves + shares) / reach × 100`; falls back to `impressions` only when reach is unavailable or zero |
| Facebook | page post engagements / reach × 100; falls back to impressions |
| TikTok | `(likes + comments + shares) / views × 100` |
| TikTok for Business | `engagement / impressions × 100` |
| X | `(likes + replies + reposts + quotes + bookmarks) / impressions × 100` |
| YouTube | `(likes + comments + shares) / views × 100` |
| LinkedIn / LinkedIn Page | `(reactions + comments + shares + clicks) / impressions × 100` |
| Pinterest | `engagement / impressions × 100` |
| Threads | `(likes + replies + reposts + quotes) / views × 100` |
| Snapchat Public Profile | `interactions / impressions × 100` |
| Snapchat Ads | `clicks (swipes) / impressions × 100` |

A blended engagement rate is **weighted by each platform's denominator** (reach,
views or impressions). Unweighted platform percentages are never averaged
together. If a platform's numerator or denominator is missing, that account is
listed in `missing[]`; if no account has both, the result is unavailable.

## Normalization

`normalizeMetricObservations()` is the only provider → canonical boundary. It:

- emits an observation only for a finite numeric value;
- resolves aliases and drops a duplicate alias when the canonical id is also
  present;
- turns non-finite values and provider-reported unsupported metrics into
  explicit `UnavailableMetric` entries with a safe reason;
- preserves unknown provider ids instead of coercing them onto a similar common
  metric;
- records workspace, connected account, platform, period, collection time,
  aggregation level, provider field and retrieval timestamp on every
  observation.

Each persisted `AnalyticsSnapshot.source` keeps:

```json
{
  "provider": "instagram",
  "product": "instagram",
  "providerAccountId": "1784…",
  "providerMetric": "reach",
  "adapter": "meta-insights",
  "retrievedAt": "2026-12-08T09:00:00.000Z"
}
```

`aggregationLevel` is `account` (default), `content`, `platform` or `workspace`.
A value only belongs at one level; content-level samples are not silently added
to account totals.

## Aggregation rules

`aggregateMetric()` deduplicates by
`(account, canonical metric, periodStart, periodEnd)` keeping the most recently
collected retry, then applies the definition's aggregation:

| Aggregation | Behaviour |
| --- | --- |
| `latest` | Newest snapshot per account, summed across accounts. Never summed across periods. |
| `sum` | Distinct periods per account, then summed across accounts. |
| `delta` | Provider-reported deltas summed across periods/accounts. A single point cannot produce a delta. |
| `average` | Mean of each account's observations, then the mean across accounts. |
| `weighted_average` | Same shape; weights come from the observations. |
| `ratio` | Mean of stored rates; engagement rate uses denominator weighting. Never summed. |
| `none` | Categorical data: no numeric roll-up. |

Deduplication also applies to unknown/provider-specific metrics.

`deriveFollowerGrowth()` requires at least two follower observations per account.
Accounts with fewer are returned in `missing[]` with a reason; they are never
treated as zero growth. Directly reported `followerGrowth` snapshots take
precedence when present.

`comparePeriods()` returns `changePct: null` when the previous value is zero or
unavailable, with a note. `comparePlatforms()` returns `comparable: false` and a
reason for platform-specific metrics or a single-platform selection.
`buildTimeSeries()` emits every bucket in the range; empty buckets are
`value: null, available: false`, not zero.

## API

All routes are workspace-scoped and require authentication. The global
permission guard checks workspace membership and the named permission.

| Route | Permission | Purpose |
| --- | --- | --- |
| `GET /api/v1/workspaces/:workspaceId/analytics/definitions` | `analytics.view` | Full registry as data: definitions, common ids, per-platform metric ids. |
| `GET /api/v1/workspaces/:workspaceId/analytics/catalog` | `analytics.view` | Registry plus each connected account's resolved capabilities (available, conditional, derived, unavailable with reasons). |
| `GET /api/v1/workspaces/:workspaceId/analytics/summary` | `analytics.view` | Totals for `metrics` (comma-separated; defaults to the common catalog) over `since`/`until`, optional `accountIds`. |
| `GET /api/v1/workspaces/:workspaceId/analytics/timeseries` | `analytics.view` | Bucketed series for one `metric` with `interval=daily\|weekly\|monthly`. |
| `GET /api/v1/workspaces/:workspaceId/analytics/compare` | `analytics.compare` | Cross-platform comparison for one `metric`; platform-specific metrics are marked not comparable. |
| `GET /api/v1/workspaces/:workspaceId/analytics/comparison` | `analytics.compare` | Current vs previous equal-length period for one `metric`. |
| `GET /api/v1/workspaces/:workspaceId/analytics/provider-responses` | `integrations.manage` | Recent sanitized raw provider responses (`accountId`, `limit` 1–100). |

Ranges default to the last 30 days and are capped at 366 days. An explicit
`metrics` list is capped at 40 ids; `accountIds` is capped at 100. Invalid or
reversed dates return `400`.

Aggregation responses include:

```json
{
  "metric": "engagementRate",
  "displayName": "Engagement Rate",
  "value": 4.31,
  "available": true,
  "complete": false,
  "unit": "percent",
  "visualization": "percent",
  "aggregation": "ratio",
  "period": { "from": "…", "to": "…" },
  "contributors": [],
  "missing": [{ "accountId": "…", "platform": "youtube", "reason": "…" }],
  "deduplicated": false,
  "note": "…"
}
```

`available` means a numeric value exists; `complete` additionally means every
expected account contributed. Consumers must check both.

## Raw provider responses

`ProviderResponse` stores a **sanitized** copy of selected provider exchanges
for debugging and reprocessing. Before persistence:

- sensitive keys (`access_token`, `refresh_token`, `authorization`, `cookie`,
  `client_secret`, `password`, `token`, `api_key`, `signature`, …) are replaced
  with `[redacted]` recursively;
- secret-looking query parameters and bearer tokens are removed from the
  endpoint and free text;
- circular references become `[circular]`, arrays are capped at 50 items, depth
  at 8, strings at 4,000 characters and a payload at 64 KB (oversized payloads
  become a bounded preview).

Capture policy is set by `ANALYTICS_RAW_CAPTURE`:

| Value | Behaviour |
| --- | --- |
| `errors` (default) | Only failed calls (`status >= 400` or an `errorKind`). |
| `sampled` | Errors plus a deterministic sample of successful calls (10% by default). |
| `all` | Every call inside a capture window. Use only for a bounded debugging run. |
| `off` | Nothing. |

Capture windows are opened only around insights syncs, and are capped (25
entries by default). A capture or persistence failure must never fail the sync.
The listing route returns metadata and the sanitized payload; it never exposes
credentials. `ProviderResponseService.prune()` is the retention hook (14 days by
default).

## Adding a metric or platform

1. Add or extend the definition in `metric-registry.ts`. Separate the metric if
   its meaning differs, even slightly, from an existing one.
2. Record the provider field(s), eligible account types, availability and any
   semantic caveat in `platformSupport`.
3. Document the engagement-rate formula for any platform that reports the rate.
4. Update the adapter/normalizer mapping. Do not map a provider field onto a
   common metric unless the meaning matches.
5. Add tests for normalization, missing data, aggregation and formatting.
6. Add the new table fields to `docs/data-model.md` if the schema changed.
