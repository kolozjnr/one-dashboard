import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { SOCIAL_PRODUCTS, type SocialProduct } from './integrations.types';

export class AuthorizeDto {
  @IsIn(SOCIAL_PRODUCTS as unknown as SocialProduct[])
  product!: SocialProduct;

  /**
   * YouTube only: also request the monetary analytics scope. Ignored by every
   * other product. Defaults to false — revenue is never requested implicitly.
   */
  @IsOptional() @IsBoolean() includeRevenue?: boolean;

  /**
   * Pinterest only: also request `ads:read` so paid ads analytics and ad
   * accounts can be reported. Ignored by every other product. Defaults to
   * false — organic analytics never imply advertising access.
   */
  @IsOptional() @IsBoolean() includeAds?: boolean;

  /**
   * Slack only: also request `channels:history` so public-channel message
   * activity can be counted. Private channels and DMs are never requested.
   * Ignored by every other product. Defaults to false — message history is
   * never requested implicitly.
   */
  @IsOptional() @IsBoolean() includeActivity?: boolean;

  /**
   * Discovery mode. When true the callback stops after discovery and returns a
   * short-lived selection instead of connecting every discovered account. The
   * Connections page always opts in so a person can choose which Pages,
   * channels or profiles belong to the workspace.
   */
  @IsOptional() @IsBoolean() selectAccounts?: boolean;

  /**
   * Reconnect an expired/revoked account in place. Only the same provider
   * account is accepted on the callback; it is never duplicated.
   */
  @IsOptional() @IsUUID() reconnectAccountId?: string;
}

export class RenameConnectedAccountDto {
  @IsString() @MinLength(1) @MaxLength(180) displayName!: string;
}

export class ConnectSelectionDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(180, { each: true })
  providerAccountIds!: string[];
}

export class InsightsQueryDto {
  @IsOptional() @IsDateString() since?: string;
  @IsOptional() @IsDateString() until?: string;
  /** Optional comma-separated subset of metric keys; unknown keys are ignored. */
  @IsOptional() @IsString() @MaxLength(500) metrics?: string;
}
