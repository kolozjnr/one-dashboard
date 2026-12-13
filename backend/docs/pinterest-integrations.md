# Pinterest integration (API v5)

Pinterest is modeled as **one product** (`pinterest`) with an optional
**paid ads** extension. Organic analytics and ads analytics are kept separate
end-to-end:

| Surface | Selected when | Scope | Data |
| --- | --- | --- | --- |
| Organic account | always | `user_accounts:read`, `boards:read`, `pins:read` | profile, account analytics, top pins, top video pins |
| Ad account | only when `ads:read` was granted for this authorization | `ads:read` | spend, paid impressions, clicks/swipes, engagement, conversions |

Business accounts are preferred: `account_type` (`PINNER` / `BUSINESS`) is
stored and surfaced, and the UI copy recommends Business. A personal account
can still connect; Pinterest simply returns less analytics and those metrics
land in `unsupported[]`.

## OAuth

- Authorize: `https://www.pinterest.com/oauth/`
  (`response_type=code`, `client_id`, `redirect_uri`, `scope`,
  `state`). Scopes are comma-separated.
- Token: `POST https://api.pinterest.com/v5/oauth/token` with HTTP Basic
  (`client_id:client_secret`) and form fields
  `grant_type=authorization_code`, `code`, `redirect_uri`.
- Refresh: same endpoint with `grant_type=refresh_token`,
  `refresh_token`. The refresh token rotates; a new one is stored when
  returned.
- Redirect URI: `{APP_BASE_URL}/auth/pinterest/callback`
  (`PINTEREST_REDIRECT_URI` overrides).

### Ads are opt-in

`ads:read` is added **per authorization** only when the person ticks
"Include paid ads reporting" in the data-source modal, which sends
`includeAds: true` to `POST /workspaces/:id/integrations/authorize`. The
callback reads the granted scope list from the token response and only then
calls `GET /v5/ad_accounts`. Ad-account rows are stored with a
`pinterest_ad:` provider-id prefix so they can never collide with the organic
user id. Organic metrics are never read for an ad-account row, and paid metrics
are never mixed into the organic snapshot.

## Metrics (discovered, never assumed)

Organic:

- `GET /v5/user_account` → `follower_count`, `pin_count`, `board_count`,
  `monthly_views`.
- `GET /v5/user_account/analytics?start_date&end_date&metric_types=...` →
  `IMPRESSION`, `SAVE`, `PIN_CLICK`, `OUTBOUND_CLICK`, `ENGAGEMENT`,
  `ENGAGEMENT_RATE`. The response is a map keyed by split value whose entries
  hold `summary_metrics`; values are summed. Pinterest returns
  `ENGAGEMENT_RATE` as a 0–1 ratio, so it is multiplied by 100 to match the
  dashboard's percentage convention.
- `GET /v5/user_account/analytics/top_pins?start_date&end_date&sort_by&metric_types=...`
  → per-pin `metrics` map. Reported under `topPinImpressions`,
  `topPinSaves`, `topPinClicks`, `topPinOutboundClicks` — explicitly **not**
  account totals.
- `GET /v5/user_account/analytics/top_video_pins` with
  `metric_types=VIDEO_MRC_VIEW&sort_by=VIDEO_MRC_VIEW` → `videoViews`
  (Pinterest only exposes video views at pin level). Both top-pin endpoints
  require `sort_by`.
- `reach`, `audienceGrowth`, `audienceDemographics` are reported as
  `unsupported`: Pinterest has no deduplicated organic reach, only a current
  follower stock, and no audience demographic endpoint.

Ads (`GET /v5/ad_accounts/{id}/analytics` with `granularity=TOTAL`):

| Pinterest column | Dashboard metric |
| --- | --- |
| `SPEND_IN_DOLLAR` | `adSpend` |
| `TOTAL_IMPRESSION` | `impressions` |
| `PAID_IMPRESSION` | `paidImpressions` |
| `CLICKTHROUGH_1` | `clicks` |
| `ENGAGEMENT_1` | `engagement` |
| `TOTAL_CONVERSIONS` | `conversions` |

`reach` is `unsupported` for ads in this implementation: the verified column
set has no deduplicated reach column. Engagement rate is derived from
engagement ÷ impressions.

## Configuration

```dotenv
PINTEREST_CLIENT_ID=
PINTEREST_CLIENT_SECRET=
#PINTEREST_REDIRECT_URI=
#PINTEREST_SCOPES=
```

`PINTEREST_SCOPES` overrides the organic defaults (comma/space separated).
Do not put `ads:read` there unless every authorization should request paid
reporting; use the per-authorization flag instead.

## Files

- `pinterest.adapter.ts` — OAuth, refresh, account discovery, conditional
  ad-account discovery.
- `pinterest-insights.service.ts` — organic and paid metric retrieval.
- `app/auth/pinterest/callback/route.ts` — Next.js callback forwarder.
