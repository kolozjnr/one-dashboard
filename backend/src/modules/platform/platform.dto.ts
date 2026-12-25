import { AnnouncementAudience, AnnouncementStatus, AnnouncementType } from '@prisma/client';
import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsIn, IsISO8601, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { BRAND_ASSET_KINDS, DEFAULT_THEMES, type BrandAssetKind, type DefaultTheme } from './platform.constants';

export class UpdateSystemSettingsDto {
  @IsOptional() @IsString() @MaxLength(10) defaultCurrency?: string;
  @IsOptional() @IsString() @MaxLength(100) defaultTimezone?: string;
  @IsOptional() @IsString() @MaxLength(35) defaultLanguage?: string;
  @IsOptional() @IsBoolean() registrationEnabled?: boolean;
  @IsOptional() @IsBoolean() maintenanceMode?: boolean;
  @IsOptional() @IsBoolean() freePlanEnabled?: boolean;
  @IsOptional() @IsString() @MaxLength(80) defaultPlanKey?: string;
  @IsOptional() @IsIn([...DEFAULT_THEMES]) defaultTheme?: DefaultTheme;
}

export class UpdateBrandingDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(160) brandName?: string;
  @IsOptional() @IsString() @MaxLength(2048) logoUrl?: string | null;
  @IsOptional() @IsString() @MaxLength(2048) lightLogoUrl?: string | null;
  @IsOptional() @IsString() @MaxLength(2048) darkLogoUrl?: string | null;
  @IsOptional() @IsString() @MaxLength(2048) faviconUrl?: string | null;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() @MaxLength(7) primaryColor?: string;
  @IsOptional() @IsString() @MaxLength(7) secondaryColor?: string;
  @IsOptional() @IsString() @MaxLength(7) accentColor?: string;
  @IsOptional() @IsString() @MaxLength(320) supportEmail?: string;
  @IsOptional() @IsString() @MaxLength(2048) publicUrl?: string;
}

export class UploadBrandAssetDto {
  @IsIn([...BRAND_ASSET_KINDS]) kind!: BrandAssetKind;
}

export class UpdateFeatureFlagDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) @MaxLength(80, { each: true }) planKeys?: string[];
}

export class SetWorkspaceFeatureOverrideDto {
  @IsBoolean() enabled!: boolean;
  @IsString() @MinLength(4) @MaxLength(500) reason!: string;
}

export class ListAnnouncementsDto {
  @IsOptional() @IsEnum(AnnouncementStatus) status?: AnnouncementStatus;
  @IsOptional() @IsEnum(AnnouncementAudience) audience?: AnnouncementAudience;
  @IsOptional() @IsString() @MaxLength(120) q?: string;
}

export class CreateAnnouncementDto {
  @IsString() @MinLength(2) @MaxLength(180) title!: string;
  @IsString() @MinLength(2) @MaxLength(10_000) body!: string;
  @IsOptional() @IsEnum(AnnouncementType) type?: AnnouncementType;
  @IsOptional() @IsEnum(AnnouncementAudience) audience?: AnnouncementAudience;
  @IsOptional() @IsString() @MaxLength(80) planKey?: string;
  @IsOptional() @IsUUID() workspaceId?: string;
  @IsOptional() @IsISO8601() startsAt?: string;
  @IsOptional() @IsISO8601() endsAt?: string;
  @IsOptional() @IsBoolean() isEnabled?: boolean;
  @IsOptional() @IsIn([AnnouncementStatus.DRAFT, AnnouncementStatus.SCHEDULED]) status?: AnnouncementStatus;
}

export class UpdateAnnouncementDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(180) title?: string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(10_000) body?: string;
  @IsOptional() @IsEnum(AnnouncementType) type?: AnnouncementType;
  @IsOptional() @IsEnum(AnnouncementAudience) audience?: AnnouncementAudience;
  @IsOptional() @IsString() @MaxLength(80) planKey?: string | null;
  @IsOptional() @IsUUID() workspaceId?: string | null;
  @IsOptional() @IsISO8601() startsAt?: string | null;
  @IsOptional() @IsISO8601() endsAt?: string | null;
  @IsOptional() @IsBoolean() isEnabled?: boolean;
}

export class ScheduleAnnouncementDto {
  @IsISO8601() startsAt!: string;
  @IsOptional() @IsISO8601() endsAt?: string;
}
