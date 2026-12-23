import { ArrayMaxSize, ArrayUnique, IsArray, IsInt, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min } from 'class-validator';

export class UpdateAdminCandidateProfileDto {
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

  @IsOptional() @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER)
  expectedSalaryMinRial?: number;

  @IsOptional() @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER)
  expectedSalaryMaxRial?: number;

  @IsOptional() @IsArray() @ArrayMaxSize(40) @ArrayUnique() @IsUUID('4', { each: true })
  skillIds?: string[];
}
