import { SupportPriority, SupportTicketStatus } from '@prisma/client';
import { IsBoolean, IsEnum, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { PageQueryDto } from '../billing/billing.dto';

export class CreateSupportTicketDto {
  @IsString() @MinLength(3) @MaxLength(200) subject!: string;
  @IsString() @MinLength(1) @MaxLength(80) category!: string;
  @IsString() @MinLength(1) @MaxLength(4000) body!: string;
}

export class ReplySupportTicketDto {
  @IsString() @MinLength(1) @MaxLength(4000) body!: string;
}

export class ListSupportTicketsDto extends PageQueryDto {
  @IsOptional() @IsEnum(SupportTicketStatus) status?: SupportTicketStatus;
}

export class AdminListSupportTicketsDto extends PageQueryDto {
  @IsOptional() @IsEnum(SupportTicketStatus) status?: SupportTicketStatus;
  @IsOptional() @IsEnum(SupportPriority) priority?: SupportPriority;
  @IsOptional() @IsString() @MaxLength(120) q?: string;
}

export class UpdateSupportTicketDto {
  @IsOptional() @IsEnum(SupportTicketStatus) status?: SupportTicketStatus;
  @IsOptional() @IsEnum(SupportPriority) priority?: SupportPriority;
  @IsOptional() @IsUUID() assignedAdminId?: string | null;
}

export class AdminReplySupportTicketDto extends ReplySupportTicketDto {
  @IsOptional() @IsBoolean() internal?: boolean;
}
