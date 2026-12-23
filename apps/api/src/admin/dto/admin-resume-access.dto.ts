import { IsString, MaxLength, MinLength } from 'class-validator';

export class AdminResumeAccessDto {
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason!: string;
}
