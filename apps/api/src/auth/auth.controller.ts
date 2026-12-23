import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, Res, UseGuards, UnauthorizedException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthService, REFRESH_COOKIE } from './auth.service.js';
import { RegisterDto } from './dto/register.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { VerifyEmailDto } from './dto/verify-email.dto.js';
import { ResendVerificationDto } from './dto/resend-verification.dto.js';
import { ActivateRoleDto } from './dto/activate-role.dto.js';
import { RequestPasswordResetDto } from './dto/request-password-reset.dto.js';
import { ResetPasswordDto } from './dto/reset-password.dto.js';
import { MfaChallengeDto } from './dto/mfa-challenge.dto.js';
import { MfaSetupCompleteDto } from './dto/mfa-setup-complete.dto.js';
import { MfaVerifyDto } from './dto/mfa-verify.dto.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from './current-user.decorator.js';
import { Throttle } from '@nestjs/throttler';
import { AllowSuspended } from './allow-suspended.decorator.js';
import { RefreshCookieCsrfGuard } from './refresh-cookie-csrf.guard.js';
import { AccountDeletionProofDto } from './dto/account-deletion-proof.dto.js';
import { AccountDeletionRecoveryDto } from './dto/account-deletion-recovery.dto.js';
import { AllowDeletionPending } from './allow-deletion-pending.decorator.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.CREATED)
  register(@Body() dto: RegisterDto) {
    return this.auth.register(dto);
  }

  @Post('verify-email')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.auth.verifyEmail(dto.token);
  }

  @Post('resend-verification')
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  resendVerification(@Body() dto: ResendVerificationDto) {
    return this.auth.resendVerification(dto);
  }

  @Post('request-password-reset')
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  requestPasswordReset(@Body() dto: RequestPasswordResetDto) {
    return this.auth.requestPasswordReset(dto);
  }

  @Post('reset-password')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.auth.resetPassword(dto.token, dto.password);
  }

  @Post('login')
  @UseGuards(RefreshCookieCsrfGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  async login(@Body() dto: LoginDto, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const result = await this.auth.login(dto, {
      userAgent: request.headers['user-agent'],
      ipAddress: request.ip,
    });
    if (result.mfaRequired) {
      response.clearCookie(REFRESH_COOKIE, this.cookieOptions());
      return result;
    }
    this.setRefreshCookie(response, result.refreshToken);
    return { accessToken: result.accessToken, user: result.user };
  }

  @Post('mfa/setup')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  beginMfaSetup(@Body() dto: MfaChallengeDto) {
    return this.auth.beginMfaSetup(dto.challengeToken);
  }

  @Post('mfa/enable')
  @UseGuards(RefreshCookieCsrfGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  async completeMfaSetup(
    @Body() dto: MfaSetupCompleteDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.auth.completeMfaSetup(dto.challengeToken, dto.code, {
      userAgent: request.headers['user-agent'],
      ipAddress: request.ip,
    });
    this.setRefreshCookie(response, result.refreshToken);
    return {
      accessToken: result.accessToken,
      user: result.user,
      recoveryCodes: result.recoveryCodes,
    };
  }

  @Post('mfa/verify')
  @UseGuards(RefreshCookieCsrfGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  async verifyMfa(
    @Body() dto: MfaVerifyDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.auth.verifyMfaLogin(
      dto.challengeToken,
      dto.code,
      dto.recoveryCode,
      {
        userAgent: request.headers['user-agent'],
        ipAddress: request.ip,
      },
    );
    this.setRefreshCookie(response, result.refreshToken);
    return { accessToken: result.accessToken, user: result.user };
  }

  @Post('refresh')
  @UseGuards(RefreshCookieCsrfGuard)
  @HttpCode(HttpStatus.OK)
  async refresh(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const token = request.cookies?.[REFRESH_COOKIE] as string | undefined;
    if (!token) {
      response.clearCookie(REFRESH_COOKIE, this.cookieOptions());
      throw new UnauthorizedException('نشست معتبر نیست.');
    }
    try {
      const result = await this.auth.refresh(token, {
        userAgent: request.headers['user-agent'],
        ipAddress: request.ip,
      });
      this.setRefreshCookie(response, result.refreshToken);
      return { accessToken: result.accessToken };
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        response.clearCookie(REFRESH_COOKIE, this.cookieOptions());
      }
      throw error;
    }
  }

  @Post('logout')
  @UseGuards(RefreshCookieCsrfGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    await this.auth.logout(request.cookies?.[REFRESH_COOKIE] as string | undefined);
    response.clearCookie(REFRESH_COOKIE, this.cookieOptions());
  }

  @Get('account-deletion')
  @AllowDeletionPending()
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  accountDeletionStatus(@CurrentUser() user: AuthenticatedUser) {
    return this.auth.getAccountDeletionRequest(user.id);
  }

  @Post('account-deletion')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @HttpCode(HttpStatus.CREATED)
  requestAccountDeletion(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AccountDeletionProofDto,
  ) {
    if (!user.sessionId) throw new UnauthorizedException('نشست معتبر نیست؛ دوباره وارد شوید.');
    return this.auth.requestAccountDeletion(user.id, user.sessionId, dto);
  }

  @Post('account-deletion/cancel')
  @AllowDeletionPending()
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  cancelAccountDeletion(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AccountDeletionProofDto,
  ) {
    return this.auth.cancelAccountDeletion(user.id, dto);
  }

  @Post('account-deletion/cancel-by-credentials')
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  cancelAccountDeletionByCredentials(@Body() dto: AccountDeletionRecoveryDto) {
    return this.auth.cancelAccountDeletionByCredentials(dto);
  }

  @Get('appeal-me')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @UseGuards(JwtAuthGuard)
  @AllowSuspended()
  appealMe(@CurrentUser() user: AuthenticatedUser) {
    return this.auth.getUser(user.id, user.role, true);
  }

  @Get('me')
  @AllowDeletionPending()
  @UseGuards(JwtAuthGuard)
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.auth.getUser(user.id, user.role, false, true);
  }

  @Post('activate-role')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  activateRole(@CurrentUser() user: AuthenticatedUser, @Body() dto: ActivateRoleDto) {
    if (!user.sessionId) throw new UnauthorizedException('برای تغییر نقش، دوباره وارد حساب شوید.');
    return this.auth.activateRole(user.id, user.sessionId, dto.role, dto.fullName);
  }

  private setRefreshCookie(response: Response, token: string): void {
    response.cookie(REFRESH_COOKIE, token, {
      ...this.cookieOptions(),
      maxAge: this.auth.getRefreshTokenTtlMs(),
    });
  }

  private cookieOptions() {
    return {
      httpOnly: true,
      secure: process.env.COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production',
      sameSite: 'strict' as const,
      path: '/api/v1/auth',
      domain: process.env.COOKIE_DOMAIN || undefined,
    };
  }
}
