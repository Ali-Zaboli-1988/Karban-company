import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class CreateReportDto {
  @IsOptional() @IsUUID('4')
  jobId?: string;

  @IsOptional() @IsUUID('4')
  companyId?: string;

  @IsOptional() @IsIn(['job', 'company', 'profile', 'message', 'user'])
  targetType?: 'job' | 'company' | 'profile' | 'message' | 'user';

  @IsOptional() @IsUUID('4')
  targetId?: string;

  @IsIn(['fake_job', 'discrimination', 'payment_request', 'misleading', 'harassment', 'spam', 'privacy', 'impersonation', 'other'])
  reason!: 'fake_job' | 'discrimination' | 'payment_request' | 'misleading' | 'harassment' | 'spam' | 'privacy' | 'impersonation' | 'other';

  @IsOptional() @IsString() @MaxLength(2000)
  details?: string;
}
