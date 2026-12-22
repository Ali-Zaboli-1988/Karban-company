import { IsIn, IsInt, IsString, Max, MaxLength, Min } from 'class-validator';

export class CreatePrivateUploadDto {
  @IsString()
  @MaxLength(255)
  filename!: string;

  @IsIn(['application/pdf', 'image/jpeg', 'image/png'])
  contentType!: 'application/pdf' | 'image/jpeg' | 'image/png';

  @IsInt()
  @Min(1)
  @Max(10 * 1024 * 1024)
  sizeBytes!: number;
}
