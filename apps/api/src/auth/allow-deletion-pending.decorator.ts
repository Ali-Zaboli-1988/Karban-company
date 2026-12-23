import { SetMetadata } from '@nestjs/common';

export const ALLOW_DELETION_PENDING_KEY = 'allowDeletionPending';

export const AllowDeletionPending = () => SetMetadata(ALLOW_DELETION_PENDING_KEY, true);
