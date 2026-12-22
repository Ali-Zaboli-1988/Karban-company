import { IsIn } from 'class-validator';

export class UpdateReportDto {
  @IsIn(['reviewed', 'dismissed'])
  status!: 'reviewed' | 'dismissed';
}
