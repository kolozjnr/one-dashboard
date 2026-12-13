# YouTube integrations (Google OAuth 2.0)

YouTube lives in `backend/src/modules/integrations/` behind the same
provider-neutral contracts as Meta/TikTok/X (`integrations.types.ts`), with its
own adapter (`youtube.adapter.ts`) and its own insights service
(`youtube-insights.service.ts`). Read `meta-integrations.md` first — the
layering (stateless adapters, signed state, vault, discovered-not-assumed
metrics, no token ever crossing the browser) is identical.

## One product, three kinds of channel

| Channel | How it is discovered | Notes |
| --- | --- | --- |
| Personal channel | `channels.list(mine=true)` | The Google account owns the channel. |
| Brand Account | `channels.list(mine=true)` | A Google account can manage several channels; every returned channel becomes its own `ConnectedAccount`. |
| Creator channel | Same endpoint | No special flag: analytics availability is discovered per channel. |

`GET /workspaces/:id/integrations` shows one row per channel. Connecting the
same Google account again is an upsert by `(workspace, provider, channelId)`,
so a channel is never duplicated.

## OAuth

- Authorize: `https://accounts.google.com/o/oauth2/v2/auth`
  - `response_type=code`, `client_id`, `redirect_uri`, `state`
  - `scope` is a **space-separated list of full URLs**
  - `access_type=offline` (required for a refresh token)
  - `prompt=select_account consent` (without `consent`, a repeat authorization
    can silently return no refresh token)
  - `include_granted_scopes=true`
- Token/refresh: `POST https://oauth2.googleapis.com/token` (form body,
  `client_id`/`client_secret`, `grant_type=authorization_code|refresh_token`).
- Access token: 1 hour. **Refresh tokens are long-lived and are not rotated**
  on use; the stored bag keeps the existing one.

### Scopes

| Scope | Why |
| --- | --- |
| `https://www.googleapis.com/auth/youtube.readonly` | Channel profile, statistics, uploads playlist. |
| `https://www.googleapis.com/auth/yt-analytics.readonly` | Views, watch time, likes/comments/shares, subscriber change, traffic sources, audience, Reporting API jobs. |
| `https://www.googleapis.com/auth/yt-analytics-monetary.readonly` | Revenue. **Only requested when the person explicitly enables revenue analytics** (`includeRevenue: true` on the authorize request). |

Default scopes can be overridden with `YOUTUBE_SCOPES` (space/comma separated).
The monetary scope is never part of the default set.

## Metrics

| Metric | Source | Notes |
| --- | --- | --- |
| Subscribers (`followers`) | Data API `channels.statistics.subscriberCount` | A channel that hides its count is reported as unsupported, not `0`. |
| Views | Analytics `views` | Totals for the range. |
| Watch hours | Analytics `estimatedMinutesWatched / 60` | |
| Average view duration | Analytics `averageViewDuration` | Seconds. |
| Likes / comments / shares | Analytics `likes` / `comments` / `shares` | |
| Engagement | `likes + comments + shares` | Derived from the same Analytics response. |
| Audience growth | Analytics `subscribersGained - subscribersLost` | |
| Traffic sources | Analytics dimension `insightTrafficSourceType`, metric `views` | Stored as a breakdown on the snapshot. |
| Subscriber sources | Analytics dimension `insightTrafficSourceType`, metric `subscribersGained` | |
| Audience insights | Analytics dimensions `ageGroup,gender`, metric `viewerPercentage` | Stored as a breakdown. |
| Posts published | Data API uploads playlist, filtered to the range | Bounded (4 pages × 50). |
| Revenue | Analytics `estimatedRevenue` | Only when the monetary scope was granted; otherwise an explicit unsupported reason. |
| Impressions (`impressions`) | **Reporting API** reach report `channel_reach_basic_a1` | Not in the Analytics API. |
| Click-through rate | Reporting reach report `video_thumbnail_impressions_ctr` | Impression-weighted across rows/days; ratio normalized to percent. |

### Impressions and CTR: the Reporting API lag

Thumbnail impressions/CTR exist only in the Reporting API reach reports. On
first sync the adapter:

1. finds (or creates) a `channel_reach_basic_a1` job (`GET/POST /v1/jobs`),
2. lists the generated reports (`GET /v1/jobs/{id}/reports`),
3. downloads the overlapping CSVs and de-duplicates by `date`,
4. weights CTR by impressions and returns a percentage.

YouTube generates the first report roughly **48–72 hours** after the job is
created and then one per day; files expire after 30–60 days. When no report is
available yet, both metrics are reported as `unsupported` with that reason —
never as a zero.

## Environment

```
YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET
YOUTUBE_REDIRECT_URI        (optional; defaults to {APP_BASE_URL}/auth/youtube/callback)
YOUTUBE_SCOPES              (optional override)
GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET  (accepted aliases for the pair above)
```

Register exactly `{APP_BASE_URL}/auth/youtube/callback` with Google. The
Next.js route at that path forwards only `code`/`state`/`error*` to
`GET /api/v1/integrations/youtube/callback`; the backend verifies the signed
state, exchanges the code, seals the token bag and returns a same-origin
`redirectUrl`.

## Security rules (enforced in code)

- Tokens are AES-256-GCM sealed in the vault; disconnect deletes them.
- The signed state binds workspace/user/product/nonce and expires in 10 minutes.
- Revenue is never requested or read implicitly: the scope is opt-in at
  authorize time and the insights service checks the granted scope again before
  calling `estimatedRevenue`.
- Missing metrics are reported as missing, never as `0`; provider errors are
  redacted before they reach a client.
