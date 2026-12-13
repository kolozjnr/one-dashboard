# LinkedIn integrations (member profile + Company Page)

LinkedIn is modeled as **two products** in
`backend/src/modules/integrations/`, because LinkedIn treats member analytics
and organization analytics as different API products with different scopes and
approval requirements:

| Product | Provider key | Analytics | Scopes (defaults) |
| --- | --- | --- | --- |
| Member profile | `linkedin` | `memberCreatorPostAnalytics`, `memberFollowersCount` | `openid profile r_member_postAnalytics r_member_profileAnalytics` |
| Company/Organization Page | `linkedin_page` | `organizationalEntityShareStatistics`, `organizationPageStatistics`, `organizationalEntityFollowerStatistics`, `networkSizes` | `openid profile r_organization_admin r_organization_social r_organization_followers` |

Both products share **one callback path** (`/auth/linkedin/callback`); the
signed state carries the product, so the callback runs the matching adapter.

## Do not assume a permission is available

LinkedIn rejects the **entire** authorization request when even one requested
scope is not approved for the app. That is why:

- the two products request separate, minimal scope sets;
- every default can be overridden with `LINKEDIN_MEMBER_SCOPES` /
  `LINKEDIN_ORG_SCOPES` (space/comma separated) so a deployment can remove a
  product permission it has not been granted;
- an `invalid_scope` / `unauthorized_scope` redirect or token error maps to the
  `SCOPE_NOT_APPROVED` banner instead of a generic failure;
- analytics endpoints are queried one at a time and anything LinkedIn refuses
  lands in `unsupported[]` with a reason — never as zero.

Approval notes verified against LinkedIn's current documentation:

- Personal analytics requires the **Community Management API** product and
  LinkedIn approval for `r_member_postAnalytics` /
  `r_member_profileAnalytics`. Not every app is approved.
- Organization analytics requires the **Community Management API** /
  **Marketing Developer Platform** product and the person must be a Page
  **administrator** (`organizationAcls?q=roleAssignee&role=ADMINISTRATOR`).
- `r_organization_admin` covers Page details and `networkSizes`;
  `r_organization_social` covers share statistics; `r_organization_followers`
  covers follower statistics. Request all three only if the app has them.

## API version

Every `/rest/` call sends:

```
Authorization: Bearer <member token>
Linkedin-Version: 202611
X-Restli-Protocol-Version: 2.0.0
```

`202611` is the pinned default (a version lives roughly one year). Override with
`LINKEDIN_API_VERSION=YYYYMM`. The adapter resolves the version once at startup
and reuses it for discovery and insights, so a LinkedIn release cannot silently
change a response shape mid-sync.

## OAuth

- Authorize: `https://www.linkedin.com/oauth/v2/authorization`
  (`response_type=code`, `client_id`, `redirect_uri`, `state`,
  space-separated `scope`).
- Token: `POST https://www.linkedin.com/oauth/v2/accessToken` (form body,
  `client_id`/`client_secret`; `grant_type=authorization_code` or
  `refresh_token`).
- Access token: about **60 days**. A refresh token is issued only to apps
  approved for LinkedIn's refresh-token program. Without one the adapter raises
  `NEEDS_REAUTH` when the access token is near expiry, instead of pretending to
  refresh.

## Discovery

- Member: `GET https://api.linkedin.com/v2/userinfo` — `sub` is the member id.
- Page: `GET /rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=100`
  (paged), then a batch `GET /rest/organizations?ids=List(...)` lookup with a
  per-id fallback. Every administered organization becomes one
  `ConnectedAccount` with its vanity name and `https://www.linkedin.com/company/…`
  URL.

A 403 during discovery is surfaced as `UNSUPPORTED_ACCOUNT` with the missing
product/admin explanation; it is not treated as a revoked login.

## Metrics

### Member profile (`linkedin`)

`memberCreatorPostAnalytics?q=me&queryType=…&aggregation=TOTAL&dateRange=…`
totals one metric type across the member's posts in the range.

| Metric | Query type |
| --- | --- |
| Impressions | `IMPRESSION` |
| Reach | `MEMBERS_REACHED` |
| Reactions | `REACTION` |
| Comments | `COMMENT` |
| Shares | `RESHARE` |
| Saves | `POST_SAVE` |
| Link clicks | `LINK_CLICKS` |
| Profile visits | `PROFILE_VIEW_FROM_CONTENT` |
| Follower growth | `FOLLOWER_GAINED_FROM_CONTENT` |
| Followers | `GET /rest/memberFollowersCount?q=me` |
| Engagement | Sum of the returned reaction/comment/share/save/link-click counts |

`postsPublished` and a net `audienceGrowth` are unsupported for the member
product (no post-count endpoint; only a current follower total is returned).

### Company Page (`linkedin_page`)

| Metric | Endpoint / field |
| --- | --- |
| Followers | `GET /rest/networkSizes/urn:li:organization:{id}?edgeType=COMPANY_FOLLOWED_BY_MEMBER` → `firstDegreeSize` |
| Impressions | `organizationalEntityShareStatistics` → `impressionCount` (time-bound, summed) |
| Clicks | → `clickCount` |
| Reactions | → `likeCount` |
| Comments | → `commentCount` |
| Shares | → `shareCount` |
| Engagement | `reactions + comments + shares + clicks` |
| Engagement rate | `engagement / impressions × 100` |
| Page visitors | `organizationPageStatistics` (`q=organization`) → `totalPageStatistics.views.allPageViews.pageViews` |
| Follower growth / audience growth | `organizationalEntityFollowerStatistics` (time-bound) → `followerGains.organicFollowerGain + paidFollowerGain` |

`timeIntervals` uses Rest.li syntax
`(timeRange:(start:<ms>,end:<ms>),timeGranularityType:DAY)`; the range end is
advanced one day because LinkedIn treats it as exclusive. Follower statistics
end about two days before today and retain roughly 12 months.

`reach`, `postsPublished`, and post-level content rows are unsupported for
Pages: LinkedIn returns **unique impressions per day**, and summing daily
uniques is not a deduplicated range reach.

## Environment

```
LINKEDIN_CLIENT_ID / LINKEDIN_CLIENT_SECRET
LINKEDIN_REDIRECT_URI        (optional; defaults to {APP_BASE_URL}/auth/linkedin/callback)
LINKEDIN_API_VERSION         (optional; default 202611)
LINKEDIN_MEMBER_SCOPES      (optional; remove any unapproved member scope)
LINKEDIN_ORG_SCOPES         (optional; remove any unapproved Page scope)
```

Register exactly `{APP_BASE_URL}/auth/linkedin/callback` in the LinkedIn app.
The Next.js route forwards only `code`/`state`/`error*` to
`GET /api/v1/integrations/linkedin/callback`; the backend verifies the signed
state, exchanges the code, seals the token bag and returns a same-origin
`redirectUrl`.

## Security rules (enforced in code)

- Tokens are AES-256-GCM sealed in the vault; disconnect deletes them.
- The signed state binds workspace/user/product/nonce and expires in 10 minutes.
- A 403 is a missing permission (reported per metric), not a revoked token; only
  a 401 moves an account to `NEEDS_REAUTH`.
- Provider error messages are redacted before they reach a client, and missing
  metrics are reported as missing — never as `0`.
