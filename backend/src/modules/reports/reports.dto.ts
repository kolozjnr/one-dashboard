import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  MAX_REPORT_ACCOUNTS,
  MAX_REPORT_METRICS,
  MAX_REPORT_WEBSITES,
  REPORT_FORMATS,
  REPORT_TYPE_IDS,
} from './reports.constants';
import { METRIC_PLATFORMS } from '../analytics/metric-registry';

export class CreateReportDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) name?: string;

  @IsIn(REPORT_TYPE_IDS) type!: (typeof REPORT_TYPE_IDS)[number];

  @IsIn(REPORT_FORMATS) format!: (typeof REPORT_FORMATS)[number];

  @IsDateString() since!: string;

  @IsDateString() until!: string;

  /** Connected-account ids. Omit for every account in the workspace. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_REPORT_ACCOUNTS)
  @IsUUID('all', { each: true })
  accountIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(METRIC_PLATFORMS.length)
  @IsIn(METRIC_PLATFORMS, { each: true })
  platforms?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_REPORT_METRICS)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  metrics?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_REPORT_WEBSITES)
  @IsUUID('all', { each: true })
  websiteIds?: string[];
}
