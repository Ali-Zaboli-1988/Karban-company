import { IsEmail, MaxLength } from 'class-validator';
import { AccountDeletionProofDto } from './account-deletion-proof.dto.js';

export class AccountDeletionRecoveryDto extends AccountDeletionProofDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;
}
