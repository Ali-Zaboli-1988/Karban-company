import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsEmail, IsIn, IsOptional, IsString, IsUUID, Length, MaxLength, IsUrl } from 'class-validator';
import { CurrentUser, type AuthenticatedUser } from '../auth/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { CreateCompanyDto } from './dto/create-company.dto.js';
import { CompaniesService } from './companies.service.js';
import { CompanyInvitationsService } from './company-invitations.service.js';
import { CompanyMembersService } from './company-members.service.js';
import { CompanyOwnershipTransfersService } from './company-ownership-transfers.service.js';
import { AccountDeletionProofDto } from '../auth/dto/account-deletion-proof.dto.js';
import { PrivateFilesService } from '../storage/private-files.service.js';
import { CreatePrivateUploadDto } from '../storage/dto/create-private-upload.dto.js';

class UpdateCompanyDto {
  @IsUUID()
  companyId!: string;

  @IsOptional() @IsString() @Length(2, 180)
  name?: string;

  @IsOptional() @IsString() @MaxLength(5000)
  description?: string;

  @IsOptional() @IsUrl({ require_protocol: true }) @MaxLength(500)
  website?: string;

  @IsOptional() @IsString() @MaxLength(100)
  industry?: string;

  @IsOptional() @IsString() @MaxLength(30)
  sizeRange?: string;

  @IsOptional() @IsString() @MaxLength(80)
  city?: string;

  @IsOptional() @IsString() @MaxLength(80)
  province?: string;
}

class CreateCompanyInvitationDto {
  @IsEmail()
  @Length(3, 254)
  email!: string;

  @IsIn(['recruiter', 'viewer'])
  memberRole!: 'recruiter' | 'viewer';
}

class AcceptCompanyInvitationDto {
  @IsString()
  @Length(43, 43)
  token!: string;
}

class CreateOwnershipTransferDto extends AccountDeletionProofDto {
  @IsUUID('4')
  targetUserId!: string;

  @IsIn(['recruiter', 'viewer'])
  formerOwnerRole!: 'recruiter' | 'viewer';
}

@Controller('companies')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('employer')
export class CompaniesController {
  constructor(
    private readonly companies: CompaniesService,
    private readonly privateFiles: PrivateFilesService,
    private readonly invitations: CompanyInvitationsService,
    private readonly members: CompanyMembersService,
    private readonly ownershipTransfers: CompanyOwnershipTransfersService,
  ) {}

  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateCompanyDto) {
    return this.companies.create(user.id, dto);
  }

  @Get('me')
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.companies.mine(user.id);
  }

  @Get('me/invitations')
  listInvitations(@CurrentUser() user: AuthenticatedUser) {
    return this.invitations.list(user.id);
  }

  @Post('me/invitations')
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  createInvitation(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateCompanyInvitationDto) {
    return this.invitations.create(user.id, dto.email, dto.memberRole);
  }

  @Delete('me/invitations/:id')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  revokeInvitation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.invitations.revoke(user.id, id);
  }

  @Post('invitations/accept')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  acceptInvitation(@CurrentUser() user: AuthenticatedUser, @Body() dto: AcceptCompanyInvitationDto) {
    return this.invitations.accept(user.id, dto.token);
  }

  @Get('me/members')
  listMembers(@CurrentUser() user: AuthenticatedUser) {
    return this.members.list(user.id);
  }

  @Delete('me/members/:userId')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  removeMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId', new ParseUUIDPipe({ version: '4' })) userId: string,
  ) {
    return this.members.remove(user.id, userId);
  }

  @Get('me/ownership-transfers')
  listOwnershipTransfers(@CurrentUser() user: AuthenticatedUser) {
    return this.ownershipTransfers.list(user.id);
  }

  @Post('me/ownership-transfers')
  @Throttle({ default: { limit: 2, ttl: 60_000 } })
  createOwnershipTransfer(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateOwnershipTransferDto) {
    return this.ownershipTransfers.create(user.id, dto.targetUserId, dto.formerOwnerRole, dto);
  }

  @Delete('me/ownership-transfers/:id')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  revokeOwnershipTransfer(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.ownershipTransfers.revoke(user.id, id);
  }

  @Post('ownership-transfers/accept')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  acceptOwnershipTransfer(@CurrentUser() user: AuthenticatedUser, @Body() dto: AcceptCompanyInvitationDto) {
    return this.ownershipTransfers.accept(user.id, dto.token);
  }

  @Post('me/documents/upload-intent')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  createVerificationDocumentUpload(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreatePrivateUploadDto) {
    return this.privateFiles.createCompanyVerificationUpload(user.id, dto);
  }

  @Post('me/documents/:id/complete')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  completeVerificationDocumentUpload(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.privateFiles.completeCompanyVerificationUpload(user.id, id);
  }

  @Get('me/documents')
  listVerificationDocuments(@CurrentUser() user: AuthenticatedUser) {
    return this.privateFiles.listCompanyDocuments(user.id);
  }

  @Get('me/documents/:id/download')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  downloadVerificationDocument(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.privateFiles.createCompanyDocumentDownload(user.id, id);
  }

  @Patch('me')
  update(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateCompanyDto) {
    const { companyId, ...input } = dto;
    return this.companies.update(user.id, companyId, input);
  }
}
