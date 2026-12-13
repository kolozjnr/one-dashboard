# Slack integration (OAuth v2, user scopes)

Slack is a **workspace/productivity** integration, not a social network. It
shares the OAuth plumbing (signed state, vault, per-provider callback) but not
the follower/post metric model.

## Minimum scopes by default

| Scope | Why |
| --- | --- |
| `team:read` | workspace name/domain (`team.info`) |
| `channels:read` | public channel metadata the connected person can already see (`conversations.list`, `types=public_channel`) |

User scopes are requested with Slack's `user_scope` parameter, never `scope`:
channel visibility depends on the person's membership, and a bot token would
only see channels the app was invited to. The token response's
`authed_user.access_token` is stored; the top-level bot token is ignored.

### Activity is opt-in, public-only and count-only

`includeActivity: true` on `POST /workspaces/:id/integrations/authorize` adds
`channels:history` for that authorization only. When granted, the insights
service counts messages in a bounded sample (up to 10) of **public** channels
where the person is a member:

- message bodies are never read into a response, logged or persisted,
- only counts are stored (`messages`, `activeChannels`),
- system events (joins/leaves/topic changes) are excluded,
- `has_more`/200-message pages mean the count is explicitly a sample.

Private channels (`groups:read`), DMs (`im:read`, `mpim:read`) and the member
directory (`users:read`) are never requested. Those metrics are reported as
permanently unsupported with the privacy reason, not as transient failures.

## OAuth

- Authorize: `https://slack.com/oauth/v2/authorize`
  (`client_id`, `user_scope`, `redirect_uri`, `state`). Scopes are
  comma-separated.
- Token: `POST https://slack.com/api/oauth.v2.access` with form fields
  `client_id`, `client_secret`, `code`, `redirect_uri`.
- Slack answers with HTTP 200 and `{ ok: false, error }` for failures; the
  shared HTTP client turns that into a typed error. `invalid_auth`,
  `not_authed`, `token_expired`, `token_revoked` and `account_inactive` map to
  `AUTH`; `missing_scope` is a configuration/consent gap, not a revocation.
- User tokens are long-lived. If Slack token rotation is enabled for a bot
  token, the adapter refreshes with `grant_type=refresh_token` and keeps the
  rotated refresh token. User grants are not tied to a bot `expires_in`.
- Redirect URL: `{APP_BASE_URL}/auth/slack/callback`
  (`SLACK_REDIRECT_URI` overrides).

## Discovery

1. `GET /api/auth.test` (Bearer user token) → `team_id`, `team`, `url`. This
   works without scopes and establishes the workspace identity.
2. `GET /api/team.info` → name/domain. Failure (e.g. `team:read` withheld) is
   non-fatal; the workspace still connects.

One row is stored per workspace with kind `SLACK_WORKSPACE`. The account
summary carries the granted scopes so the insights layer can decide whether
channel metadata/activity was authorized.

## Retrieved data

| Source | Metric / detail |
| --- | --- |
| `conversations.list` (`public_channel`, bounded to 400) | `channels`; channel names in `details` |
| `conversations.history` (opt-in, ≤10 member public channels) | `messages`, `activeChannels`; per-channel counts in `details` |

Permanently unsupported (privacy/config, not a temporary outage):

- `members` — needs `users:read` and would expose the member directory,
- `privateChannels` — needs `groups:read`,
- `directMessages` — never requested,
- `messageContent` — only counts are kept.

## Configuration

```dotenv
SLACK_CLIENT_ID=
SLACK_CLIENT_SECRET=
#SLACK_REDIRECT_URI=
#SLACK_SCOPES=
```

`SLACK_SCOPES` overrides the defaults (comma/space separated). Do not add
`channels:history` there unless every authorization should request message
history; prefer the per-authorization `includeActivity` flag.

## Files

- `slack.adapter.ts` — OAuth, refresh, workspace discovery, channel/history
  helpers.
- `slack-insights.service.ts` — public-channel metadata, bounded activity
  counts and privacy boundaries.
- `app/auth/slack/callback/route.ts` — Next.js callback forwarder.
