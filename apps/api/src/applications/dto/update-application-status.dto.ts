import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class UpdateApplicationStatusDto {
  @IsIn(['viewed', 'shortlisted', 'interview', 'offered', 'hired', 'rejected'])
  status!: 'viewed' | 'shortlisted' | 'interview' | 'offered' | 'hired' | 'rejected';

  @IsOptional() @IsString() @MaxLength(2000)
  employerNote?: string;
}
