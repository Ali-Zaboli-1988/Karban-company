import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser, type AuthenticatedUser } from '../auth/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { CreateCategoryDto } from './dto/create-category.dto.js';
import { CreateSkillDto } from './dto/create-skill.dto.js';
import { UpdateCategoryDto } from './dto/update-category.dto.js';
import { UpdateSkillDto } from './dto/update-skill.dto.js';
import { TaxonomyAdminService } from './taxonomy-admin.service.js';

@Controller('admin/taxonomy')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin')
export class AdminTaxonomyController {
  constructor(private readonly taxonomy: TaxonomyAdminService) {}

  @Get('categories')
  listCategories() { return this.taxonomy.listCategories(); }

  @Post('categories')
  createCategory(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateCategoryDto, @Req() request: Request) {
    return this.taxonomy.createCategory(user.id, dto, request.ip);
  }

  @Patch('categories/:id')
  updateCategory(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateCategoryDto,
    @Req() request: Request,
  ) {
    return this.taxonomy.updateCategory(user.id, id, dto, request.ip);
  }

  @Get('skills')
  listSkills() { return this.taxonomy.listSkills(); }

  @Post('skills')
  createSkill(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateSkillDto, @Req() request: Request) {
    return this.taxonomy.createSkill(user.id, dto, request.ip);
  }

  @Patch('skills/:id')
  updateSkill(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateSkillDto,
    @Req() request: Request,
  ) {
    return this.taxonomy.updateSkill(user.id, id, dto, request.ip);
  }
}
