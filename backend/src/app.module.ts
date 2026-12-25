import { BullModule } from '@nestjs/bullmq';
import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import * as Joi from 'joi';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './health/health.module';
import { CommonModule } from './common/common.module';
import { RequestLoggingMiddleware } from './common/middleware/request-logging.middleware';
import { RedisModule } from './infrastructure/redis/redis.module';
import { RedisClientService } from './infrastructure/redis/redis-client.service';
import { RedisThrottlerStorage } from './infrastructure/redis/redis-throttler.storage';
import { PermissionsModule } from './modules/permissions/permissions.module';
import { AuthModule } from './modules/auth/auth.module';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { WorkspacesModule } from './modules/workspaces/workspaces.module';
import { AuditModule } from './modules/audit/audit.module';
import { BillingModule } from './modules/billing/billing.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { AdminModule } from './modules/admin/admin.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { WebsitesModule } from './modules/websites/websites.module';
import { ReportsModule } from './modules/reports/reports.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { SupportModule } from './modules/support/support.module';
import { PlatformCoreModule } from './modules/platform/platform-core.module';
import { PlatformModule } from './modules/platform/platform.module';

function productionOAuthRedirectUri() {
  return Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .optional()
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.string()
        .uri({ scheme: ['https'] })
        .allow('')
        .optional()
        .custom((value, helpers) => {
          if (!value) return value;
          const hostname = new URL(value).hostname.toLowerCase().replace(/^\[|\]$/g, '');
          if (
            hostname === 'localhost' ||
            hostname.endsWith('.localhost') ||
            hostname === '::1' ||
            /^127(?:\.\d{1,3}){3}$/.test(hostname)
          ) {
            return helpers.error('any.invalid');
          }
          return value;
        })
        .messages({
          'any.invalid': 'OAuth redirect URI overrides must use a public HTTPS host in production; localhost and loopback URLs are not valid.',
        }),
    });
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // Neon pulls DATABASE_URL into the workspace root's .env.local. Load it
      // before the backend-local defaults so Prisma uses the linked branch.
      envFilePath: ['../.env.local', '.env'],
      validationSchema: Joi.object({
        NODE_ENV: Joi.string()
          .valid('development', 'test', 'production')
          .default('development'),
        // 4100, not 4000: Windows reserves TCP 3985-4084 (Hyper-V/WinNAT
        // excluded port range) on many machines, where binding fails with
        // EACCES before any request is served. Keep the default outside it.
        PORT: Joi.number().port().default(4100),
        APP_VERSION: Joi.string().default('0.1.0'),
        APP_BASE_URL: Joi.string()
          .uri({ scheme: ['http', 'https'] })
          .required()
          .when('NODE_ENV', {
            is: 'production',
            then: Joi.string()
              .uri({ scheme: ['https'] })
              .custom((value, helpers) => {
                const hostname = new URL(value).hostname.toLowerCase().replace(/^\[|\]$/g, '');
                if (
                  hostname === 'localhost' ||
                  hostname.endsWith('.localhost') ||
                  hostname === '::1' ||
                  /^127(?:\.\d{1,3}){3}$/.test(hostname)
                ) {
                  return helpers.error('any.invalid');
                }
                return value;
              })
              .messages({
                'any.invalid': 'APP_BASE_URL must be the public HTTPS frontend origin in production; localhost and loopback URLs are not valid.',
              }),
          }),
        TRACKING_API_URL: Joi.string().uri({ scheme: ['http', 'https'] }).allow('').optional(),
        // Reports are written outside the public web root. The default is
        // backend/storage/reports; mount a persistent volume in production.
        REPORT_STORAGE_DIR: Joi.string().allow('').optional(),
        // Uploaded brand assets (logos, favicon) live outside the public web root under
        // this private directory; default backend/storage/assets.
        PLATFORM_ASSET_STORAGE_DIR: Joi.string().allow('').optional(),
        REPORT_RETENTION_DAYS: Joi.number().integer().min(1).max(365).default(30),
        JWT_SECRET: Joi.string().min(32).required(),
        AUTH_ACCESS_TTL_SECONDS: Joi.number().integer().min(60).default(300),
        AUTH_REFRESH_TTL_DAYS: Joi.number().integer().min(1).max(90).default(30),
        // Email delivery is chosen at runtime from these credentials; the admin
        // Email Notifications page stores the active provider in SystemSetting.
        EMAIL_PROVIDER: Joi.string()
          .valid('smtp', 'resend', 'postmark', 'amazon-ses')
          .allow('')
          .optional()
          .default('smtp'),
        SUPPORT_EMAIL: Joi.string().email().allow('').optional(),
        EMAIL_REPLY_TO: Joi.string().email().allow('').optional(),
        RESEND_API_KEY: Joi.string().allow('').optional(),
        POSTMARK_SERVER_TOKEN: Joi.string().allow('').optional(),
        AWS_REGION: Joi.string().allow('').optional(),
        AWS_ACCESS_KEY_ID: Joi.string().allow('').optional(),
        AWS_SECRET_ACCESS_KEY: Joi.string().allow('').optional(),
        AWS_SESSION_TOKEN: Joi.string().allow('').optional(),
        SMTP_URL: Joi.string()
          .uri({ scheme: ['smtp', 'smtps'] })
          .when('EMAIL_PROVIDER', {
            is: 'smtp',
            then: Joi.when('NODE_ENV', {
              is: 'production',
              then: Joi.required(),
              otherwise: Joi.optional(),
            }),
            otherwise: Joi.optional(),
          }),
        EMAIL_FROM: Joi.string().min(3).max(254).when('NODE_ENV', {
          is: 'production',
          then: Joi.required(),
          otherwise: Joi.optional(),
        }),
        CORS_ORIGIN: Joi.string().required(),
        DATABASE_URL: Joi.string().uri({ scheme: ['postgres', 'postgresql'] }).required(),
        REDIS_URL: Joi.string().uri({ scheme: ['redis', 'rediss'] }).required(),
        PRISMA_SLOW_QUERY_THRESHOLD_MS: Joi.number().integer().min(50).max(60_000).optional(),
        // Dedicated versioned vault keys are held in deployment secrets, outside PostgreSQL.
        // Legacy fields remain accepted while v1 ciphertext is being rotated.
        PAYMENT_ENCRYPTION_KEY: Joi.string().min(16).allow('').optional(),
        PAYMENT_ENCRYPTION_KEY_V1: Joi.string().min(16).allow('').optional(),
        PAYMENT_ENCRYPTION_KEY_V2: Joi.string().min(16).allow('').optional(),
        PAYMENT_ENCRYPTION_ACTIVE_VERSION: Joi.string().valid('v1', 'v2').optional(),
        INTEGRATIONS_ENCRYPTION_KEY: Joi.string().min(16).allow('').optional(),
        INTEGRATIONS_ENCRYPTION_KEY_V1: Joi.string().min(16).allow('').optional(),
        INTEGRATIONS_ENCRYPTION_KEY_V2: Joi.string().min(16).allow('').optional(),
        INTEGRATIONS_ENCRYPTION_ACTIVE_VERSION: Joi.string().valid('v1', 'v2').optional(),
        // Meta OAuth integrations (all optional; endpoints report NOT_CONFIGURED
        // until the flow you want is set up. Empty strings are treated as unset —
        // see backend/docs/meta-integrations.md).
        META_APP_ID: Joi.string().allow('').optional(),
        META_APP_SECRET: Joi.string().allow('').optional(),
        META_REDIRECT_URI: productionOAuthRedirectUri(),
        META_INSTAGRAM_APP_ID: Joi.string().allow('').optional(),
        META_INSTAGRAM_APP_SECRET: Joi.string().allow('').optional(),
        META_INSTAGRAM_REDIRECT_URI: productionOAuthRedirectUri(),
        // TikTok Login Kit + Display API (optional; see backend/docs/social-integrations.md)
        TIKTOK_CLIENT_KEY: Joi.string().allow('').optional(),
        TIKTOK_CLIENT_SECRET: Joi.string().allow('').optional(),
        TIKTOK_REDIRECT_URI: productionOAuthRedirectUri(),
        // Optional Login Kit platform override. Unset = inferred from the
        // redirect URI (loopback -> desktop, otherwise web).
        TIKTOK_LOGIN_KIT_PLATFORM: Joi.string().valid('web', 'desktop').allow('').optional(),
        // TikTok API for Business — a separate, separately gated product
        TIKTOK_BUSINESS_APP_ID: Joi.string().allow('').optional(),
        TIKTOK_BUSINESS_SECRET: Joi.string().allow('').optional(),
        TIKTOK_BUSINESS_REDIRECT_URI: productionOAuthRedirectUri(),
        // X OAuth 2.0 (PKCE); the consumer pair below is the OAuth 1.0a strategy
        X_CLIENT_ID: Joi.string().allow('').optional(),
        X_CLIENT_SECRET: Joi.string().allow('').optional(),
        X_REDIRECT_URI: productionOAuthRedirectUri(),
        YOUTUBE_REDIRECT_URI: productionOAuthRedirectUri(),
        LINKEDIN_REDIRECT_URI: productionOAuthRedirectUri(),
        PINTEREST_REDIRECT_URI: productionOAuthRedirectUri(),
        THREADS_REDIRECT_URI: productionOAuthRedirectUri(),
        SNAPCHAT_REDIRECT_URI: productionOAuthRedirectUri(),
        SPOTIFY_REDIRECT_URI: productionOAuthRedirectUri(),
        SLACK_REDIRECT_URI: productionOAuthRedirectUri(),
        X_CONSUMER_KEY: Joi.string().allow('').optional(),
        X_SECRET_KEY: Joi.string().allow('').optional(),
        // App-only bearer: never used for user-authorized reads (documented)
        X_BEARER_TOKEN: Joi.string().allow('').optional(),
        X_OAUTH1_ACCESS_TOKEN: Joi.string().allow('').optional(),
        X_OAUTH1_ACCESS_SECRET: Joi.string().allow('').optional(),
      }),
      validationOptions: {
        allowUnknown: true,
        abortEarly: false,
      },
    }),
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const redisUrl = new URL(config.getOrThrow<string>('REDIS_URL'));
        const database = redisUrl.pathname.slice(1);

        console.log('[BullMQ Redis Configuration]', {
          host: redisUrl.hostname,
          port: Number(redisUrl.port || 6379),
          protocol: redisUrl.protocol,
          database: database || '0',
        });

        return {
          connection: {
            host: redisUrl.hostname,
            port: Number(redisUrl.port || 6379),
            username: redisUrl.username
              ? decodeURIComponent(redisUrl.username)
              : undefined,
            password: redisUrl.password
              ? decodeURIComponent(redisUrl.password)
              : undefined,
            db: database ? Number(database) : 0,
            ...(redisUrl.protocol === 'rediss:' ? { tls: {} } : {}),
          },
        };
      },
    }),
    ThrottlerModule.forRootAsync({
      imports: [RedisModule],
      inject: [RedisClientService],
      useFactory: (redis: RedisClientService) => ({
        throttlers: [{ ttl: 60_000, limit: 100 }],
        storage: new RedisThrottlerStorage(redis),
      }),
    }),
    DatabaseModule,
    RedisModule,
    CommonModule,
    PlatformCoreModule,
    PermissionsModule,
    AuditModule,
    NotificationsModule,
    SupportModule,
    PlatformModule,
    AuthModule,
    BillingModule,
    PaymentsModule,
    WorkspacesModule,
    AdminModule,
    AnalyticsModule,
    IntegrationsModule,
    WebsitesModule,
    ReportsModule,
    HealthModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(RequestLoggingMiddleware)
      .forRoutes({ path: '*path', method: RequestMethod.ALL });
  }
}
