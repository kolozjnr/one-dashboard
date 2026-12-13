# Snapchat integrations (Public Profile + Ads)

Snapchat is modeled as **two products with separate permission sets and
separate analytics services**:

| Product | Provider key | Scope | Host | Data |
| --- | --- | --- | --- | --- |
| Public Profile (organic) | `snapchat_public_profile` | `snapchat-profile-api` | `businessapi.snapchat.com` | profile, views/viewers, subscribers, story/spotlight stats |
| Ads (Marketing) | `snapchat_ads` | `snapchat-marketing-api` | `adsapi.snapchat.com` | advertiser spend, impressions, reach, clicks/swipes, conversions, video views |

> Marketing API access **does not** grant organic Snap analytics access.
> `snapchat-ads-insights.service.ts` never calls the Public Profile API, and
> `snapchat-public-profile-insights.service.ts` never calls the Marketing API.
> The two datasets are never combined into one snapshot.

Both products share one callback path (`/auth/snapchat/callback`); the signed
state carries the product, so the callback runs the matching adapter with the
matching client credentials and scope.

## OAuth

- Authorize: `https://accounts.snapchat.com/login/oauth2/authorize`
  (`response_type=code`, `client_id`, `redirect_uri`, `scope`, `state`).
- Token: `POST https://accounts.snapchat.com/login/oauth2/access_token`
  (`grant_type=authorization_code|refresh_token`, `client_id`,
  `client_secret`, `code`/`refresh_token`, `redirect_uri` for the code grant).
- Access tokens last ~3600 s. The refresh token is **rotated** on refresh; the
  new token is stored every time. Because the token lifetime is shorter than
  the 7-day refresh head start, each sync refreshes proactively.
- Redirect URI for both products: `{APP_BASE_URL}/auth/snapchat/callback`.

### Credentials

Use `SNAPCHAT_PROFILE_CLIENT_ID/SECRET` for the Public Profile app and
`SNAPCHAT_ADS_CLIENT_ID/SECRET` for the Marketing app. When one app owns both
scopes, the shared `SNAPCHAT_CLIENT_ID/SECRET` fallbacks are used. Scope lists
can be overridden with `SNAPCHAT_PROFILE_SCOPES` / `SNAPCHAT_ADS_SCOPES`.

## Public Profile (organic)

The Public Profile API is **allowlist-only**. Send only the OAuth client id to
the Snap contact for allowlisting.

- Discovery: `GET https://businessapi.snapchat.com/v1/public_profiles/my_profile`
  → `public_profile` (`id`, `display_name`, `snap_user_name`,
  `profile_tier`, …).
- Stats:
  `GET /v1/public_profiles/{profile_id}/stats?granularity=TOTAL&startTime=...&endTime=...&fields=...`
  (90-day window max; `yyyy-mm-ddThh:mm:ss` UTC).
- Requested fields: `VIEWS`, `VIEWERS`, `REPLIES`, `INTERACTIONS`, `SHARES`,
  `SUBSCRIBERS`, `SUBSCRIBERS_GAINED`, `STORY_VIEWS`, `STORY_UNIQUES`,
  `STORY_SUBSCRIBES`, `SPOTLIGHT_VIEWS`, `SPOTLIGHT_UNIQUES`,
  `SAVED_STORY_VIEWS`.
- Snap rejects the **whole** request when one field is invalid for the asset
  type, so the service retries once with a conservative core set
  (`VIEWS`, `VIEWERS`, `INTERACTIONS`, `SUBSCRIBERS`, `SUBSCRIBERS_GAINED`)
  and reports anything absent as `unsupported`.

Mapping:

| Snap field | Dashboard metric |
| --- | --- |
| `VIEWS` | `impressions` |
| `VIEWERS` | `reach` |
| `INTERACTIONS` | `engagement` |
| `REPLIES` | `replies` |
| `SHARES` | `shares` |
| `SUBSCRIBERS` | `followers` |
| `SUBSCRIBERS_GAINED` | `audienceGrowth` |
| `STORY_VIEWS` | `storyViews` |
| `STORY_UNIQUES` | `storyReach` |
| `STORY_SUBSCRIBES` | `storySubscribes` |
| `SPOTLIGHT_VIEWS` | `spotlightViews` |
| `SPOTLIGHT_UNIQUES` | `spotlightReach` |
| `SAVED_STORY_VIEWS` | `savedStoryViews` |

Audience demographics and a post count are `unsupported` for this endpoint.

## Ads (Marketing API)

- Discovery:
  `GET https://adsapi.snapchat.com/v1/me/organizations?with_ad_accounts=true`
  → `organizations[].organization.ad_accounts[]`. Each ad account becomes a
  separate connection; roles are stored as tasks.
- Stats:
  `GET https://adsapi.snapchat.com/v1/adaccounts/{id}/stats?granularity=TOTAL&start_time=...&end_time=...&fields=...`
  → `total_stats[].total_stat.stats`.
- Requested fields: `impressions`, `spend`, `swipes`, `uniques`,
  `conversion_purchases`, `video_views`.

Mapping:

| Snap field | Dashboard metric | Note |
| --- | --- | --- |
| `impressions` | `impressions` | paid |
| `spend` | `adSpend` | micro-currency ÷ 1,000,000 |
| `swipes` | `clicks` | paid clicks/swipes |
| `uniques` | `reach` | paid reach, not organic |
| `conversion_purchases` | `conversions` | purchase conversions |
| `video_views` | `videoViews` | |

`engagement` is `unsupported` (the API reports swipes/conversions, not an
organic engagement total). `followers` and `audienceGrowth` are `unsupported`
for ad accounts on purpose: paid reach is never presented as an organic
audience.

## Configuration

```dotenv
SNAPCHAT_PROFILE_CLIENT_ID=
SNAPCHAT_PROFILE_CLIENT_SECRET=
#SNAPCHAT_PROFILE_REDIRECT_URI=
#SNAPCHAT_PROFILE_SCOPES=
SNAPCHAT_ADS_CLIENT_ID=
SNAPCHAT_ADS_CLIENT_SECRET=
#SNAPCHAT_ADS_REDIRECT_URI=
#SNAPCHAT_ADS_SCOPES=
#SNAPCHAT_CLIENT_ID=
#SNAPCHAT_CLIENT_SECRET=
#SNAPCHAT_REDIRECT_URI=
```

## Files

- `snapchat.adapter.ts` — shared OAuth transport + the two adapters/discovery
  flows.
- `snapchat-public-profile-insights.service.ts` — organic stats only.
- `snapchat-ads-insights.service.ts` — advertiser stats only.
- `app/auth/snapchat/callback/route.ts` — Next.js callback forwarder.
