import { IsIn, IsOptional, IsString, Length } from 'class-validator';

export class ActivateRoleDto {
  @IsIn(['candidate', 'employer'])
  role!: 'candidate' | 'employer';

  @IsOptional()
  @IsString()
  @Length(2, 120)
  fullName?: string;
}
