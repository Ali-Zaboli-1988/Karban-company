import { IsString, Length, Matches } from 'class-validator';

export class MfaChallengeDto {
  @IsString()
  @Length(40, 128)
  @Matches(/^[A-Za-z0-9_-]+$/)
  challengeToken!: string;
}
