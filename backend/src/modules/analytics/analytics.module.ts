import { Module } from '@nestjs/common';
import { PermissionsModule } from '../permissions/permissions.module';
import { AnalyticsController } from './analytics.controller';
import { DashboardController } from './dashboard.controller';
import { AnalyticsService } from './analytics.service';
import { ProviderResponseService } from './provider-response.service';

/**
 * Canonical metric registry, normalization helpers and snapshot aggregation.
 * The pure engine lives in `metric-registry.ts`, `metric-normalizer.ts` and
 * `analytics-aggregation.ts`; the service only loads persisted snapshots.
 */
@Module({
  imports: [PermissionsModule],
  controllers: [AnalyticsController, DashboardController],
  providers: [AnalyticsService, ProviderResponseService],
  exports: [AnalyticsService, ProviderResponseService],
})
export class AnalyticsModule {}
