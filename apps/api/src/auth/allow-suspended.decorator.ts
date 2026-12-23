import { SetMetadata } from '@nestjs/common';

export const ALLOW_SUSPENDED_KEY = 'karban:allow-suspended';
export const AllowSuspended = () => SetMetadata(ALLOW_SUSPENDED_KEY, true);
