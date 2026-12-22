import { IsIn } from 'class-validator';

export class UpdateTicketDto {
  @IsIn(['open', 'in_progress', 'resolved', 'closed'])
  status!: 'open' | 'in_progress' | 'resolved' | 'closed';
}
