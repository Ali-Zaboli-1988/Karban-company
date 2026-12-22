import { Type } from 'class-transformer';
import {
  IsBoolean, IsIn, IsObject, IsOptional, IsString, IsUUID, MaxLength, MinLength, ValidateNested,
} from 'class-validator';

export class SavedSearchFiltersDto {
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
}

export class CreateSavedSearchDto {
  @IsString() @MinLength(2) @MaxLength(100)
  name!: string;

  @IsObject() @ValidateNested() @Type(() => SavedSearchFiltersDto)
  filters!: SavedSearchFiltersDto;

  @IsOptional() @IsBoolean()
  emailEnabled?: boolean;
}

export class UpdateSavedSearchDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(100)
  name?: string;

  @IsOptional() @IsObject() @ValidateNested() @Type(() => SavedSearchFiltersDto)
  filters?: SavedSearchFiltersDto;

  @IsOptional() @IsBoolean()
  emailEnabled?: boolean;
}
