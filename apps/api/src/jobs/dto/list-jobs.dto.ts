import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

export class ListJobsDto {
  @IsOptional() @IsString() @MaxLength(120)
  q?: string;

  @IsOptional() @IsString() @MaxLength(80)
  city?: string;

  @IsOptional() @IsIn(['full_time', 'part_time', 'contract', 'freelance', 'internship'])
  employmentType?: 'full_time' | 'part_time' | 'contract' | 'freelance' | 'internship';

  @IsOptional() @IsIn(['onsite', 'hybrid', 'remote'])
  workplaceMode?: 'onsite' | 'hybrid' | 'remote';

  @IsOptional() @IsUUID('4')
  categoryId?: string;

  @IsOptional() @IsUUID('4')
  skillId?: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  page = 1;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50)
  limit = 20;
}
