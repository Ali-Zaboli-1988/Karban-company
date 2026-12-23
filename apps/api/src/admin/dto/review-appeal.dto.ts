import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';

export class ReviewAppealDto {
  @IsIn(['accepted', 'rejected'])
  status!: 'accepted' | 'rejected';

  @IsString() @MinLength(10) @MaxLength(2000)
  decisionNote!: string;
}
