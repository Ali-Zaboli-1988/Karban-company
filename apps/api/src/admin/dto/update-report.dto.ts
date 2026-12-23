import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class UpdateReportDto {
  @IsIn(['reviewed', 'dismissed', 'actioned'])
  status!: 'reviewed' | 'dismissed' | 'actioned';

  @IsOptional() @IsIn(['hide_content', 'suspend_user'])
  action?: 'hide_content' | 'suspend_user';

  @IsOptional() @IsString() @MaxLength(2000)
  resolutionNote?: string;
}
