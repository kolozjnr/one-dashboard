# Data model and tenant boundaries

The schema models a person (`User`) separately from a customer account (`Workspace`). A person may belong to multiple workspaces through `WorkspaceMembership`; each workspace has one accountable owner and its own subscription. Workspace roles are created per workspace and grant named permissions through `RolePermission`; the catalog includes built-in keys plus workspace-scoped custom permissions. `MembershipRole` can assign multiple roles to one member. Platform access uses separate `AdminRole`, `AdminPermission`, and `AdminMembership` records — platform roles never grant workspace permissions and vice versa.

## Entity groups

- **Identity and membership:** `User`, `UserProfile`, `Workspace`, `WorkspaceMembership`, `Invitation`, `Role`, `Permission`, `RolePermission`, `MembershipRole`, `InvitationRole`.
- **Billing:** `SubscriptionPlan`, `PlanFeature`, `Subscription`, `SubscriptionEvent`, `Payment`, `PaymentGateway`, `PaymentEvent`, `PaymentRefund`, `Coupon`, `CouponRedemption`, `UsageCounter`.
- **Payment gateways:** `PaymentGateway` holds one row per provider (`paystack`, `flutterwave`, `stripe`, `paypal`) with `status` (`ACTIVE`/`INACTIVE`), non-secret `config` JSON (environment, currency, optional `currencies` allow-list), encrypted `credentialsCiphertext`, activation and last-test metadata. It is `ACTIVE` only when every adapter-required credential and configuration key is present; read paths expose key *names* only. `Payment` carries the transaction itself — globally unique `reference`, nullable `idempotencyKey`, unique `(provider, providerReference)` and `(provider, providerPaymentId)` identifiers for retry and duplicate-payment protection, `checkoutUrl`, `customerEmail`, `channel`, `failureReason`, `verifiedAt` + `verificationSource` (where the outcome was established: `verify_endpoint`, `webhook`, `admin_verification`, `workspace`, `manual_evidence`), `refundedAmount`, and provider-echoed `metadata` (including `providerTransactionId` used for refunds and event matching). `PaymentEvent` logs inbound webhook deliveries, unique on `provider:eventId` (`idempotencyKey`) and `(provider, providerEventId)`; invalid-signature attempts are keyed by body digest instead of the untrusted event ID. `PaymentRefund` records each refund attempt with its provider status and requester. `Subscription` stores `autoRenew`, `paymentProvider`, encrypted reusable customer/authorization references, `nextRenewalDate`, `renewalStatus`, and last-attempt status/timestamp. Raw card data and CVV are never persisted; provider authorization references are not serialized to clients. Stripe and Paystack may renew with a verified reusable authorization; the current Flutterwave and PayPal hosted one-time checkout adapters explicitly remain manual-renewal-only.
- **Providers and analytics:** `IntegrationProvider`, `Website`, `ConnectedAccount`, `IntegrationSelection`, `AccountMetricCapability`, `AnalyticsMetric`, `AnalyticsSnapshot`, `ProviderResponse`, `SocialPost`, `SyncJob`, `Report`.
- **Platform operations:** `Notification`, `SupportTicket`, `SupportMessage`, `SupportAttachment`, `AuditLog`, `AdminRole`, `AdminPermission`, `AdminMembership`, `BrandSettings`, `SystemSetting`, `Announcement`, `FeatureFlag`.

Support threads use `SupportTicket` and `SupportMessage`; staff-only messages carry `isInternal` and are filtered from subscriber reads. `SupportAttachment` stores validated file bytes and metadata under the ticket's workspace key, with a SHA-256 digest. Ticket ownership is tied to the creating workspace membership; administrator assignment references a platform user.

## Connected accounts and integration selections

`ConnectedAccount` is the normalized row for one provider account: workspace/provider and provider account IDs, `displayName` (user-editable; `displayNameCustomized` marks a custom label while `providerDisplayName` preserves the provider's own name across reconnects), optional `username`, `accountType`, `profileUrl`, granted `scopes`, `status`, `credentialsCiphertext` + `credentialsExpiresAt`, `lastSyncedAt`, `syncEnabled`, `lastSyncStatus` + `lastSyncError`, `connectedAt`, `disconnectedAt`, and soft-delete `deletedAt`. A workspace may hold several accounts from the same provider (for example multiple Instagram Business accounts or Facebook Pages); the row is unique on `(workspaceId, providerId, providerAccountId)`, so selecting an already-connected account reuses it rather than duplicating it. The plan's `maxConnectedAccounts` limit is enforced server-side for the whole selection batch; existing active rows being reconnected consume no extra seat.

`IntegrationSelection` holds discovered-but-unconfirmed OAuth accounts for at most 15 minutes. Its `payloadCiphertext` (AES-256-GCM, same vault as credentials) carries the token material and account previews, and is wiped — together with `status = CONSUMED`/`CANCELED`/`EXPIRED` — when the selection is connected, canceled or expires. Disconnect revokes the provider grant where supported, cancels queued/running `SyncJob`s, disables future sync, destroys credentials, and soft-deletes the account, leaving `AnalyticsSnapshot`/`SocialPost` history available under the plan's retention window.

## Analytics normalization

`AnalyticsMetric` is the persisted form of the registry definition
(`src/modules/analytics/metric-registry.ts`): unique `key` (canonical id),
display metadata, `category`, `dataType`, `unit`, `aggregation`, `platforms`,
`supportedAccountTypes`, `availability` (`AVAILABLE`/`CONDITIONAL`/`DERIVED`/
`UNAVAILABLE`), `visualizationType`, `comparisonSupport`, `isCommon` and
`formula`. The code registry remains the source of truth; a sync upserts the row
so dashboards can query metadata without a deploy.

`AnalyticsSnapshot` is one observation per workspace/account/metric/period
(unique on those four columns). It stores `value` as `Decimal(24, 6)`, optional
dimension breakdowns, `aggregationLevel` (`account`, `content`, `platform`,
`workspace`) and a `source` JSON object with the provider, product, provider
account id, provider field, adapter and retrieval timestamp. A retried sync
updates the existing period instead of duplicating it. A metric that the provider
did not report is **not** written as a zero snapshot.

`AccountMetricCapability` records what one account can report. `availability`
is `AVAILABLE`, `CONDITIONAL`, `DERIVED` or `UNAVAILABLE`; `reason` is a safe
human-readable explanation for a gap (never a token or payload), and
`lastObservedAt` marks a demonstrated metric. Capabilities are unique per
workspace/provider/metric/account.

`ProviderResponse` optionally stores sanitized provider payloads for debugging
and reprocessing. It keeps the workspace, optional account, provider/product,
method, sanitized endpoint (secret query values redacted), HTTP status, duration,
error kind, sanitized JSON payload, payload size, truncation flag and
`collectedAt`. Capture is selective (`ANALYTICS_RAW_CAPTURE=errors` by default)
and never stores credentials, cookies or authorization headers. See
`docs/analytics-metrics.md` for registry semantics, engagement-rate formulas,
aggregation rules and missing-data behaviour.

## Reports and generated files

`Report` is the durable record of one generated export: workspace, requesting user, type (`overall`, `social`, `website`, `audience`, `content`), format (`PDF`, `CSV`, `XLSX`), status (`QUEUED`, `PROCESSING`, `COMPLETED`, `FAILED`, `EXPIRED`), date range, selected account/platform/metric/website ids, the resolved `scope` and `document` JSON preview, storage key/file name/content type/size/SHA-256 checksum, queued/started/completed timestamps, generation duration, download count and last download, expiry, soft-delete and a safe error code/message. The document JSON lets the UI preview a report without re-querying analytics.

The file itself is written by `ReportGenerationService` under `REPORT_STORAGE_DIR` (default `backend/storage/reports`) — never under the Next.js public directory — with mode `0600`. The row stores only the relative key (`<workspaceId>/<reportId>.<ext>`); every read resolves that key through a traversal-safe path check and streams through the permission-guarded download route. Deleting a report soft-deletes the row, clears the preview document and unlinks the file; retention defaults to 30 days (`REPORT_RETENTION_DAYS`).

## Tenant rules

Workspace-owned rows store `workspaceId` and have a foreign key to `Workspace`. For dependent records, composite foreign keys pair `workspaceId` with the related record ID (including role grants, notifications, subscription events/payments, website-linked accounts, analytics, posts, sync jobs, and support threads). This prevents a row from linking a workspace to another tenant's record at the database layer.

Application queries must still authorize the authenticated user for the requested workspace and include `workspaceId` in every record lookup. `TenantAccessService` provides permission checks and where-clause helpers; it must receive the user identity from a trusted authentication guard, never from a caller-supplied user ID. `AccessTokenGuard` and `PermissionsGuard` are registered globally: every protected route is checked server-side against database membership, role grants, and plan entitlements before a handler runs.

Global catalog/settings records (permissions, plans, providers, metrics, system settings, announcements) are platform scoped. `BrandSettings` and `FeatureFlag` may be global or workspace-specific. Tokens and provider credentials must be hashed or encrypted before persistence; `Invitation.tokenHash`, `ConnectedAccount.credentialsCiphertext`, and `PaymentGateway.credentialsCiphertext` use versioned AES-256-GCM envelopes. Key material belongs in deployment secrets, outside PostgreSQL. Keep old key versions configured during rotation; reads re-encrypt records under the active version with compare-and-set updates.

## Retention and deletion

Users, workspaces, connected accounts, and social posts include `deletedAt` for soft deletion. Payments and subscription history restrict destructive parent deletion. Workspace-owned operational records cascade with workspace deletion where their history is not legally required; production retention policy should be confirmed before enabling workspace deletion. Audit events retain actor/workspace references as nullable values so records can survive account/workspace removal.

## Migration safety

Migrations are applied with `prisma migrate deploy` (never `migrate reset` against a shared or production database). Review migration SQL and take a database backup before applying it to any persistent environment. PostgreSQL cannot use a newly added enum value inside the transaction that created it, so enum additions ship as a migration separate from the columns/defaults that reference them.
