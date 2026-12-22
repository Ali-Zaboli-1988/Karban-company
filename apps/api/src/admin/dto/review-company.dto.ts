import { IsIn, IsString, Length } from 'class-validator';

export class ReviewCompanyDto {
  @IsIn(['verified', 'rejected'])
  status!: 'verified' | 'rejected';

  @IsString() @Length(5, 2000)
  note!: string;
}
