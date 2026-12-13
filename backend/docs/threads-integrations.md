# Threads integration (official Threads API)

Threads is a single product (`threads`) using the official Threads API. It has
its **own app id/secret** issued by Meta — it is not the Facebook/Instagram app.

## OAuth and token lifecycle

1. Authorize: `https://threads.com/oauth/authorize`
   (`client_id`, `redirect_uri`, `scope`, `response_type=code`, `state`).
2. `POST https://graph.threads.net/oauth/access_token` with
   `client_id`, `client_secret`, `grant_type=authorization_code`,
   `redirect_uri`, `code` → **short-lived token (1 hour)**.
3. Immediately exchange it at
   `GET https://graph.threads.net/access_token?grant_type=th_exchange_token`
   (+ `client_secret`, `access_token`) → **long-lived token (60 days)**.
   A connection that stored only the short-lived token would be unusable by
   the next sync, so the callback always performs this exchange.
4. Refresh a long-lived token at
   `GET https://graph.threads.net/refresh_access_token?grant_type=th_refresh_token`
   (+ `access_token`). Threads only allows refresh when the token is at least
   24 hours old; proactive refresh happens within 7 days of expiry.

Redirect URI: `{APP_BASE_URL}/auth/threads/callback`
(`THREADS_REDIRECT_URI` overrides).

## Scopes

Defaults: `threads_basic`, `threads_manage_insights`.

Publishing (`threads_content_publish`) and reply-management permissions are
**not requested** because this module never publishes or replies. If publishing
is implemented later, add those scopes to `THREADS_SCOPES` together with the
publishing code and app review.

## Metrics

Account totals — `GET /v1.0/{user-id}/threads_insights` with
`metric=views,likes,replies,reposts,quotes&since&until`:

- `views` is a time series and is summed.
- `likes`, `replies`, `reposts`, `quotes` are total values for the range.
- `followers_count` is fetched in a **separate** request without
  `since`/`until` (the API explicitly does not support the range for that
  metric), and the current total is stored as `followers`.
- `audienceGrowth` is `unsupported`: the API returns a current follower total
  only, so net growth is not derived.
- `engagement` is likes + replies + reposts + quotes; `engagementRate` is
  engagement ÷ views.
- User insights reject `since` before **April 13, 2024** (Unix
  `1712991600`); the request clamps to that floor.

Content performance:

- `GET /v1.0/{user-id}/threads?fields=id,media_type,media_url,permalink,text,timestamp,shortcode`
  supplies `postsPublished` (posts inside the range).
- Per-post `GET /v1.0/{media-id}/insights?metric=views,likes,replies,reposts,quotes,shares`
  is sampled for the **8 most recent** posts to stay within rate limits.
  The aggregate is stored as `postViews`, `postEngagement` and `shares` with
  `dimensions.sampled` recording the sample size. These are labelled as
  recent-post metrics, never as whole-account totals.
- `reach` is `unsupported`: the Threads API has no deduplicated reach metric.

## Configuration

```dotenv
THREADS_APP_ID=
THREADS_APP_SECRET=
#THREADS_REDIRECT_URI=
#THREADS_SCOPES=
```

## Files

- `threads.adapter.ts` — OAuth, short→long token exchange, refresh, profile
  and media retrieval.
- `threads-insights.service.ts` — user and sampled media insights.
- `app/auth/threads/callback/route.ts` — Next.js callback forwarder.
