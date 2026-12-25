import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  NotificationChannel,
  Prisma,
  UserStatus,
  type Notification,
  type NotificationPreference,
  type NotificationTemplate,
  type NotificationTypeSetting,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_EVENTS,
  eventsByCategory,
  isNotificationEventKey,
  type NotificationChannelKey,
  type NotificationEventKey,
} from './notification-catalog';
import { NotificationDeliveryService } from './notification-delivery.service';
import {
  DEFAULT_NOTIFICATION_TEMPLATES,
  renderNotificationTemplate,
  renderSubject,
} from './notification-templates';
import { localPart, truncate } from './notification.utils';

export interface NotificationRecipientInput {
  userId?: string;
  email?: string;
  name?: string;
}

export interface EmitNotificationInput {
  event: NotificationEventKey;
  workspaceId?: string | null;
  recipients?: NotificationRecipientInput[];
  variables?: Record<string, string | number | null | undefined>;
  /** Pass the surrounding transaction to make the outbox write atomic with the event. */
  tx?: Prisma.TransactionClient;
  /** Stable idempotency key (without channel/recipient suffix). */
  dedupeKey?: string;
  actionUrl?: string;
  payload?: Prisma.InputJsonValue;
}

export interface EmitNotificationResult {
  inApp: number;
  emailsQueued: number;
  skipped: number;
}

interface ResolvedRecipient {
  userId: string | null;
  email: string | null;
  name: string;
}

interface ResolvedEvent {
  template: { subject: string; body: string; enabled: boolean };
  type: { emailEnabled: boolean; inAppEnabled: boolean };
}

/**
 * Central producer API. Services call `emit` (or `emitSafe` when a notification must
 * never fail the business action) instead of rendering or sending anything
 * themselves. Channel decisions are made here from the event catalog, the admin type
 * switches, the user's preferences and the security-critical flag.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly delivery: NotificationDeliveryService,
  ) {}

  async emit(input: EmitNotificationInput): Promise<EmitNotificationResult> {
    const definition = NOTIFICATION_EVENTS[input.event];
    if (!definition) throw new BadRequestException('Unknown notification event');
    const db = input.tx ?? this.prisma;
    const result = await this.performEmit(input, db);
    if (!input.tx && result.emailsQueued > 0) await this.delivery.kick();
    return result;
  }

  private async performEmit(input: EmitNotificationInput, db: Prisma.TransactionClient | PrismaService): Promise<EmitNotificationResult> {
    const definition = NOTIFICATION_EVENTS[input.event];
    const [recipients, workspace, template, type] = await Promise.all([
      this.resolveRecipients(input, db),
      input.workspaceId
        ? db.workspace.findUnique({ where: { id: input.workspaceId }, select: { id: true, name: true } })
        : Promise.resolve(null),
      db.notificationTemplate.findUnique({ where: { eventKey: input.event } }),
      db.notificationTypeSetting.findUnique({ where: { eventKey: input.event } }),
    ]);
    const hasAuthToken = input.payload !== undefined && !Array.isArray(input.payload) && typeof input.payload === 'object' && 'authTokenId' in input.payload;

    if (!recipients.length) return { inApp: 0, emailsQueued: 0, skipped: 0 };

    const resolved = this.resolveEvent(input.event, template, type, definition.locked);
    if (!resolved.template.enabled) return { inApp: 0, emailsQueued: 0, skipped: recipients.length };

    const preferences = await this.preferencesFor(
      recipients.flatMap((recipient) => (recipient.userId ? [recipient.userId] : [])),
      input.event,
      db,
    );

    const baseVariables = this.baseVariables(input, workspace?.name ?? null);
    let inApp = 0;
    let emailsQueued = 0;
    let skipped = 0;

    for (const recipient of recipients) {
      const variables = {
        ...baseVariables,
        user_name: recipient.name,
      };
      const wantsInApp =
        definition.defaultChannels.includes('IN_APP') &&
        resolved.type.inAppEnabled &&
        recipient.userId !== null &&
        this.channelAllowed(preferences, recipient.userId, NotificationChannel.IN_APP, definition.securityCritical);
      const wantsEmail =
        definition.defaultChannels.includes('EMAIL') &&
        (definition.securityCritical || !['auth.email_verification', 'auth.password_reset'].includes(input.event) || hasAuthToken) &&
        resolved.type.emailEnabled &&
        Boolean(recipient.email) &&
        this.channelAllowed(
          preferences,
          recipient.userId,
          NotificationChannel.EMAIL,
          definition.securityCritical,
        );

      if (!wantsInApp && !wantsEmail) {
        skipped += 1;
        continue;
      }

      const subject = renderSubject(resolved.template.subject, variables);
      const body = renderNotificationTemplate(resolved.template.body, variables);
      if (/\{\{\s*[a-z0-9_]+\s*\}\}/i.test(subject) || /\{\{\s*[a-z0-9_]+\s*\}\}/i.test(body)) {
        throw new BadRequestException(`Notification template for ${input.event} contains an unavailable variable`);
      }
      const recipientKey = recipient.userId ?? recipient.email ?? 'recipient';

      if (wantsInApp && recipient.userId) {
        const created = await this.createInApp(input, recipient.userId, subject, body, recipientKey, db);
        if (created) {
          inApp += 1;
          await this.delivery.recordInApp(
            { eventKey: input.event, recipientUserId: recipient.userId },
            input.tx,
          );
        }
      }

      if (wantsEmail && recipient.email) {
        const emailDedupe = input.dedupeKey
          ? this.dedupeKey(input.dedupeKey, recipientKey, 'email')
          : null;
        const outboxId = await this.delivery.enqueue(
          {
            eventKey: input.event,
            userId: recipient.userId,
            workspaceId: input.workspaceId ?? null,
            dedupeKey: emailDedupe,
            recipient: recipient.email,
            subject,
            body,
            payload: this.emailPayload(input.event, input.payload, variables),
          },
          input.tx,
        );
        if (outboxId) emailsQueued += 1;
        else skipped += 1;
      }
    }

    return { inApp, emailsQueued, skipped };
  }

  /** Non-critical producer wrapper: a notification problem never fails the action. */
  async emitSafe(input: EmitNotificationInput): Promise<void> {
    try {
      await this.emit(input);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      this.logger.warn(`Notification ${input.event} could not be recorded: ${message}`);
    }
  }

  /** Wake the outbox relay after the caller's transaction has committed. */
  async kickDelivery(): Promise<void> {
    await this.delivery.kick();
  }

  // ---- In-app inbox ---------------------------------------------------------------

  async list(userId: string, query: { workspaceId?: string; unreadOnly?: boolean; limit?: number }) {
    const where: Prisma.NotificationWhereInput = {
      userId,
      ...(query.workspaceId ? { workspaceId: query.workspaceId } : {}),
      ...(query.unreadOnly ? { readAt: null } : {}),
    };
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
    const [items, unread] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        include: { workspace: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
      this.prisma.notification.count({ where: { userId, readAt: null } }),
    ]);
    return {
      items: items.map((item) => this.serialize(item)),
      unread,
    };
  }

  async unreadCount(userId: string): Promise<{ unread: number }> {
    return { unread: await this.prisma.notification.count({ where: { userId, readAt: null } }) };
  }

  async markRead(userId: string, notificationId: string): Promise<{ updated: number }> {
    const result = await this.prisma.notification.updateMany({
      where: { id: notificationId, userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: result.count };
  }

  async markAllRead(userId: string, workspaceId?: string): Promise<{ updated: number }> {
    const result = await this.prisma.notification.updateMany({
      where: { userId, readAt: null, ...(workspaceId ? { workspaceId } : {}) },
      data: { readAt: new Date() },
    });
    return { updated: result.count };
  }

  // ---- Preferences ----------------------------------------------------------------

  async preferenceMatrix(userId: string) {
    const [preferences, typeSettings] = await Promise.all([
      this.prisma.notificationPreference.findMany({ where: { userId } }),
      this.prisma.notificationTypeSetting.findMany(),
    ]);
    const prefMap = new Map(preferences.map((row) => [`${row.eventKey}:${row.channel}`, row.enabled]));
    const typeMap = new Map(typeSettings.map((row) => [row.eventKey, row]));
    return {
      categories: eventsByCategory().map(({ category, label, events }) => ({
        category,
        label,
        events: events.map((event) => {
          const type = typeMap.get(event.key);
          return {
            eventKey: event.key,
            label: event.label,
            description: event.description,
            category: event.category,
            securityCritical: event.securityCritical,
            channels: {
              IN_APP: this.preferenceChannel(
                event.key,
                'IN_APP',
                event.defaultChannels.includes('IN_APP'),
                type?.inAppEnabled ?? true,
                event.securityCritical,
                prefMap,
              ),
              EMAIL: this.preferenceChannel(
                event.key,
                'EMAIL',
                event.defaultChannels.includes('EMAIL'),
                type?.emailEnabled ?? true,
                event.securityCritical,
                prefMap,
              ),
            },
          };
        }),
      })),
    };
  }

  async updatePreferences(
    userId: string,
    items: Array<{ eventKey: string; channel: NotificationChannelKey; enabled: boolean }>,
  ) {
    const valid = items.filter((item) => isNotificationEventKey(item.eventKey) && NOTIFICATION_CHANNELS.includes(item.channel));
    for (const item of valid) {
      const definition = isNotificationEventKey(item.eventKey) ? NOTIFICATION_EVENTS[item.eventKey] : null;
      if (definition?.securityCritical && !item.enabled) {
        throw new BadRequestException(`${definition.label} notifications cannot be disabled`);
      }
    }
    if (valid.length) {
      await this.prisma.$transaction(
        valid.map((item) =>
          this.prisma.notificationPreference.upsert({
            where: {
              userId_eventKey_channel: {
                userId,
                eventKey: item.eventKey,
                channel: item.channel as NotificationChannel,
              },
            },
            update: { enabled: item.enabled },
            create: {
              userId,
              eventKey: item.eventKey,
              channel: item.channel as NotificationChannel,
              enabled: item.enabled,
            },
          }),
        ),
      );
    }
    return this.preferenceMatrix(userId);
  }

  // ---- Internals ------------------------------------------------------------------

  private async resolveRecipients(
    input: EmitNotificationInput,
    db: Prisma.TransactionClient | PrismaService,
  ): Promise<ResolvedRecipient[]> {
    let requested = input.recipients?.filter((recipient) => recipient.userId || recipient.email) ?? [];
    if (!requested.length && input.workspaceId) {
      const workspace = await db.workspace.findUnique({ where: { id: input.workspaceId }, select: { ownerId: true } });
      if (workspace) requested = [{ userId: workspace.ownerId }];
    }
    if (!requested.length) return [];

    const userIds = [...new Set(requested.flatMap((recipient) => (recipient.userId ? [recipient.userId] : [])))];
    const users = userIds.length
      ? await db.user.findMany({
          where: { id: { in: userIds }, status: UserStatus.ACTIVE, deletedAt: null },
          select: { id: true, email: true, profile: { select: { displayName: true } } },
        })
      : [];
    const byId = new Map(users.map((user) => [user.id, user]));

    const resolved: ResolvedRecipient[] = [];
    const seen = new Set<string>();
    for (const recipient of requested) {
      const user = recipient.userId ? byId.get(recipient.userId) : null;
      if (recipient.userId && !user) continue;
      const email = (recipient.email ?? user?.email ?? '').trim().toLowerCase() || null;
      if (!email && !user) continue;
      const key = user?.id ?? email!;
      if (seen.has(key)) continue;
      seen.add(key);
      resolved.push({
        userId: user?.id ?? null,
        email,
        name: recipient.name?.trim() || user?.profile?.displayName?.trim() || (email ? localPart(email) : 'there'),
      });
    }
    return resolved;
  }

  private resolveEvent(
    event: NotificationEventKey,
    template: NotificationTemplate | null,
    type: NotificationTypeSetting | null,
    locked: boolean,
  ): ResolvedEvent {
    const fallback = DEFAULT_NOTIFICATION_TEMPLATES[event];
    return {
      template: {
        subject: template?.subject ?? fallback.subject,
        body: template?.body ?? fallback.body,
        enabled: template?.enabled ?? true,
      },
      type: {
        // Locked events (verification and password reset) must always be able to
        // reach the recipient, whatever an old setting row says.
        emailEnabled: locked ? true : type?.emailEnabled ?? true,
        inAppEnabled: locked ? true : type?.inAppEnabled ?? true,
      },
    };
  }

  private async preferencesFor(
    userIds: string[],
    eventKey: NotificationEventKey,
    db: Prisma.TransactionClient | PrismaService,
  ): Promise<NotificationPreference[]> {
    if (!userIds.length) return [];
    return db.notificationPreference.findMany({ where: { userId: { in: userIds }, eventKey } });
  }

  private channelAllowed(
    preferences: NotificationPreference[],
    userId: string | null,
    channel: NotificationChannel,
    securityCritical: boolean,
  ): boolean {
    if (securityCritical || !userId) return true;
    const preference = preferences.find((row) => row.userId === userId && row.channel === channel);
    return preference?.enabled ?? true;
  }

  /**
   * Adds the rendered action URL and recipient details to verification emails so
   * the HTML layout can build the CTA button and copyable link without re-parsing
   * admin-customised templates. Existing payload fields (authTokenId) are kept.
   */
  private emailPayload(
    event: NotificationEventKey,
    payload: Prisma.InputJsonValue | undefined,
    variables: Record<string, string | number | null | undefined>,
  ): Prisma.InputJsonValue | undefined {
    if (event !== 'auth.email_verification') return payload;
    const base = payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, Prisma.InputJsonValue>)
      : {};
    return {
      ...base,
      action_url: typeof variables.action_url === 'string' ? variables.action_url : '',
      user_name: typeof variables.user_name === 'string' ? variables.user_name : '',
      expiry_hours: typeof variables.expiry_hours === 'number' ? variables.expiry_hours : 24,
      support_email: typeof variables.support_email === 'string' ? variables.support_email : '',
    };
  }

  private baseVariables(input: EmitNotificationInput, workspaceName: string | null) {
    const appBase = this.config.getOrThrow<string>('APP_BASE_URL');
    const actionUrl = this.resolveActionUrl(input.actionUrl);
    return {
      support_email: this.config.get<string>('SUPPORT_EMAIL') ?? 'support@metrispot.com',
      app_url: appBase,
      action_url: actionUrl,
      workspace_name: workspaceName ?? '',
      ...(input.variables ?? {}),
    };
  }

  private resolveActionUrl(actionUrl: string | undefined): string {
    if (!actionUrl) return this.config.getOrThrow<string>('APP_BASE_URL');
    try {
      const base = new URL(this.config.getOrThrow<string>('APP_BASE_URL'));
      const url = new URL(actionUrl, base);
      return url.origin === base.origin ? url.toString() : base.toString();
    } catch {
      return this.config.getOrThrow<string>('APP_BASE_URL');
    }
  }

  private async createInApp(
    input: EmitNotificationInput,
    userId: string,
    title: string,
    message: string,
    recipientKey: string,
    db: Prisma.TransactionClient | PrismaService,
  ): Promise<boolean> {
    try {
      await db.notification.create({
        data: {
          workspaceId: input.workspaceId ?? null,
          userId,
          type: input.event,
          title: truncate(title, 180),
          message,
          dedupeKey: input.dedupeKey ? this.dedupeKey(input.dedupeKey, recipientKey, 'in-app') : null,
        },
      });
      return true;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return false;
      throw error;
    }
  }

  private dedupeKey(base: string, recipientKey: string, channel: 'in-app' | 'email'): string {
    const suffix = `:${recipientKey}:${channel}`;
    const max = channel === 'in-app' ? 220 : 240;
    return `${base.slice(0, Math.max(max - suffix.length, 1))}${suffix}`;
  }

  private preferenceChannel(
    eventKey: string,
    channel: NotificationChannelKey,
    defaultOn: boolean,
    adminEnabled: boolean,
    securityCritical: boolean,
    prefMap: Map<string, boolean>,
  ) {
    return {
      default: defaultOn,
      available: adminEnabled && defaultOn,
      enabled: securityCritical ? defaultOn : prefMap.get(`${eventKey}:${channel}`) ?? defaultOn,
      locked: securityCritical,
    };
  }

  private serialize(item: Notification & { workspace?: { id: string; name: string } | null }) {
    return {
      id: item.id,
      type: item.type,
      title: item.title,
      message: item.message,
      read: item.readAt !== null,
      readAt: item.readAt,
      createdAt: item.createdAt,
      workspaceId: item.workspaceId,
      workspaceName: item.workspace?.name ?? null,
    };
  }
}
