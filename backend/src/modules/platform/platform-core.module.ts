import { Global, Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { BrandAssetsService } from './brand-assets.service';
import { FeatureFlagsService } from './feature-flags.service';
import { PlatformSettingsService } from './platform-settings.service';

// Global so authentication (registration), authorization (maintenance mode),
// entitlements (free plan) and the platform module can share one settings instance
// without import cycles.
@Global()
@Module({
  imports: [AuditModule],
  providers: [BrandAssetsService, PlatformSettingsService, FeatureFlagsService],
  exports: [BrandAssetsService, PlatformSettingsService, FeatureFlagsService],
})
export class PlatformCoreModule {}
