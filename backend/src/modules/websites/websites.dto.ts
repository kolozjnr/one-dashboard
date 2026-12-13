import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsBoolean, IsDateString, IsIn, IsObject, IsOptional, IsString, IsUUID, MaxLength, Matches, MinLength, ValidateNested } from 'class-validator';

export class CreateWebsiteDto {
  @IsString() @MinLength(1) @MaxLength(160) name!: string;
  @IsString() @MinLength(3) @MaxLength(253) domain!: string;
}

export class UpdateWebsiteDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(160) name?: string;
  @IsOptional() @IsString() @MinLength(3) @MaxLength(253) domain?: string;
  @IsOptional() @IsBoolean() trackingEnabled?: boolean;
  @IsOptional() @IsBoolean() consentRequired?: boolean;
  @IsOptional() @IsBoolean() respectDnt?: boolean;
  @IsOptional() @IsBoolean() collectGeography?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @Matches(/^[a-z][a-z0-9_.-]{0,79}$/i, { each: true }) allowedEvents?: string[];
}

export class TrackingEventDto {
  @IsUUID() eventId!: string;
  @IsUUID() sessionId!: string;
  @IsOptional() @IsUUID() visitorId?: string;
  @IsIn(['page_view', 'session_start', 'custom', 'conversion']) eventType!: 'page_view' | 'session_start' | 'custom' | 'conversion';
  @IsOptional() @IsString() @MaxLength(80) eventName?: string;
  @IsString() @MaxLength(2048) pageUrl!: string;
  @IsOptional() @IsString() @MaxLength(2048) referrer?: string;
  @IsOptional() @IsString() @MaxLength(300) pageTitle?: string;
  @IsDateString() occurredAt!: string;
  @IsOptional() @IsObject() properties?: Record<string, unknown>;
}

export class TrackingBatchDto {
  @IsOptional() @IsBoolean() consent?: boolean;
  @IsArray() @ArrayNotEmpty() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => TrackingEventDto) events!: TrackingEventDto[];
}

export class WebsiteAnalyticsQueryDto {
  @IsOptional() @IsDateString() since?: string;
  @IsOptional() @IsDateString() until?: string;
  @IsOptional() @IsString() @MaxLength(4_000) accountIds?: string;
}
