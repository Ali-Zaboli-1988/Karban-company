import { IsDateString, IsIn, IsInt, IsOptional, IsString, IsUrl, Max, MaxLength, Min } from 'class-validator';

export class CreateAppointmentDto {
  @IsDateString()
  scheduledAt!: string;

  @IsInt() @Min(15) @Max(180)
  durationMinutes!: number;

  @IsIn(['in_person', 'video', 'phone'])
  mode!: 'in_person' | 'video' | 'phone';

  @IsOptional() @IsString() @MaxLength(500)
  location?: string;

  @IsOptional() @IsUrl({ protocols: ['https'], require_protocol: true }) @MaxLength(1000)
  meetingUrl?: string;

  @IsOptional() @IsString() @MaxLength(1000)
  note?: string;
}
