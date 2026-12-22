import { IsIn } from 'class-validator';

export class RespondAppointmentDto {
  @IsIn(['accepted', 'declined'])
  status!: 'accepted' | 'declined';
}
