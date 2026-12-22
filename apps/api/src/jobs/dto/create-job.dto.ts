import {
  ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional,
  IsString, IsUUID, Length, Max, MaxLength, Min,
} from 'class-validator';

export class CreateJobDto {
  @IsString() @Length(3, 180)
  title!: string;

  @IsString() @Length(30, 15000)
  description!: string;

  @IsString() @Length(10, 10000)
  requirements!: string;

  @IsOptional() @IsString() @MaxLength(5000)
  benefits?: string;

  @IsIn(['full_time', 'part_time', 'contract', 'freelance', 'internship'])
  employmentType!: 'full_time' | 'part_time' | 'contract' | 'freelance' | 'internship';

  @IsIn(['onsite', 'hybrid', 'remote'])
  workplaceMode!: 'onsite' | 'hybrid' | 'remote';

  @IsOptional() @IsString() @MaxLength(80)
  city?: string;

  @IsOptional() @IsString() @MaxLength(80)
  province?: string;

  @IsOptional() @IsUUID('4')
  categoryId?: string;

  @IsOptional() @IsInt() @Min(0)
  salaryMinRial?: number;

  @IsOptional() @IsInt() @Min(0)
  salaryMaxRial?: number;

  @IsOptional() @IsBoolean()
  salaryIsNegotiable?: boolean;

  @IsOptional() @IsInt() @Min(0) @Max(60)
  experienceMinYears?: number;

  @IsOptional() @IsArray() @ArrayMaxSize(20) @ArrayUnique() @IsUUID('4', { each: true })
  skillIds?: string[];
}
