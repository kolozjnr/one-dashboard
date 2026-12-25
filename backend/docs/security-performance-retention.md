# Security, performance, and retention review

## Security controls reviewed

- Access cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` in production. Access-token validation also checks the database session and current user state.
- Mutating browser requests require same-origin validation and a constant-time double-submit CSRF token. Webhooks skip CSRF only because they verify provider signatures against the exact raw body.
- Workspace and platform permissions use separate membership tables and server-side guards. Workspace data queries inspected include `workspaceId` predicates; admin access uses platform role grants.
- OAuth uses signed, expiring, one-use state. X uses PKCE; the integrations documentation identifies provider flows where PKCE is unavailable or not supported.
- Prisma query builders are used for application data access. No unsafe raw SQL interpolation was found in the reviewed paths.
- User/workspace brand uploads validate size and file signatures. React escapes rendered text; avoid adding `dangerouslySetInnerHTML` for user content.
- Provider calls use bounded timeouts. Webhook payload storage now applies the provider payload sanitizer and a 64 KB limit.
- AES-256-GCM vaults use explicit `v1`/`v2` envelopes. Keep key versions in deployment secret storage and retain old keys until lazy re-encryption finishes. `PAYMENT_ENCRYPTION_ACTIVE_VERSION` and `INTEGRATIONS_ENCRYPTION_ACTIVE_VERSION` select the write key.
- The global request limiter uses Redis storage, with a bounded process-local fallback if Redis is unavailable. Per-route auth limits remain in place.

## Performance controls

- Dashboard overview responses are cached for 20 seconds in Redis. Cache keys contain the workspace ID and a digest of date/account/platform filters. Cache failures fall through to workspace-scoped database reads.
- Existing schema indexes cover workspace/status/time paths for memberships, subscriptions, payments, connected accounts, reports, website events, sync jobs, notifications, and audit logs.
- Dashboard reads aggregate persisted snapshots and do not call social providers. Provider work runs in synchronization jobs.
- Query timing logs emit only duration and a SQL fingerprint when a query exceeds `PRISMA_SLOW_QUERY_THRESHOLD_MS` (default 1000 ms); parameters and SQL text are not logged.
- Provider HTTP clients enforce 15 second timeouts. Queue worker concurrency is configured at each worker; review provider-specific limits before increasing it.

## Retention and deletion policy

| Data | Policy | Current enforcement |
| --- | --- | --- |
| Analytics snapshots | Retain according to the customer plan's analytics history. Do not purge as generic operational cleanup. | No global purge job. |
| Raw provider responses | 14 days; diagnostics only, sanitized, and size capped. | `ProviderResponseService.prune()` supports this cutoff, but no scheduled caller is currently registered. |
| Website events | Retain until a product/legal retention window is approved; do not silently delete tracked business history. | No purge job. |
| Audit logs | Append-only and retained indefinitely unless a separate approved archival process is introduced. | Database triggers reject update, delete, and truncate. |
| Expired reports | Mark expired and remove stored report files; keep the report row for history. | Purged in bounded batches when that workspace's report list/detail is accessed; no global sweep. |
| Disconnected account history | Preserve the disconnected account tombstone and existing analytics history. | Disconnect revokes credentials and soft-deletes the account; no hard-delete retention job. |
| Notification delivery logs/outbox | Delivery logs 90 days; sent outbox 30 days; failed outbox 180 days. | Notification maintenance invokes these bounded age-based deletes. |

Before introducing automated deletion for the currently unbounded analytics snapshots or website events, set an explicit product retention duration and verify plan entitlements and legal requirements. Audit history must remain append-only.

## Follow-up items

- Schedule provider-response pruning and expired-report sweeps independently of customer reads.
- Consider a Redis-backed per-workspace invalidation/version for the short dashboard cache if near-real-time updates become a requirement; current TTL is 20 seconds.
- Monitor the new slow-query fingerprints and add indexes only for observed slow query shapes.
