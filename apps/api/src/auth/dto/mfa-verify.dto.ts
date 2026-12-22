import { IsOptional, IsString, Length, Matches } from 'class-validator';
import { MfaChallengeDto } from './mfa-challenge.dto.js';

export class MfaVerifyDto extends MfaChallengeDto {
  @IsOptional()
  @IsString()
  @Length(6, 6)
  @Matches(/^\d{6}$/)
  code?: string;

  @IsOptional()
  @IsString()
  @Length(27, 27)
  @Matches(/^[A-Fa-f0-9]{6}(?:-[A-Fa-f0-9]{6}){3}$/)
  recoveryCode?: string;
}
