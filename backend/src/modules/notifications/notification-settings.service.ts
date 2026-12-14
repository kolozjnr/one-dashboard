import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NotificationDeliveryStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { EmailProviderRegistry } from './email/email-provider.registry';
import {
  NOTIFICATION_CATEGORY_LABELS,
  NOTIFICATION_EVENTS,
  NOTIFICATION_EVENT_KEYS,
  isNotificationEventKey,
  type NotificationEventKey,
} from './notification-catalog';
import { NotificationDeliveryService } from './notification-delivery.service';
import {
  DEFAULT_NOTIFICATION_TEMPLATES,
  renderNotificationTemplate,
  renderSubject,
  usedTemplateVariables,
} from './notification-templates';

const SAMPLE_VARIABLES: Record<string, string> = {
  user_name: 'Olivia Rhye',
  workspace_name: 'Northstar Studio',
  support_email: 'support@metrispot.com',
  app_url: 'https://metrispot.com',
  action_url: 'https://metrispot.com/dashboard',
  plan_name: 'Professional',
  previous_plan_name: 'Starter',
  email: 'olivia@example.com',
  amount: '$49.00',
  currency: 'USD',
  reference: 'mp_7f6a7c2b91d34b6f',
  refund_amount: '$49.00',
  expiry_date: 'December 16, 2026',
  expiry_hours: '24',
  expiry_minutes: '60',
  login_time: 'Dec 14, 2026, 09:41 UTC',
  device: 'Chrome on macOS',
  inviter_name: 'Alex Morgan',
  member_name: 'Jordan Lee',
  role_name: 'Analyst',
  provider_name: 'Instagram',
  account_name: '@northstar.studio',
  report_name: 'Overall report — Dec 1 to Dec 14',
  reason: 'A temporary provider error occurred. Try again in a few minutes.',
  ticket_subject: 'Charts are missing data',
  ticket_status: 'In progress',
  paid_at: 'December 14, 2026',
};

export interface TemplateUpdate {
  subject?: string;
  body?: string;
  enabled?: boolean;
}

export interface TypeUpdate {
  eventKey: string;
  emailEnabled: boolean;
  inAppEnabled: boolean;
}

/**
 * Admin-facing configuration of the notification system: template overrides, the
 * per-event channel switches, the active email provider and the delivery log. The
 * admin Email Notifications page is a thin client over this service.
 */
@Injectable()
export class NotificationSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly providers: EmailProviderRegistry,
    private readonly delivery: NotificationDeliveryService,
    private readonly audit: AuditService,
  ) {}

  async listTemplates() {
    const [overrides, types] = await Promise.all([
      this.prisma.notificationTemplate.findMany(),
      this.prisma.notificationTypeSetting.findMany(),
    ]);
    const overrideMap = new Map(overrides.map((row) => [row.eventKey, row]));
    const typeMap = new Map(types.map((row) => [row.eventKey, row]));
    const items = NOTIFICATION_EVENT_KEYS.map((eventKey) => {
      const definition = NOTIFICATION_EVENTS[eventKey];
      const fallback = DEFAULT_NOTIFICATION_TEMPLATES[eventKey];
      const override = overrideMap.get(eventKey);
      const type = typeMap.get(eventKey);
      return {
        eventKey,
        category: definition.category,
        categoryLabel: NOTIFICATION_CATEGORY_LABELS[definition.category],
        label: definition.label,
        description: definition.description,
        subject: override?.subject ?? fallback.subject,
        body: override?.body ?? fallback.body,
        defaultSubject: fallback.subject,
        defaultBody: fallback.body,
        enabled: override?.enabled ?? true,
        customized: Boolean(override),
        emailEnabled: definition.locked ? true : type?.emailEnabled ?? true,
        inAppEnabled: definition.locked ? true : type?.inAppEnabled ?? true,
        securityCritical: definition.securityCritical,
        locked: definition.locked,
        variables: definition.variables,
        usedVariables: usedTemplateVariables(`${override?.subject ?? fallback.subject}\n${override?.body ?? fallback.body}`),
        updatedAt: override?.updatedAt ?? null,
        updatedById: override?.updatedById ?? null,
      };
    });
    const [providers, outbox] = await Promise.all([this.providerSummary(), this.outboxSummary()]);
    return {
      items,
      categories: Object.entries(NOTIFICATION_CATEGORY_LABELS).map(([key, label]) => ({ key, label })),
      providers,
      outbox,
    };
  }

  async updateTemplate(actorId: string, eventKey: string, input: TemplateUpdate) {
    const key = this.assertEvent(eventKey);
    const definition = NOTIFICATION_EVENTS[key];
    if (definition.locked && input.enabled === false) {
      throw new BadRequestException('This template cannot be disabled because it is required for account recovery');
    }
    const [existing, fallback] = [await this.prisma.notificationTemplate.findUnique({ where: { eventKey: key } }), DEFAULT_NOTIFICATION_TEMPLATES[key]];
    const subject = (input.subject ?? existing?.subject ?? fallback.subject).trim();
    const body = (input.body ?? existing?.body ?? fallback.body).trim();
    if (!subject || subject.length > 300) throw new BadRequestException('Subject must be between 1 and 300 characters');
    if (!body || body.length > 20_000) throw new BadRequestException('Body must be between 1 and 20,000 characters');
    const unknownVariables = usedTemplateVariables(`${subject}\n${body}`).filter((variable) => !definition.variables.includes(variable));
    if (unknownVariables.length) throw new BadRequestException(`Unknown template variable(s): ${unknownVariables.join(', ')}`);
    const row = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.notificationTemplate.upsert({
        where: { eventKey: key },
        update: {
          subject,
          body,
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
          updatedById: actorId,
        },
        create: {
          eventKey: key,
          subject,
          body,
          enabled: input.enabled ?? true,
          updatedById: actorId,
        },
      });
      await this.audit.record(
        {
          actorId,
          action: 'notifications.template_updated',
          targetType: 'notification_template',
          targetId: key,
          metadata: { fields: Object.keys(input), enabled: saved.enabled },
        },
        tx,
      );
      return saved;
    });
    return { eventKey: row.eventKey, subject: row.subject, body: row.body, enabled: row.enabled, updatedAt: row.updatedAt };
  }

  async resetTemplate(actorId: string, eventKey: string) {
    const key = this.assertEvent(eventKey);
    await this.prisma.$transaction(async (tx) => {
      await tx.notificationTemplate.deleteMany({ where: { eventKey: key } });
      await this.audit.record(
        { actorId, action: 'notifications.template_reset', targetType: 'notification_template', targetId: key },
        tx,
      );
    });
    return { eventKey: key, ...DEFAULT_NOTIFICATION_TEMPLATES[key], enabled: true, customized: false };
  }

  async listTypes() {
    const types = await this.prisma.notificationTypeSetting.findMany();
    const typeMap = new Map(types.map((row) => [row.eventKey, row]));
    return {
      items: NOTIFICATION_EVENT_KEYS.map((eventKey) => {
        const definition = NOTIFICATION_EVENTS[eventKey];
        const row = typeMap.get(eventKey);
        return {
          eventKey,
          category: definition.category,
          categoryLabel: NOTIFICATION_CATEGORY_LABELS[definition.category],
          label: definition.label,
          description: definition.description,
          emailEnabled: definition.locked ? true : row?.emailEnabled ?? true,
          inAppEnabled: definition.locked ? true : row?.inAppEnabled ?? true,
          securityCritical: definition.securityCritical,
          locked: definition.locked,
          updatedAt: row?.updatedAt ?? null,
        };
      }),
    };
  }

  async updateTypes(actorId: string, items: TypeUpdate[]) {
    const unique = new Map<string, TypeUpdate>();
    for (const item of items) {
      const key = this.assertEvent(item.eventKey);
      const definition = NOTIFICATION_EVENTS[key];
      if (definition.locked && (!item.emailEnabled || !item.inAppEnabled)) {
        throw new BadRequestException(`${definition.label} delivery cannot be disabled because it is required for account recovery`);
      }
      unique.set(key, { ...item, eventKey: key });
    }
    if (unique.size) {
      await this.prisma.$transaction(async (tx) => {
        for (const item of unique.values()) {
          await tx.notificationTypeSetting.upsert({
            where: { eventKey: item.eventKey },
            update: { emailEnabled: item.emailEnabled, inAppEnabled: item.inAppEnabled, updatedById: actorId },
            create: {
              eventKey: item.eventKey,
              emailEnabled: item.emailEnabled,
              inAppEnabled: item.inAppEnabled,
              updatedById: actorId,
            },
          });
        }
        await this.audit.record(
          {
            actorId,
            action: 'notifications.types_updated',
            targetType: 'notification_type_setting',
            targetId: [...unique.keys()].join(',').slice(0, 180),
            metadata: { events: [...unique.keys()] },
          },
          tx,
        );
      });
    }
    return this.listTypes();
  }

  async providerSummary() {
    return {
      active: await this.providers.activeKey(),
      providers: this.providers.statuses(),
    };
  }

  async selectProvider(actorId: string, key: string) {
    const status = this.providers.status(key);
    if (!status) throw new NotFoundException('Unknown email provider');
    if (!status.implemented) {
      await this.providers.saveActiveKey(key, actorId);
      return { ...await this.providerSummary(), warning: status.configured
        ? `${status.name} is selected, but its adapter is pending implementation.`
        : `${status.name} is selected but cannot send until configured: ${status.missing.join(', ')}.` };
    }
    if (!status.configured) {
      throw new ConflictException({ code: 'EMAIL_PROVIDER_NOT_CONFIGURED', message: `${status.name} is missing: ${status.missing.join(', ')}`, details: [] });
    }
    await this.providers.saveActiveKey(key, actorId);
    return this.providerSummary();
  }

  async deliveryLogs(query: { eventKey?: string; status?: NotificationDeliveryStatus; page: number; limit: number }) {
    return this.delivery.listLogs(query);
  }

  async outboxSummary() {
    const [pending, processing, sent, failed, recentFailures] = await Promise.all([
      this.prisma.notificationOutbox.count({ where: { status: 'PENDING' } }),
      this.prisma.notificationOutbox.count({ where: { status: 'PROCESSING' } }),
      this.prisma.notificationOutbox.count({ where: { status: 'SENT' } }),
      this.prisma.notificationOutbox.count({ where: { status: 'FAILED' } }),
      this.prisma.notificationOutbox.findMany({ where: { status: 'FAILED' }, orderBy: { updatedAt: 'desc' }, take: 20, select: { id: true, eventKey: true, recipient: true, lastError: true, attempts: true, updatedAt: true } }),
    ]);
    return { pending, processing, sent, failed, recentFailures };
  }

  async retryOutbox(actorId: string, outboxId: string) {
    const row = await this.prisma.notificationOutbox.updateMany({
      where: { id: outboxId, status: 'FAILED' },
      data: { status: 'PENDING', attempts: 0, availableAt: new Date(), lastError: null, processingStartedAt: null },
    });
    if (!row.count) throw new NotFoundException('Failed delivery was not found');
    await this.audit.record({ actorId, action: 'notifications.delivery_retried', targetType: 'notification_outbox', targetId: outboxId });
    await this.delivery.kick();
    return { queued: true };
  }

  /** Queues a rendered test email through the real outbox and active provider. */
  async sendTest(actor: { userId: string; email: string }, eventKey: string, to?: string) {
    const key = this.assertEvent(eventKey);
    const override = await this.prisma.notificationTemplate.findUnique({ where: { eventKey: key } });
    const fallback = DEFAULT_NOTIFICATION_TEMPLATES[key];
    const subjectTemplate = override?.subject ?? fallback.subject;
    const bodyTemplate = override?.body ?? fallback.body;
    const appBase = this.config.getOrThrow<string>('APP_BASE_URL');
    const variables: Record<string, string> = {
      ...SAMPLE_VARIABLES,
      support_email: this.config.get<string>('SUPPORT_EMAIL') ?? SAMPLE_VARIABLES.support_email,
      app_url: appBase,
      action_url: new URL('/dashboard', appBase).toString(),
      user_name: 'Olivia Rhye',
    };
    const recipient = (to ?? actor.email).trim().toLowerCase();
    if (override && !override.enabled) throw new BadRequestException('This notification template is disabled');
    const outboxId = await this.delivery.enqueue({
      eventKey: key,
      userId: actor.userId,
      recipient,
      subject: renderSubject(`[Test] ${subjectTemplate}`, variables),
      body: renderNotificationTemplate(bodyTemplate, variables),
      payload: { test: true, requestedBy: actor.userId },
    });
    await this.audit.record({
      actorId: actor.userId,
      action: 'notifications.test_email_queued',
      targetType: 'notification_template',
      targetId: key,
      metadata: { recipient, outboxId },
    });
    await this.delivery.kick();
    return { queued: Boolean(outboxId), eventKey: key, recipient };
  }

  private assertEvent(value: string): NotificationEventKey {
    if (!isNotificationEventKey(value)) throw new NotFoundException('Unknown notification event');
    return value;
  }
}
