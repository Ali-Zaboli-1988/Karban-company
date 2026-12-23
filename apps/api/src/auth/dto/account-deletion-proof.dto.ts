import { IsOptional, IsString, Length, Matches } from 'class-validator';

export class AccountDeletionProofDto {
  @IsString()
  @Length(12, 128)
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\\d).+$/, {
    message: 'Password must include uppercase, lowercase and a number',
  })
  password!: string;

  @IsOptional()
  @IsString()
  @Length(6, 6)
  @Matches(/^\\d{6}$/)
  code?: string;

  @IsOptional()
  @IsString()
  @Length(27, 27)
  @Matches(/^[A-Fa-f0-9]{6}(?:-[A-Fa-f0-9]{6}){3}$/)
  recoveryCode?: string;
}
