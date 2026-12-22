import { IsString, Length, MaxLength } from 'class-validator';

export class SendMessageDto {
  @IsString()
  @Length(1, 5000)
  @MaxLength(5000)
  body!: string;
}
