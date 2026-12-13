import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { IntegrationCredentialBag, SocialProduct } from './integrations.types';

export type RevocationOutcome = 'revoked' | 'unsupported' | 'failed';

const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Best-effort provider-side revocation on disconnect.
 *
 * Deleting our encrypted credential bag always happens, whether or not the
 * provider exposes a revocation endpoint. This service only answers the second
 * half of the requirement — "revoke provider authorization where supported" —
 * and never throws: a provider outage or an unapproved app must not trap the
 * person's data in our database.
 *
 * Supported: Meta (Facebook/Instagram `DELETE /me/permissions`), Google
 * (`/revoke`), TikTok (OAuth revoke), X (OAuth 2.0 revoke) and Slack
 * (`auth.revoke`). Providers without a documented revoke endpoint return
 * `unsupported`.
 */
@Injectable()
export class IntegrationsRevocationService {
  private readonly logger = new Logger(IntegrationsRevocationService.name);
  private readonly tiktokClientKey: string;
  private readonly tiktokClientSecret: string;
  private readonly xClientId: string;
  private readonly xClientSecret: string;

  constructor(config: ConfigService) {
    this.tiktokClientKey = config.get<string>('TIKTOK_CLIENT_KEY')?.trim() ?? '';
    this.tiktokClientSecret = config.get<string>('TIKTOK_CLIENT_SECRET')?.trim() ?? '';
    this.xClientId = config.get<string>('X_CLIENT_ID')?.trim() ?? '';
    this.xClientSecret = config.get<string>('X_CLIENT_SECRET')?.trim() ?? '';
  }

  supports(product: SocialProduct): boolean {
    return ['facebook', 'instagram', 'youtube', 'tiktok', 'x', 'slack'].includes(product);
  }

  async revoke(product: SocialProduct, bag: IntegrationCredentialBag): Promise<RevocationOutcome> {
    const token = bag.accessToken || bag.userToken || bag.refreshToken;
    if (!this.supports(product)) return 'unsupported';
    if (!token) return 'failed';
    try {
      switch (product) {
        case 'facebook':
          await this.revokeMeta(token, 'https://graph.facebook.com/v27.0/me/permissions');
          return 'revoked';
        case 'instagram':
          await this.revokeMeta(token, 'https://graph.instagram.com/v23.0/me/permissions');
          return 'revoked';
        case 'youtube':
          await this.revokeGoogle(bag.refreshToken || token);
          return 'revoked';
        case 'tiktok':
          await this.revokeTikTok(bag.accessToken || token);
          return 'revoked';
        case 'x':
          await this.revokeX(bag.accessToken || token);
          return 'revoked';
        case 'slack':
          await this.revokeSlack(bag.userToken || bag.accessToken || token);
          return 'revoked';
        default:
          return 'unsupported';
      }
    } catch (error) {
      // Never log token material — only the provider-safe error name/message.
      const message = error instanceof Error ? error.name : 'UnknownError';
      this.logger.warn(`Provider revocation failed for ${product}: ${message}`);
      return 'failed';
    }
  }

  private async revokeMeta(token: string, endpoint: string): Promise<void> {
    const url = new URL(endpoint);
    url.searchParams.set('access_token', token);
    await this.assertOk(await fetch(url, { method: 'DELETE', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }));
  }

  private async revokeGoogle(token: string): Promise<void> {
    const body = new URLSearchParams({ token });
    await this.assertOk(
      await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    );
  }

  private async revokeTikTok(token: string): Promise<void> {
    if (!this.tiktokClientKey || !this.tiktokClientSecret) return;
    const body = new URLSearchParams({
      client_key: this.tiktokClientKey,
      client_secret: this.tiktokClientSecret,
      token,
    });
    await this.assertOk(
      await fetch('https://open.tiktokapis.com/v2/oauth/revoke/', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    );
  }

  private async revokeX(token: string): Promise<void> {
    const body = new URLSearchParams({ token });
    if (!this.xClientSecret) body.set('client_id', this.xClientId);
    await this.assertOk(
      await fetch('https://api.x.com/2/oauth2/revoke', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          ...(this.xClientSecret
            ? {
                authorization: `Basic ${Buffer.from(`${this.xClientId}:${this.xClientSecret}`).toString('base64')}`,
              }
            : {}),
        },
        body: body.toString(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    );
  }

  private async revokeSlack(token: string): Promise<void> {
    const body = new URLSearchParams({ token });
    await this.assertOk(
      await fetch('https://slack.com/api/auth.revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    );
  }

  private async assertOk(response: Response): Promise<void> {
    const body = (await response.text().catch(() => '')) || '';
    // Slack answers HTTP 200 with `{ ok: false }`, so the body matters too.
    if (response.status === 200 && !body.includes('"ok":false') && !body.includes('"ok": false')) return;
    if (response.ok && body.includes('"ok":false')) throw new Error('Provider rejection');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  }
}
