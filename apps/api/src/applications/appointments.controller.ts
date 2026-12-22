import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, type AuthenticatedUser } from '../auth/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { AppointmentsService } from './appointments.service.js';
import { CreateAppointmentDto } from './dto/create-appointment.dto.js';
import { RespondAppointmentDto } from './dto/respond-appointment.dto.js';

@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
export class AppointmentsController {
  constructor(private readonly appointments: AppointmentsService) {}

  @Get('appointments/me')
  @Roles('candidate')
  listForCandidate(@CurrentUser() user: AuthenticatedUser) {
    return this.appointments.listForCandidate(user.id);
  }

  @Get('employer/appointments')
  @Roles('employer')
  listForEmployer(@CurrentUser() user: AuthenticatedUser) {
    return this.appointments.listForEmployer(user.id);
  }

  @Post('employer/applications/:applicationId/appointments')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Roles('employer')
  createProposal(
    @CurrentUser() user: AuthenticatedUser,
    @Param('applicationId', new ParseUUIDPipe({ version: '4' })) applicationId: string,
    @Body() dto: CreateAppointmentDto,
  ) {
    return this.appointments.createProposal(user.id, applicationId, dto);
  }

  @Patch('appointments/:id/respond')
  @Roles('candidate')
  respond(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: RespondAppointmentDto,
  ) {
    return this.appointments.respond(user.id, id, dto);
  }

  @Patch('appointments/:id/cancel')
  @Roles('candidate')
  cancelByCandidate(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.appointments.cancelByCandidate(user.id, id);
  }

  @Patch('employer/appointments/:id/cancel')
  @Roles('employer')
  cancel(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.appointments.cancel(user.id, id);
  }

  @Patch('employer/appointments/:id/complete')
  @Roles('employer')
  complete(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.appointments.complete(user.id, id);
  }
}
