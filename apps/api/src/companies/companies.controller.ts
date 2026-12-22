import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsOptional, IsString, IsUUID, Length, MaxLength, IsUrl } from 'class-validator';
import { CurrentUser, type AuthenticatedUser } from '../auth/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { CreateCompanyDto } from './dto/create-company.dto.js';
import { CompaniesService } from './companies.service.js';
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

@Controller('companies')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('employer')
export class CompaniesController {
  constructor(
    private readonly companies: CompaniesService,
    private readonly privateFiles: PrivateFilesService,
  ) {}

  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateCompanyDto) {
    return this.companies.create(user.id, dto);
  }

  @Get('me')
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.companies.mine(user.id);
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
