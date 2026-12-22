import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, type AuthenticatedUser } from '../auth/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CreateTicketDto } from './dto/create-ticket.dto.js';
import { CreateTicketMessageDto } from './dto/create-ticket-message.dto.js';
import { SupportService } from './support.service.js';

@Controller('support/tickets')
@UseGuards(JwtAuthGuard)
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Post()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateTicketDto, @Req() request: Request) {
    return this.support.create(user.id, dto, request.ip);
  }

  @Get('me')
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.support.mine(user.id);
  }

  @Get(':id/messages')
  messages(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.support.getMessagesForOwner(user.id, id);
  }

  @Post(':id/messages')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  reply(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: CreateTicketMessageDto,
    @Req() request: Request,
  ) {
    return this.support.replyAsCustomer(user.id, id, dto, request.ip);
  }
}
