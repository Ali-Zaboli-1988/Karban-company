import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, type AuthenticatedUser } from '../auth/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { CreateTicketMessageDto } from './dto/create-ticket-message.dto.js';
import { UpdateTicketStatusDto } from './dto/update-ticket-status.dto.js';
import { SupportService } from './support.service.js';

@Controller('admin/support/tickets')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin', 'support')
export class SupportAdminController {
  constructor(private readonly support: SupportService) {}

  @Get()
  listQueue(@CurrentUser() user: AuthenticatedUser) {
    return this.support.listQueue(user.id, user.role === 'admin' ? 'admin' : 'support');
  }

  @Get(':id/messages')
  messages(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.support.getMessagesForStaff(user.id, user.role === 'admin' ? 'admin' : 'support', id);
  }

  @Post(':id/claim')
  claim(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Req() request: Request) {
    return this.support.claimTicket(user.id, user.role === 'admin' ? 'admin' : 'support', id, request.ip);
  }

  @Post(':id/messages')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  reply(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: CreateTicketMessageDto,
    @Req() request: Request,
  ) {
    return this.support.replyAsStaff(user.id, user.role === 'admin' ? 'admin' : 'support', id, dto, request.ip);
  }

  @Patch(':id')
  updateStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateTicketStatusDto,
    @Req() request: Request,
  ) {
    return this.support.updateStatus(user.id, user.role === 'admin' ? 'admin' : 'support', id, dto.status, request.ip);
  }
}
