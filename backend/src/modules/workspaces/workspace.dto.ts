import { IsArray, IsEmail, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateInvitationDto {
  @ApiProperty({ format: 'email' })
  @IsEmail() email!: string;
  @ApiPropertyOptional({ maxLength: 160 })
  @IsOptional() @IsString() @MaxLength(160) displayName?: string;
  @ApiProperty()
  @IsString() roleId!: string;
  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional() @IsString() @MaxLength(1000) message?: string;
}
export class UpdateWorkspaceDto {
  @ApiProperty({ minLength: 2, maxLength: 160 })
  @IsString() @MinLength(2) @MaxLength(160) name!: string;
}
export class ChangeRoleDto { @ApiProperty() @IsString() roleId!: string; }
export class AcceptInvitationDto { @ApiProperty() @IsString() token!: string; }
export class CreateRoleDto {
  @ApiProperty({ minLength: 2, maxLength: 100 }) @IsString() @MinLength(2) @MaxLength(100) name!: string;
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) description?: string;
  @ApiProperty({ type: [String] }) @IsArray() @IsString({ each: true }) permissions!: string[];
}
