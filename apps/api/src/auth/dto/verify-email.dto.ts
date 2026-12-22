import { IsString, Length, Matches } from 'class-validator';

export class VerifyEmailDto {
  @IsString()
  @Length(40, 128)
  @Matches(/^[A-Za-z0-9_-]+$/)
  token!: string;
}
