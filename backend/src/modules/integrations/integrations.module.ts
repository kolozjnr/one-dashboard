import { Module } from '@nestjs/common';
import { AnalyticsModule } from '../analytics/analytics.module';
import { AuditModule } from '../audit/audit.module';
import { BillingModule } from '../billing/billing.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { NotificationsModule } from '../notifications/notifications.module';
import {
  IntegrationsController,
  LinkedInCallbackController,
  MetaCallbackController,
  PinterestCallbackController,
  SlackCallbackController,
  SnapchatCallbackController,
  SpotifyCallbackController,
  ThreadsCallbackController,
  TikTokCallbackController,
  XCallbackController,
  YouTubeCallbackController,
} from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { IntegrationsVaultService } from './integrations-vault.service';
import { IntegrationsRevocationService } from './integrations-revocation.service';
import { MetaFacebookAdapter } from './meta-facebook.adapter';
import { MetaInsightsService } from './meta-insights.service';
import { MetaInstagramAdapter } from './meta-instagram.adapter';
import { SocialInsightsService } from './social-insights.service';
import { TikTokAdapter } from './tiktok.adapter';
import { TikTokBusinessAdapter } from './tiktok-business.adapter';
import { XAdapter } from './x.adapter';
import { XOAuth1Strategy } from './x-oauth1.strategy';
import { YouTubeAdapter } from './youtube.adapter';
import { LinkedInMemberAdapter, LinkedInPageAdapter } from './linkedin.adapter';
import { PinterestAdapter } from './pinterest.adapter';
import { ThreadsAdapter } from './threads.adapter';
import { SnapchatAdsAdapter, SnapchatPublicProfileAdapter } from './snapchat.adapter';
import { SpotifyAdapter } from './spotify.adapter';
import { SlackAdapter } from './slack.adapter';
import { YouTubeInsightsService } from './youtube-insights.service';
import { LinkedInInsightsService } from './linkedin-insights.service';
import { PinterestInsightsService } from './pinterest-insights.service';
import { ThreadsInsightsService } from './threads-insights.service';
import { SnapchatPublicProfileInsightsService } from './snapchat-public-profile-insights.service';
import { SnapchatAdsInsightsService } from './snapchat-ads-insights.service';
import { SpotifyInsightsService } from './spotify-insights.service';
import { SlackInsightsService } from './slack-insights.service';

/**
 * OAuth integrations. Same layering as the payments module: a provider-neutral
 * service and controller on top, stateless adapters underneath that are the
 * only code knowing provider host names and scope names (Instagram, Facebook,
 * TikTok Display, TikTok for Business, X, YouTube, LinkedIn member and
 * LinkedIn Page, Pinterest, Threads, Snapchat Public Profile and Snapchat
 * Ads, Spotify, Slack), one vault that encrypts every token at rest, and
 * insights services that discover — never assume — which metrics each account
 * can actually report. Spotify and Slack are not social networks: they reuse
 * the OAuth plumbing but report library/workspace metadata instead of a
 * follower/post model.
 */
@Module({
  imports: [PermissionsModule, AuditModule, BillingModule, AnalyticsModule, NotificationsModule],
  controllers: [
    IntegrationsController,
    MetaCallbackController,
    TikTokCallbackController,
    XCallbackController,
    YouTubeCallbackController,
    LinkedInCallbackController,
    PinterestCallbackController,
    ThreadsCallbackController,
    SnapchatCallbackController,
    SpotifyCallbackController,
    SlackCallbackController,
  ],
  providers: [
    IntegrationsVaultService,
    IntegrationsRevocationService,
    MetaInstagramAdapter,
    MetaFacebookAdapter,
    TikTokAdapter,
    TikTokBusinessAdapter,
    XOAuth1Strategy,
    XAdapter,
    YouTubeAdapter,
    LinkedInMemberAdapter,
    LinkedInPageAdapter,
    PinterestAdapter,
    ThreadsAdapter,
    SnapchatPublicProfileAdapter,
    SnapchatAdsAdapter,
    SpotifyAdapter,
    SlackAdapter,
    MetaInsightsService,
    SocialInsightsService,
    YouTubeInsightsService,
    LinkedInInsightsService,
    PinterestInsightsService,
    ThreadsInsightsService,
    SnapchatPublicProfileInsightsService,
    SnapchatAdsInsightsService,
    SpotifyInsightsService,
    SlackInsightsService,
    IntegrationsService,
  ],
  exports: [IntegrationsService],
})
export class IntegrationsModule {}
