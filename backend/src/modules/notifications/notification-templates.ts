import type { NotificationEventKey } from './notification-catalog';

/**
 * Built-in email templates. Admin edits are stored as overrides in
 * NotificationTemplate; these values are the reset target and the fallback when no
 * override exists. Subjects must stay on one line; bodies are plain text.
 */
export interface NotificationTemplateDefinition {
  subject: string;
  body: string;
}

export const DEFAULT_NOTIFICATION_TEMPLATES: Record<NotificationEventKey, NotificationTemplateDefinition> = {
  'auth.welcome': {
    subject: 'Welcome to Metrispot, {{user_name}}',
    body: [
      'Hi {{user_name}},',
      '',
      'Welcome to Metrispot! Your workspace {{workspace_name}} is ready. Connect a data source to start seeing your analytics in one place.',
      '',
      'Open your dashboard: {{action_url}}',
      '',
      'Need help? Contact {{support_email}}.',
    ].join('\n'),
  },
  'auth.email_verification': {
    subject: 'Verify your email address, {{user_name}}',
    body: [
      'Hi {{user_name}},',
      '',
      'Thanks for signing up for Metrispot! Please verify your email address to activate your account and enable sign in. This verification link expires in {{expiry_hours}} hours and can only be used once.',
      '',
      'Verify your email: {{action_url}}',
      '',
      'If you did not create a Metrispot account, you can safely ignore this email or contact {{support_email}}.',
    ].join('\n'),
  },
  'auth.password_reset': {
    subject: 'Reset your Metrispot password',
    body: [
      'Hi {{user_name}},',
      '',
      'We received a request to reset your Metrispot password. This link expires in {{expiry_minutes}} minutes and can be used once.',
      '',
      'Reset your password: {{action_url}}',
      '',
      'If you did not request this, no action is needed. Contact {{support_email}} if you are concerned.',
    ].join('\n'),
  },
  'auth.new_login': {
    subject: 'New login to your Metrispot account',
    body: [
      'Hi {{user_name}},',
      '',
      'A new login to your Metrispot account was detected at {{login_time}}.',
      '',
      'Device: {{device}}',
      '',
      'If this was you, no action is needed. If not, reset your password immediately and contact {{support_email}}.',
    ].join('\n'),
  },
  'subscription.activated': {
    subject: 'Your {{plan_name}} plan is active',
    body: [
      'Hi {{user_name}},',
      '',
      'Your {{plan_name}} subscription for {{workspace_name}} is now active. Your plan entitlements have been applied.',
      '',
      'Review billing: {{action_url}}',
      '',
      'Thank you for choosing Metrispot.',
    ].join('\n'),
  },
  'subscription.expiring': {
    subject: 'Your subscription expires on {{expiry_date}}',
    body: [
      'Hi {{user_name}},',
      '',
      'Your {{plan_name}} plan for {{workspace_name}} expires on {{expiry_date}}.',
      '',
      'Review your plan to keep dashboards, reports and connected accounts available: {{action_url}}',
      '',
      'Questions? Contact {{support_email}}.',
    ].join('\n'),
  },
  'subscription.expired': {
    subject: 'Your Metrispot subscription has expired',
    body: [
      'Hi {{user_name}},',
      '',
      'Your {{plan_name}} plan for {{workspace_name}} has expired. Paid features are now unavailable until you choose a plan.',
      '',
      'Reactivate your plan: {{action_url}}',
      '',
      'Need help? Contact {{support_email}}.',
    ].join('\n'),
  },
  'subscription.upgraded': {
    subject: 'Your subscription has been upgraded',
    body: [
      'Hi {{user_name}},',
      '',
      'Your workspace {{workspace_name}} moved from {{previous_plan_name}} to {{plan_name}}. The new plan limits are active immediately.',
      '',
      'Review your plan: {{action_url}}',
      '',
      'Questions? Contact {{support_email}}.',
    ].join('\n'),
  },
  'subscription.cancelled': {
    subject: 'Your subscription cancellation is confirmed',
    body: [
      'Hi {{user_name}},',
      '',
      'Your {{plan_name}} plan for {{workspace_name}} has been cancelled.',
      '',
      'Review your billing status: {{action_url}}',
      '',
      'Changed your mind? Contact {{support_email}}.',
    ].join('\n'),
  },
  'payment.succeeded': {
    subject: 'Payment received: {{amount}}',
    body: [
      'Hi {{user_name}},',
      '',
      'We received your payment of {{amount}} for {{workspace_name}}.',
      '',
      'Reference: {{reference}}',
      '',
      'A receipt is available in your billing history: {{action_url}}',
    ].join('\n'),
  },
  'payment.failed': {
    subject: 'Payment could not be completed',
    body: [
      'Hi {{user_name}},',
      '',
      'We could not process the payment of {{amount}} for {{workspace_name}}.',
      '',
      'Reason: {{reason}}',
      'Reference: {{reference}}',
      '',
      'Update your billing details or contact {{support_email}}. Access may be limited if the balance stays unpaid.',
    ].join('\n'),
  },
  'payment.receipt': {
    subject: 'Your Metrispot payment receipt',
    body: [
      'Hi {{user_name}},',
      '',
      'This is a receipt for {{amount}} paid toward {{plan_name}} for {{workspace_name}} on {{paid_at}}.',
      '',
      'Reference: {{reference}}',
      '',
      'Download the invoice from your billing history: {{action_url}}',
    ].join('\n'),
  },
  'payment.refunded': {
    subject: 'Refund processed for {{refund_amount}}',
    body: [
      'Hi {{user_name}},',
      '',
      'A refund of {{refund_amount}} has been recorded for {{workspace_name}} (payment reference {{reference}}).',
      '',
      'Refunds usually return to the original payment method. Review billing: {{action_url}}',
      '',
      'Questions? Contact {{support_email}}.',
    ].join('\n'),
  },
  'team.invitation': {
    subject: 'You are invited to {{workspace_name}}',
    body: [
      'Hi {{user_name}},',
      '',
      '{{inviter_name}} invited you to join {{workspace_name}} on Metrispot as {{role_name}}.',
      '',
      'Accept the invitation: {{action_url}}',
      '',
      'This invitation expires on {{expiry_date}}. If you were not expecting it, contact {{support_email}}.',
    ].join('\n'),
  },
  'team.invitation_accepted': {
    subject: 'A teammate joined {{workspace_name}}',
    body: [
      'Hi {{user_name}},',
      '',
      '{{member_name}} accepted your invitation and joined {{workspace_name}} as {{role_name}}.',
      '',
      'Review the team: {{action_url}}',
    ].join('\n'),
  },
  'team.role_changed': {
    subject: 'Your workspace role has changed',
    body: [
      'Hi {{user_name}},',
      '',
      'Your role in {{workspace_name}} is now {{role_name}}.',
      '',
      'Review your access: {{action_url}}',
      '',
      'Contact a workspace administrator if you have questions.',
    ].join('\n'),
  },
  'team.member_removed': {
    subject: 'Your workspace access has changed',
    body: [
      'Hi {{user_name}},',
      '',
      'Your membership in {{workspace_name}} has been removed. You no longer have access to that workspace.',
      '',
      'Contact the workspace owner with any questions, or contact {{support_email}}.',
    ].join('\n'),
  },
  'integration.connected': {
    subject: '{{provider_name}} account connected',
    body: [
      'Hi {{user_name}},',
      '',
      '{{account_name}} is now connected to {{workspace_name}}. Analytics synchronization can begin.',
      '',
      'Review connections: {{action_url}}',
    ].join('\n'),
  },
  'integration.token_expired': {
    subject: 'Reconnect {{provider_name}} to keep your data flowing',
    body: [
      'Hi {{user_name}},',
      '',
      'The authorization for {{account_name}} in {{workspace_name}} can no longer be refreshed. Data synchronization has stopped until you reconnect it.',
      '',
      'Reconnect the account: {{action_url}}',
      '',
      'Need help? Contact {{support_email}}.',
    ].join('\n'),
  },
  'integration.connection_revoked': {
    subject: 'A connection was revoked in {{workspace_name}}',
    body: [
      'Hi {{user_name}},',
      '',
      '{{account_name}} ({{provider_name}}) was disconnected from {{workspace_name}}. Historical analytics remain available; new data will not be collected.',
      '',
      'Review connections: {{action_url}}',
    ].join('\n'),
  },
  'integration.sync_failed': {
    subject: 'Synchronization needs attention in {{workspace_name}}',
    body: [
      'Hi {{user_name}},',
      '',
      'We could not synchronize {{account_name}} ({{provider_name}}) for {{workspace_name}}.',
      '',
      'Reason: {{reason}}',
      '',
      'Review the connection: {{action_url}}',
      '',
      'If this keeps happening, contact {{support_email}}.',
    ].join('\n'),
  },
  'report.generated': {
    subject: 'Your report is ready',
    body: [
      'Hi {{user_name}},',
      '',
      'The report "{{report_name}}" for {{workspace_name}} has been generated and is ready to download.',
      '',
      'Open reports: {{action_url}}',
      '',
      'Reports are kept for a limited time, so download it when you can.',
    ].join('\n'),
  },
  'report.failed': {
    subject: 'Your report could not be generated',
    body: [
      'Hi {{user_name}},',
      '',
      'The report "{{report_name}}" for {{workspace_name}} could not be generated.',
      '',
      'Reason: {{reason}}',
      '',
      'Try a shorter date range or fewer metrics: {{action_url}}',
      '',
      'Need help? Contact {{support_email}}.',
    ].join('\n'),
  },
  'support.reply': {
    subject: 'Support replied to "{{ticket_subject}}"',
    body: [
      'Hi {{user_name}},',
      '',
      'The Metrispot support team replied to your ticket "{{ticket_subject}}" for {{workspace_name}}.',
      '',
      'Read and reply: {{action_url}}',
      '',
      'You can also contact {{support_email}} directly.',
    ].join('\n'),
  },
  'support.ticket_status_changed': {
    subject: 'Ticket status updated: {{ticket_status}}',
    body: [
      'Hi {{user_name}},',
      '',
      'Your support ticket "{{ticket_subject}}" for {{workspace_name}} is now {{ticket_status}}.',
      '',
      'View the ticket: {{action_url}}',
      '',
      'Questions? Contact {{support_email}}.',
    ].join('\n'),
  },
};

const PLACEHOLDER = /\{\{\s*([a-z0-9_]+)\s*\}\}/gi;

/** Replaces known placeholders; unknown ones are left intact to surface template typos. */
export function renderNotificationTemplate(
  template: string,
  variables: Record<string, string | number | null | undefined>,
): string {
  return template.replace(PLACEHOLDER, (match, key: string) => {
    const value = variables[key];
    return value === undefined || value === null ? match : String(value);
  });
}

export function renderSubject(subject: string, variables: Record<string, string | number | null | undefined>): string {
  // Headers are single-line; collapse any newline an admin may have pasted in.
  return renderNotificationTemplate(subject, variables).replace(/[\r\n]+/g, ' ').slice(0, 300);
}

export function usedTemplateVariables(template: string): string[] {
  const found = new Set<string>();
  for (const match of template.matchAll(PLACEHOLDER)) found.add(match[1]);
  return [...found];
}
