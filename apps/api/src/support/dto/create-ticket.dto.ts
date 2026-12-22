import { IsIn, IsOptional, IsString, Length } from 'class-validator';

export class CreateTicketDto {
  @IsString() @Length(3, 180)
  subject!: string;

  @IsString() @Length(10, 5000)
  body!: string;

  @IsOptional() @IsIn(['normal', 'high'])
  priority?: 'normal' | 'high';
}
