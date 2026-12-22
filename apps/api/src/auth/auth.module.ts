import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { RolesGuard } from './roles.guard.js';
import { EmailService } from '../email/email.service.js';
import { AuthMaintenanceService } from './auth-maintenance.service.js';

@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const secret = config.get<string>('JWT_ACCESS_SECRET');
        if (!secret || secret.length < 32) {
          throw new Error('JWT_ACCESS_SECRET must contain at least 32 characters');
        }
        return {
          secret,
          signOptions: { issuer: 'karban-api', audience: 'karban-web' },
        };
      },
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, AuthMaintenanceService, JwtAuthGuard, RolesGuard, EmailService],
  exports: [AuthService, JwtAuthGuard, RolesGuard, EmailService, JwtModule],
})
export class AuthModule {}
