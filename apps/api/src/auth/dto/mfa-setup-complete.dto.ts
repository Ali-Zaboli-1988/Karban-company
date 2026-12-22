import { IsString, Length, Matches } from 'class-validator';
import { MfaChallengeDto } from './mfa-challenge.dto.js';

export class MfaSetupCompleteDto extends MfaChallengeDto {
  @IsString()
  @Length(6, 6)
  @Matches(/^\d{6}$/)
  code!: string;
}
