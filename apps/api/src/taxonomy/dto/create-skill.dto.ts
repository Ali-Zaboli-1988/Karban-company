import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class CreateSkillDto {
  @IsString()
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @IsUUID('4')
  categoryId?: string;
}
