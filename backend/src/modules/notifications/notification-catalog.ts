/**
 * Notification event catalog.
 *
 * Every email/in-app notification originates from one of these event keys. The key
 * is stable: it is stored on Notification rows, templates, preferences, the outbox
 * and delivery logs, so renaming one is a data migration, not a copy change.
 *
 * Categories and default channels are product decisions; the admin Email
 * Notifications page can switch the channels per event and edit the template.
 * `securityCritical` events bypass user opt-outs. `locked` events cannot be
 * disabled from the admin page because doing so would break account recovery.
 */

export const NOTIFICATION_CATEGORIES = [
  'AUTHENTICATION',
  'SUBSCRIPTIONS',
  'PAYMENTS',
  'TEAM',
  'INTEGRATIONS',
  'REPORTS',
  'SUPPORT',
] as const;

export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const NOTIFICATION_CHANNELS = ['IN_APP', 'EMAIL'] as const;
export type NotificationChannelKey = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_EVENT_KEYS = [
  'auth.welcome',
  'auth.email_verification',
  'auth.password_reset',
  'auth.new_login',
  'subscription.activated',
  'subscription.expiring',
  'subscription.expired',
  'subscription.upgraded',
  'subscription.cancelled',
  'payment.succeeded',
  'payment.failed',
  'payment.receipt',
  'payment.refunded',
  'team.invitation',
  'team.invitation_accepted',
  'team.role_changed',
  'team.member_removed',
  'integration.connected',
  'integration.token_expired',
  'integration.connection_revoked',
  'integration.sync_failed',
  'report.generated',
  'report.failed',
  'support.reply',
  'support.ticket_status_changed',
] as const;

export type NotificationEventKey = (typeof NOTIFICATION_EVENT_KEYS)[number];

export interface NotificationEventDefinition {
  key: NotificationEventKey;
  category: NotificationCategory;
  label: string;
  description: string;
  defaultChannels: readonly NotificationChannelKey[];
  /** Ignore user preference opt-outs (password reset, verification, new login). */
  securityCritical: boolean;
  /** Channel switches are fixed and cannot be disabled from the admin page. */
  locked: boolean;
  /** Placeholders accepted by the template renderer for this event. */
  variables: readonly string[];
}

export const NOTIFICATION_CATEGORY_LABELS: Record<NotificationCategory, string> = {
  AUTHENTICATION: 'Authentication',
  SUBSCRIPTIONS: 'Subscriptions',
  PAYMENTS: 'Payments',
  TEAM: 'Team',
  INTEGRATIONS: 'Integrations',
  REPORTS: 'Reports',
  SUPPORT: 'Support',
};

const BASE_VARIABLES = ['user_name', 'workspace_name', 'support_email', 'app_url', 'action_url'] as const;

export const NOTIFICATION_EVENTS: Record<NotificationEventKey, NotificationEventDefinition> = {
  'auth.welcome': {
    key: 'auth.welcome',
    category: 'AUTHENTICATION',
    label: 'Welcome',
    description: 'Sent when a new account and its first workspace are created.',
    defaultChannels: ['IN_APP', 'EMAIL'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES],
  },
  'auth.email_verification': {
    key: 'auth.email_verification',
    category: 'AUTHENTICATION',
    label: 'Email verification',
    description: 'Verification link sent at registration and on resend.',
    defaultChannels: ['EMAIL'],
    securityCritical: true,
    locked: true,
    variables: [...BASE_VARIABLES, 'expiry_hours'],
  },
  'auth.password_reset': {
    key: 'auth.password_reset',
    category: 'AUTHENTICATION',
    label: 'Password reset',
    description: 'Password reset link requested from the forgot-password form.',
    defaultChannels: ['EMAIL'],
    securityCritical: true,
    locked: true,
    variables: [...BASE_VARIABLES, 'expiry_minutes'],
  },
  'auth.new_login': {
    key: 'auth.new_login',
    category: 'AUTHENTICATION',
    label: 'New login',
    description: 'Security notice after a successful sign-in.',
    defaultChannels: ['IN_APP', 'EMAIL'],
    securityCritical: true,
    locked: false,
    variables: [...BASE_VARIABLES, 'login_time', 'device'],
  },
  'subscription.activated': {
    key: 'subscription.activated',
    category: 'SUBSCRIPTIONS',
    label: 'Subscription activated',
    description: 'A verified payment or an admin activation started the subscription.',
    defaultChannels: ['IN_APP', 'EMAIL'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'plan_name', 'expiry_date'],
  },
  'subscription.expiring': {
    key: 'subscription.expiring',
    category: 'SUBSCRIPTIONS',
    label: 'Subscription expiring',
    description: 'Scheduled notice before the paid period ends.',
    defaultChannels: ['IN_APP', 'EMAIL'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'plan_name', 'expiry_date'],
  },
  'subscription.expired': {
    key: 'subscription.expired',
    category: 'SUBSCRIPTIONS',
    label: 'Subscription expired',
    description: 'The paid period ended and entitlements were revoked.',
    defaultChannels: ['IN_APP', 'EMAIL'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'plan_name', 'expiry_date'],
  },
  'subscription.upgraded': {
    key: 'subscription.upgraded',
    category: 'SUBSCRIPTIONS',
    label: 'Subscription upgraded',
    description: 'A workspace moved to a higher-priced plan.',
    defaultChannels: ['IN_APP', 'EMAIL'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'plan_name', 'previous_plan_name'],
  },
  'subscription.cancelled': {
    key: 'subscription.cancelled',
    category: 'SUBSCRIPTIONS',
    label: 'Subscription cancelled',
    description: 'Immediate cancellation or a cancellation scheduled for period end.',
    defaultChannels: ['IN_APP', 'EMAIL'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'plan_name', 'expiry_date'],
  },
  'payment.succeeded': {
    key: 'payment.succeeded',
    category: 'PAYMENTS',
    label: 'Payment successful',
    description: 'A verified payment settled successfully.',
    defaultChannels: ['IN_APP'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'amount', 'currency', 'reference'],
  },
  'payment.failed': {
    key: 'payment.failed',
    category: 'PAYMENTS',
    label: 'Payment failed',
    description: 'A verified payment attempt failed.',
    defaultChannels: ['IN_APP', 'EMAIL'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'amount', 'currency', 'reference', 'reason'],
  },
  'payment.receipt': {
    key: 'payment.receipt',
    category: 'PAYMENTS',
    label: 'Payment receipt',
    description: 'Receipt email for a settled payment.',
    defaultChannels: ['EMAIL'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'amount', 'currency', 'reference', 'paid_at', 'plan_name'],
  },
  'payment.refunded': {
    key: 'payment.refunded',
    category: 'PAYMENTS',
    label: 'Refund processed',
    description: 'A full or partial refund was recorded against a payment.',
    defaultChannels: ['IN_APP', 'EMAIL'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'amount', 'currency', 'reference', 'refund_amount'],
  },
  'team.invitation': {
    key: 'team.invitation',
    category: 'TEAM',
    label: 'Team invitation',
    description: 'Workspace invitation sent to an email address.',
    defaultChannels: ['EMAIL'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'inviter_name', 'role_name', 'expiry_date'],
  },
  'team.invitation_accepted': {
    key: 'team.invitation_accepted',
    category: 'TEAM',
    label: 'Invitation accepted',
    description: 'A teammate accepted an invitation; the inviter is notified.',
    defaultChannels: ['IN_APP', 'EMAIL'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'member_name', 'role_name'],
  },
  'team.role_changed': {
    key: 'team.role_changed',
    category: 'TEAM',
    label: 'Role changed',
    description: 'A member was moved to a different workspace role.',
    defaultChannels: ['IN_APP', 'EMAIL'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'role_name'],
  },
  'team.member_removed': {
    key: 'team.member_removed',
    category: 'TEAM',
    label: 'Member removed',
    description: 'A member lost access to the workspace.',
    defaultChannels: ['IN_APP', 'EMAIL'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES],
  },
  'integration.connected': {
    key: 'integration.connected',
    category: 'INTEGRATIONS',
    label: 'Account connected',
    description: 'A provider account finished connecting to the workspace.',
    defaultChannels: ['IN_APP'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'provider_name', 'account_name'],
  },
  'integration.token_expired': {
    key: 'integration.token_expired',
    category: 'INTEGRATIONS',
    label: 'Token expired',
    description: 'A provider token can no longer be refreshed; reconnect is required.',
    defaultChannels: ['IN_APP', 'EMAIL'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'provider_name', 'account_name'],
  },
  'integration.connection_revoked': {
    key: 'integration.connection_revoked',
    category: 'INTEGRATIONS',
    label: 'Connection revoked',
    description: 'A connected account was disconnected from the workspace.',
    defaultChannels: ['IN_APP'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'provider_name', 'account_name'],
  },
  'integration.sync_failed': {
    key: 'integration.sync_failed',
    category: 'INTEGRATIONS',
    label: 'Synchronization failed',
    description: 'A scheduled or manual analytics sync failed.',
    defaultChannels: ['IN_APP', 'EMAIL'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'provider_name', 'account_name', 'reason'],
  },
  'report.generated': {
    key: 'report.generated',
    category: 'REPORTS',
    label: 'Report generated',
    description: 'A requested report finished and is ready to download.',
    defaultChannels: ['IN_APP', 'EMAIL'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'report_name'],
  },
  'report.failed': {
    key: 'report.failed',
    category: 'REPORTS',
    label: 'Report failed',
    description: 'A requested report could not be generated.',
    defaultChannels: ['IN_APP', 'EMAIL'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'report_name', 'reason'],
  },
  'support.reply': {
    key: 'support.reply',
    category: 'SUPPORT',
    label: 'Support reply',
    description: 'Platform support replied to a workspace ticket.',
    defaultChannels: ['IN_APP', 'EMAIL'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'ticket_subject'],
  },
  'support.ticket_status_changed': {
    key: 'support.ticket_status_changed',
    category: 'SUPPORT',
    label: 'Ticket status changed',
    description: 'The status of a support ticket changed.',
    defaultChannels: ['IN_APP', 'EMAIL'],
    securityCritical: false,
    locked: false,
    variables: [...BASE_VARIABLES, 'ticket_subject', 'ticket_status'],
  },
};

export function isNotificationEventKey(value: string): value is NotificationEventKey {
  return Object.prototype.hasOwnProperty.call(NOTIFICATION_EVENTS, value);
}

export function notificationEvent(key: NotificationEventKey): NotificationEventDefinition {
  return NOTIFICATION_EVENTS[key];
}

export function eventsByCategory(): Array<{ category: NotificationCategory; label: string; events: NotificationEventDefinition[] }> {
  return NOTIFICATION_CATEGORIES.map((category) => ({
    category,
    label: NOTIFICATION_CATEGORY_LABELS[category],
    events: NOTIFICATION_EVENT_KEYS.map((key) => NOTIFICATION_EVENTS[key]).filter((event) => event.category === category),
  }));
}
