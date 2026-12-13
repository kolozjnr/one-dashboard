import { IsDateString, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

export class AnalyticsRangeQueryDto {
  @IsOptional() @IsDateString() since?: string;
  @IsOptional() @IsDateString() until?: string;
  /** Comma-separated connected-account ids. Omit for every account in the workspace. */
  @IsOptional() @IsString() @MaxLength(4_000) accountIds?: string;
  @IsOptional() @IsString() @MaxLength(500) platforms?: string;
}

export class AnalyticsSummaryQueryDto extends AnalyticsRangeQueryDto {
  /** Comma-separated metric ids; defaults to the common catalog. */
  @IsOptional() @IsString() @MaxLength(1_000) metrics?: string;
}

export class AnalyticsMetricQueryDto extends AnalyticsRangeQueryDto {
  @IsString() @MinLength(1) @MaxLength(120) metric!: string;
}

export class AnalyticsTimeSeriesQueryDto extends AnalyticsMetricQueryDto {
  @IsOptional() @IsIn(['daily', 'weekly', 'monthly']) interval?: 'daily' | 'weekly' | 'monthly';
}

export class ProviderResponseQueryDto {
  @IsOptional() @IsString() @MaxLength(64) accountId?: string;
  @IsOptional() @IsInt() @Min(1) @Max(100) limit?: number;
}
