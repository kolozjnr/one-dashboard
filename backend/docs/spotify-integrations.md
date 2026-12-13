# Spotify integration (Web API)

Spotify is a **library/listening** integration, not a social network. It is
deliberately not wired into the Instagram-style follower/post metric model and
does not appear in the social analytics platform picker with invented
engagement cards.

## What the general Web API can and cannot do

The Spotify Web API is a listener API. With the person's consent it can read:

- their profile (`GET /v1/me`),
- their playlists (`GET /v1/me/playlists`),
- their saved tracks and albums (`GET /v1/me/tracks`, `GET /v1/me/albums`),
- their own top artists/tracks (`GET /v1/me/top/{type}`),
- a bounded sample of recent plays (`GET /v1/me/player/recently-played`).

It **cannot** provide artist analytics. Stream counts, monthly listeners,
listener demographics/geography, saves per track and revenue/royalties belong
to **Spotify for Artists**, which has no public API. This integration reports
those as `unsupported[]` with that exact explanation; it never fabricates
artist KPIs from the listener API.

## OAuth

- Authorize: `https://accounts.spotify.com/authorize`
  (`response_type=code`, `client_id`, `redirect_uri`, space-separated `scope`,
  `state`).
- Token: `POST https://accounts.spotify.com/api/token` with HTTP Basic
  (`client_id:client_secret`) and form fields
  `grant_type=authorization_code`, `code`, `redirect_uri`.
- Refresh: same endpoint with `grant_type=refresh_token`, `refresh_token`.
  Spotify refresh tokens are long-lived and are **not rotated**; the existing
  refresh token is kept.
- Access tokens last 1 hour. The integration refreshes them proactively through
  the shared signed-state/vault pipeline.
- Redirect URI: `{APP_BASE_URL}/auth/spotify/callback`
  (`SPOTIFY_REDIRECT_URI` overrides).
- No PKCE is used because the server holds a client secret (Spotify's
  Authorization Code flow for confidential clients). No token ever reaches the
  browser.

### Access policy

New Spotify apps start on the **Personal** tier:

- Personal tier: for the app owner and up to five other Spotify users added in
  User Management; the app owner needs Spotify Premium. This is the tier a
  self-hosted/personal deployment will normally use.
- Business tier: for shipping a product to all Spotify users; requires a
  registered business, business verification and Spotify's approval. An app
  stays on its current tier while the application is under review.

Personal-tier profiles may omit `country`, `product`, `email` and
explicit-content fields from `/v1/me`. This integration treats those fields as
optional: the profile still connects using `id` + `display_name`, and any
missing field is simply not reported. The tier is a deployment/approval
concern, not something the code can bypass; a Personal app still connects up to
five people exactly as documented here.

### Default scopes

```
user-read-private playlist-read-private user-library-read
user-top-read user-read-recently-played
```

All read-only. `user-follow-read` is deliberately absent: followed-artist
listing is not part of this feature set and is reported as unsupported rather
than requested.

## Retrieved data

| Source | Dashboard metric / detail |
| --- | --- |
| `GET /v1/me` → `followers.total` | `profileFollowers` |
| `GET /v1/me/playlists` → `total` | `playlists`; playlist names in `details` |
| `GET /v1/me/tracks` → `total` | `savedTracks` |
| `GET /v1/me/albums` → `total` | `savedAlbums` |
| `GET /v1/me/top/artists` → `items` | artist names in `details` |
| `GET /v1/me/top/tracks` → `items` | track names in `details` |
| `GET /v1/me/player/recently-played?limit=50` | `recentlyPlayed` (sample size, not a period total; listening history is not returned beyond the aggregate count) |

`details` is presentation-only content returned alongside an insights sync. It
is never persisted as a metric and never treated as a time series.

Every call is fetched independently. A missing/denied scope (HTTP 403) turns
that metric into an `unsupported[]` entry; a token loss (HTTP 401) raises
`REVOKED_PERMISSION` and moves the account to `NEEDS_REAUTH`.

## Explicit limitations

Always reported as unsupported, regardless of account type:

- artist stream counts,
- monthly listeners,
- listener demographics/geography,
- artist revenue/royalties.

These require Spotify for Artists (or distributor reporting) and are not
available through the general Spotify Web API.

## Configuration

```dotenv
SPOTIFY_CLIENT_ID=
SPOTIFY_CLIENT_SECRET=
#SPOTIFY_REDIRECT_URI=
#SPOTIFY_SCOPES=
```

`SPOTIFY_SCOPES` overrides the defaults (comma/space separated).

## Files

- `spotify.adapter.ts` — OAuth, refresh, profile discovery, bounded library
  reads.
- `spotify-insights.service.ts` — inventory metrics, content details and
  explicit artist-analytics limitations.
- `app/auth/spotify/callback/route.ts` — Next.js callback forwarder.
