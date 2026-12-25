import { Type } from 'class-transformer';
import { SubscriptionStatus, UserStatus, WorkspaceStatus } from '@prisma/client';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDefined, IsEnum, IsObject, IsOptional, IsString, IsUUID, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { PageQueryDto } from '../billing/billing.dto';

export class ListActivityLogsDto extends PageQueryDto {
  @IsOptional() @IsString() @MaxLength(120) q?: string;
  @IsOptional() @IsString() @MaxLength(120) action?: string;
  @IsOptional() @IsUUID() actorId?: string;
  @IsOptional() @IsString() @MaxLength(64) requestId?: string;
  @IsOptional() @IsString() @MaxLength(64) ipAddress?: string;
}

export class ListUsersDto extends PageQueryDto {
  @IsOptional() @IsString() @MaxLength(120) q?: string;
  @IsOptional() @IsEnum(UserStatus) status?: UserStatus;
}

export class UpdateUserDto {
  @IsOptional() @IsEnum(UserStatus) status?: UserStatus;
  @IsOptional() @IsBoolean() emailVerified?: boolean;
}

export class GrantRoleDto {
  @IsString() @MaxLength(80) roleKey!: string;
}

export class ListSubscribersDto extends PageQueryDto {
  @IsOptional() @IsString() @MaxLength(120) q?: string;
  @IsOptional() @IsString() @MaxLength(80) planKey?: string;
  @IsOptional() @IsEnum(SubscriptionStatus) status?: SubscriptionStatus;
  @IsOptional() @IsEnum(WorkspaceStatus) workspaceStatus?: WorkspaceStatus;
}

export class UpdateSubscriberDto {
  @IsString() @MinLength(2) @MaxLength(160) name!: string;
}

export class UpdateSubscriberStatusDto {
  @IsEnum(WorkspaceStatus) status!: WorkspaceStatus;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class DeleteUserDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class SetAccountTypesDto {
  @IsArray() @ArrayMinSize(0) @ArrayMaxSize(40) @IsString({ each: true }) @MaxLength(80, { each: true }) accountTypes!: string[];
}

export class SetProviderMetricsDto {
  @IsArray() @ArrayMinSize(0) @ArrayMaxSize(500) @IsString({ each: true }) @MaxLength(80, { each: true }) metrics!: string[];
}

export class CreateProviderDto {
  @IsString() @MaxLength(80) key!: string;
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsString() @MaxLength(80) category!: string;
  @IsOptional() @IsBoolean() isEnabled?: boolean;
  @IsOptional() @IsObject() config?: Record<string, unknown>;
}

export class UpdateProviderDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(80) category?: string;
  @IsOptional() @IsBoolean() isEnabled?: boolean;
  @IsOptional() @IsObject() config?: Record<string, unknown>;
}

export class SetSettingDto {
  @IsString() @MaxLength(120) key!: string;
  @IsDefined() value!: unknown;
}

export class SaveSettingsDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => SetSettingDto) settings!: SetSettingDto[];
}

