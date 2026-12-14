import { Type } from 'class-transformer';
import { NotificationDeliveryStatus } from '@prisma/client';
import {
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PageQueryDto } from '../billing/billing.dto';
import { NOTIFICATION_CHANNELS, NOTIFICATION_EVENT_KEYS } from './notification-catalog';

export class ListNotificationsDto {
  @IsOptional() @IsString() @MaxLength(64) workspaceId?: string;
  @IsOptional() @Type(() => Boolean) @IsBoolean() unreadOnly?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

export class MarkAllNotificationsReadDto {
  @IsOptional() @IsString() @MaxLength(64) workspaceId?: string;
}

export class NotificationPreferenceItemDto {
  @IsIn(NOTIFICATION_EVENT_KEYS) eventKey!: (typeof NOTIFICATION_EVENT_KEYS)[number];
  @IsIn(NOTIFICATION_CHANNELS) channel!: (typeof NOTIFICATION_CHANNELS)[number];
  @IsBoolean() enabled!: boolean;
}

export class UpdateNotificationPreferencesDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => NotificationPreferenceItemDto)
  preferences!: NotificationPreferenceItemDto[];
}

export class UpdateNotificationTemplateDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(300) subject?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(20_000) body?: string;
  @IsOptional() @IsBoolean() enabled?: boolean;
}

export class NotificationTypeItemDto {
  @IsIn(NOTIFICATION_EVENT_KEYS) eventKey!: (typeof NOTIFICATION_EVENT_KEYS)[number];
  @IsBoolean() emailEnabled!: boolean;
  @IsBoolean() inAppEnabled!: boolean;
}

export class UpdateNotificationTypesDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => NotificationTypeItemDto)
  types!: NotificationTypeItemDto[];
}

export class SelectEmailProviderDto {
  @IsIn(['smtp', 'resend', 'postmark', 'amazon-ses']) provider!: string;
}

export class SendTestNotificationDto {
  @IsIn(NOTIFICATION_EVENT_KEYS) eventKey!: (typeof NOTIFICATION_EVENT_KEYS)[number];
  @IsOptional() @IsEmail() @MaxLength(320) to?: string;
}

export class ListDeliveryLogsDto extends PageQueryDto {
  @IsOptional() @IsIn(NOTIFICATION_EVENT_KEYS) eventKey?: string;
  @IsOptional() @IsEnum(NotificationDeliveryStatus) status?: NotificationDeliveryStatus;
}
