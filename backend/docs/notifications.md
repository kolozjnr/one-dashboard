# Notifications and email

The notification center is the single entry point for authentication, billing,
team, integration, report, and support events. Feature services call
`NotificationsService.emit()` with a catalog event key; they do not render or
send email themselves.

## Delivery flow

1. The service writes an in-app notification and/or a row to
   `NotificationOutbox`, using the configured event template, channel settings,
   and user preferences.
2. For business changes that need reliable delivery, pass the active Prisma
   transaction as `tx`. Payment state and its outbox rows are committed together.
3. A periodic relay places committed outbox rows on the notification BullMQ queue.
   The worker renders the email, sends it through the active provider, and records
   success or failure in `NotificationDeliveryLog`.
4. Retryable provider failures use backoff. Admins can inspect failed deliveries
   and retry them from **Admin → Email Notifications**.

No email is sent within a registration, payment, or other business transaction.
The relay polls every five seconds by default; set `NOTIFICATION_RELAY_INTERVAL_MS`
to adjust it.

## Templates and preferences

The event catalog and initial copy live in `notification-catalog.ts` and
`notification-templates.ts`. Database templates can be edited by an admin. The
admin page also controls enabled events and their in-app/email channels. Account
verification and password reset delivery remain enabled because disabling them
would prevent secure account recovery. Users can manage per-event channel
preferences through notification settings; security-critical account alerts
bypass opt-outs.

## Email providers

SMTP is the implemented provider. Configure `EMAIL_PROVIDER=smtp`, `SMTP_URL`, and
`EMAIL_FROM`. `EMAIL_REPLY_TO` and `SUPPORT_EMAIL` are optional. Resend, Postmark,
and Amazon SES are registered placeholders; the admin page shows their missing
credentials and adapter status. Their adapters should only be implemented when
provider credentials and the desired sending configuration are supplied.

Credential environment variables are `RESEND_API_KEY`,
`POSTMARK_SERVER_TOKEN`, and `AWS_REGION`, `AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY` (optional `AWS_SESSION_TOKEN`) for SES. Credential values
are never stored in the database. `EMAIL_PROVIDER` selects the deployment default;
the admin page can store an active provider override in `SystemSetting`.
