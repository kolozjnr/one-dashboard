import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { persistAccountMetrics } from './analytics-persistence';
import { redactProviderSecrets } from './social-http.client';
import { IntegrationError, UpstreamHttpError, indicatesRevocation, type SocialProduct } from './integrations.types';
import { listSlackChannels, readSlackChannelHistory, type SlackChannel } from './slack.adapter';
import {
  METRIC_LABELS,
  type InsightsDetailGroup,
  type InsightsRange,
  type InsightsResult,
  type MetricValue,
  type UnsupportedMetric,
} from './meta-insights.service';

/**
 * Slack insights — workspace and channel metadata, never message content.
 *
 * Default scopes (`team:read`, `channels:read`) expose:
 *  - the workspace identity (stored with the account),
 *  - public channel metadata the connected person can already see.
 *
 * `channels:history` is opt-in. When granted, the service counts messages in a
 * bounded sample of public channels the person is a member of. It never reads,
 * logs, returns or persists message bodies, DMs or private channels; activity
 * is reduced to counts and channel names.
 */

const SLACK_SCOPES = {
  channels: 'channels:read',
  history: 'channels:history',
} as const;

const MAX_CHANNELS = 400;
const MAX_ACTIVITY_CHANNELS = 10;

const SLACK_AGGREGATIONS: Record<string, string> = {
  channels: 'latest',
  activeChannels: 'latest',
  messages: 'sum',
};

export interface SlackSyncAccount {
  id: string;
  workspaceId: string;
  providerId: string;
  providerAccountId: string;
  displayName: string;
  product: SocialProduct;
}

export interface SlackSyncOptions {
  /** Scopes actually granted at authorization (`channels:history` gate). */
  scopes?: string[];
}

@Injectable()
export class SlackInsightsService {
  constructor(private readonly prisma: PrismaService) {}

  async syncAccount(
    account: SlackSyncAccount,
    accessToken: string,
    range: InsightsRange,
    options: SlackSyncOptions = {},
  ): Promise<InsightsResult> {
    const scopes = new Set(options.scopes ?? []);
    const metrics = new Map<string, MetricValue>();
    const unsupported: UnsupportedMetric[] = [];
    const details: InsightsDetailGroup[] = [];

    const channels = scopes.has(SLACK_SCOPES.channels)
      ? await this.readChannels(accessToken, unsupported)
      : null;

    if (!scopes.has(SLACK_SCOPES.channels)) {
      unsupported.push({
        key: 'channels',
        reason: 'Public channel metadata requires the channels:read scope, which was not granted',
      });
    } else if (channels) {
      metrics.set('channels', { key: 'channels', value: channels.length });
      const names = channels
        .map((channel) => channel.name?.trim())
        .filter((name): name is string => Boolean(name))
        .slice(0, 25)
        .map((name) => `#${name}`);
      if (names.length) details.push({ label: 'Accessible public channels (first 25)', items: names });
    }

    if (scopes.has(SLACK_SCOPES.history)) {
      if (channels?.length) {
        const sample = channels
          .filter((channel) => channel.id && !channel.is_archived && channel.is_member !== false)
          .slice(0, MAX_ACTIVITY_CHANNELS);
        const activity = await this.countActivity(accessToken, sample, range, unsupported);
        if (activity) {
          metrics.set('messages', {
            key: 'messages',
            value: activity.messages,
            dimensions: {
              sampledChannels: activity.channels.length,
              note: 'public channels only; up to 200 messages per channel',
            },
          });
          metrics.set('activeChannels', {
            key: 'activeChannels',
            value: activity.active,
            dimensions: { sampledChannels: activity.channels.length },
          });
          if (activity.channels.length) {
            details.push({
              label: 'Most active public channels (sampled)',
              items: activity.channels.slice(0, 10).map((entry) => `#${entry.name} (${entry.messages})`),
            });
          }
        }
      } else {
        unsupported.push({
          key: 'messages',
          reason:
            channels === null
              ? 'Public channels could not be listed, so activity could not be sampled'
              : 'No public channels where the connected person is a member were available to sample',
        });
      }
    } else {
      unsupported.push(
        {
          key: 'messages',
          reason:
            'Message activity is opt-in: it requires the channels:history scope (public channels only) and was not granted',
        },
        {
          key: 'activeChannels',
          reason:
            'Channel activity is opt-in: it requires the channels:history scope (public channels only) and was not granted',
        },
      );
    }

    // Privacy boundaries that are permanent, not temporary failures.
    unsupported.push(
      {
        key: 'members',
        reason:
          'Enumerating workspace members requires users:read and exposes the member directory, so it is deliberately not requested',
      },
      {
        key: 'privateChannels',
        reason:
          'Private channels require groups:read; this integration only lists public channel metadata the person can already see',
      },
      {
        key: 'directMessages',
        reason: 'Direct messages and group DMs are never requested or read',
      },
      {
        key: 'messageContent',
        reason: 'Activity is reduced to counts; message bodies are never stored or returned',
      },
    );

    const values = [...metrics.values()];
    await persistAccountMetrics(this.prisma, account, range, values, {
      jobType: 'slack.insights',
      labelFor: (key) => METRIC_LABELS[key] ?? key,
      aggregationFor: (key) => SLACK_AGGREGATIONS[key] ?? 'latest',
      redact: redactProviderSecrets,
      loggerLabel: 'SlackInsightsService',
      unsupported,
    });
    return { metrics: values, unsupported, range, ...(details.length ? { details } : {}) };
  }

  private async readChannels(
    accessToken: string,
    unsupported: UnsupportedMetric[],
  ): Promise<SlackChannel[] | null> {
    const channels: SlackChannel[] = [];
    let cursor: string | undefined;
    try {
      // Two pages at most: bounded reads, never an unbounded crawl.
      for (let page = 0; page < 2; page += 1) {
        const body = await listSlackChannels(accessToken, cursor);
        channels.push(...(body.channels ?? []));
        cursor = body.response_metadata?.next_cursor;
        if (!cursor || channels.length >= MAX_CHANNELS) break;
      }
      return channels.slice(0, MAX_CHANNELS);
    } catch (error) {
      if (isUnauthorized(error)) throw reauthError();
      unsupported.push({ key: 'channels', reason: safeReason(error) });
      return null;
    }
  }

  private async countActivity(
    accessToken: string,
    channels: SlackChannel[],
    range: InsightsRange,
    unsupported: UnsupportedMetric[],
  ): Promise<{ messages: number; active: number; channels: Array<{ name: string; messages: number }> } | null> {
    if (!channels.length) {
      unsupported.push({
        key: 'messages',
        reason: 'No public channels where the connected person is a member were available to sample',
      });
      return null;
    }
    const oldest = Math.floor(range.since.getTime() / 1000);
    const latest = Math.floor(range.until.getTime() / 1000);
    let messages = 0;
    let active = 0;
    const perChannel: Array<{ name: string; messages: number }> = [];
    let failures = 0;

    for (const channel of channels) {
      if (!channel.id) continue;
      try {
        const page = await readSlackChannelHistory(accessToken, channel.id, { oldest, latest });
        // Only count message events; ignore joins/leaves/topic changes. The
        // message text is never read, logged or persisted.
        const count = (page.messages ?? []).filter((message) => message.type === 'message' && !isSystemSubtype(message.subtype)).length;
        messages += count;
        if (count > 0) active += 1;
        perChannel.push({ name: channel.name?.trim() || channel.id, messages: count });
      } catch (error) {
        if (isUnauthorized(error)) throw reauthError();
        failures += 1;
      }
    }

    if (failures === channels.length) {
      unsupported.push({
        key: 'messages',
        reason: 'Slack did not allow history access for any sampled public channel',
      });
      return null;
    }
    perChannel.sort((a, b) => b.messages - a.messages);
    return { messages, active, channels: perChannel };
  }
}

function isSystemSubtype(subtype: string | undefined): boolean {
  if (!subtype) return false;
  return [
    'channel_join',
    'channel_leave',
    'channel_topic',
    'channel_purpose',
    'channel_name',
    'channel_archive',
    'channel_unarchive',
    'group_join',
    'group_leave',
  ].includes(subtype);
}

function isUnauthorized(error: unknown): boolean {
  return error instanceof UpstreamHttpError && error.kind === 'AUTH' && error.httpStatus === 401;
}

function reauthError(): IntegrationError {
  return new IntegrationError(
    'REVOKED_PERMISSION',
    'Slack no longer grants access to this workspace. Please reconnect it.',
    409,
  );
}

function safeReason(error: unknown): string {
  if (error instanceof IntegrationError) return error.message;
  if (isUnauthorized(error)) return 'Permission not granted or token expired';
  if (error instanceof UpstreamHttpError) {
    if (error.kind === 'RATE_LIMIT') return 'Rate limited by Slack — try again later';
    if (error.kind === 'AUTH') return 'Slack rejected the stored grant for this workspace';
    if (error.providerCode === 'missing_scope') {
      return 'Slack did not grant the channels:read scope needed to list public channels';
    }
  }
  if (indicatesRevocation(error)) return 'Permission not granted or token expired';
  if (error instanceof Error) return redactProviderSecrets(error.message);
  return 'Unavailable';
}
