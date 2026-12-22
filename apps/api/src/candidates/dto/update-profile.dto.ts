import { IsBoolean, IsInt, IsOptional, IsString, Length, Max, MaxLength, Min } from 'class-validator';

export class UpdateProfileDto {
  @IsOptional() @IsString() @Length(2, 120)
  fullName?: string;

  @IsOptional() @IsString() @MaxLength(180)
  headline?: string;

  @IsOptional() @IsString() @MaxLength(5000)
  bio?: string;

  @IsOptional() @IsString() @MaxLength(80)
  city?: string;

  @IsOptional() @IsString() @MaxLength(80)
  province?: string;

  @IsOptional() @IsInt() @Min(0) @Max(60)
  experienceYears?: number;

  @IsOptional() @IsBoolean()
  isPublic?: boolean;

  @IsOptional() @IsBoolean()
  shareResumeWithEmployers?: boolean;

  @IsOptional() @IsInt() @Min(0)
  expectedSalaryMinRial?: number;

  @IsOptional() @IsInt() @Min(0)
  expectedSalaryMaxRial?: number;
}
