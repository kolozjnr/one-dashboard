import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class WorkspaceListItemResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() ownerId!: string;
  @ApiProperty() ownerName!: string;
  @ApiProperty() ownerEmail!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty() subscription!: string;
  @ApiProperty() seats!: number;
}

export class WorkspaceMemberResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ format: 'email' }) email!: string;
  @ApiProperty() role!: string;
  @ApiProperty({ format: 'date-time' }) joinedAt!: string;
  @ApiProperty({ enum: ['ACTIVE', 'SUSPENDED'] }) status!: string;
}

export class WorkspaceInvitationResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ format: 'email' }) email!: string;
  @ApiProperty() role!: string;
  @ApiProperty({ format: 'date-time' }) invitedAt!: string;
  @ApiProperty({ enum: ['PENDING', 'ACCEPTED', 'EXPIRED', 'REVOKED'] }) status!: string;
  @ApiPropertyOptional({ nullable: true }) message?: string | null;
}

export class WorkspaceRoleResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() role!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ type: [String] }) permissions!: string[];
  @ApiProperty() custom!: boolean;
}

export class WorkspaceActivityResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() actor!: string;
  @ApiProperty() action!: string;
  @ApiProperty() target!: string;
  @ApiProperty({ format: 'date-time' }) when!: string;
}

export class WorkspaceOverviewResponseDto extends WorkspaceListItemResponseDto {
  @ApiProperty() connectedAccounts!: number;
  @ApiProperty({ type: [WorkspaceMemberResponseDto] }) members!: WorkspaceMemberResponseDto[];
  @ApiProperty({ type: [WorkspaceInvitationResponseDto] }) invitations!: WorkspaceInvitationResponseDto[];
  @ApiProperty({ type: [WorkspaceRoleResponseDto] }) roles!: WorkspaceRoleResponseDto[];
  @ApiProperty({ type: [WorkspaceActivityResponseDto] }) activity!: WorkspaceActivityResponseDto[];
}
