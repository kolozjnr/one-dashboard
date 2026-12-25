import { Transform, Type } from 'class-transformer';
import { CouponType } from '@prisma/client';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsNumber, IsOptional, IsString, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import { PageQueryDto } from './billing.dto';

const normalizeCode = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);
const normalizeCurrency = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);
const toBoolean = ({ value }: { value: unknown }) => value === true || value === 'true' || value === 1 || value === '1';

export class ListCouponsDto extends PageQueryDto {
  @IsOptional() @IsString() @MaxLength(80) q?: string;
  @IsOptional() @Transform(toBoolean) @IsBoolean() active?: boolean;
  @IsOptional() @IsEnum(CouponType) type?: CouponType;
}

export class CreateCouponDto {
  @Transform(normalizeCode) @Matches(/^[A-Z0-9][A-Z0-9_-]{2,39}$/, { message: 'code must be 3-40 letters, numbers, hyphens or underscores' }) code!: string;
  @IsEnum(CouponType) type!: CouponType;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0.01) @Max(100) percentOff?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0.01) @Max(99_999_999) amountOff?: number;
  @IsOptional() @Transform(normalizeCurrency) @Length(3, 3) currency?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000) maxRedemptions?: number;
  @IsOptional() @IsDateString() startsAt?: string;
  @IsOptional() @IsDateString() expiresAt?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class UpdateCouponDto {
  @IsOptional() @Transform(normalizeCode) @Matches(/^[A-Z0-9][A-Z0-9_-]{2,39}$/, { message: 'code must be 3-40 letters, numbers, hyphens or underscores' }) code?: string;
  @IsOptional() @IsEnum(CouponType) type?: CouponType;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0.01) @Max(100) percentOff?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0.01) @Max(99_999_999) amountOff?: number;
  @IsOptional() @Transform(normalizeCurrency) @Length(3, 3) currency?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000) maxRedemptions?: number;
  @IsOptional() @IsDateString() startsAt?: string;
  @IsOptional() @IsDateString() expiresAt?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class CouponRedemptionQueryDto extends PageQueryDto {}
