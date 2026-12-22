import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class CreateReportDto {
  @IsOptional() @IsUUID('4')
  jobId?: string;

  @IsOptional() @IsUUID('4')
  companyId?: string;

  @IsIn(['fake_job', 'discrimination', 'payment_request', 'misleading', 'harassment', 'other'])
  reason!: 'fake_job' | 'discrimination' | 'payment_request' | 'misleading' | 'harassment' | 'other';

  @IsOptional() @IsString() @MaxLength(2000)
  details?: string;
}
