import { Body, Controller, Get, HttpCode, Patch, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  createOrgSchema,
  orgSettingsSchema,
  type CreateOrgInput,
  type OrgDto,
  type OrgSettingsInput,
} from '@shiftswap/shared';
import { CurrentUser } from '../auth/current-user.decorator';
import { SessionGuard, type AuthUser } from '../auth/session.guard';
import { ZodBody } from '../common/zod-body.pipe';
import { ClientIpThrottlerGuard } from '../invites/client-ip-throttler.guard';
import { MinAccess } from '../tenancy/min-access.decorator';
import { Org, type OrgContext } from '../tenancy/org-context.decorator';
import { OrgGuard } from '../tenancy/org.guard';
import { OrgsService } from './orgs.service';

@Controller('orgs')
export class OrgsController {
  constructor(private readonly orgs: OrgsService) {}

  /**
   * Not org-scoped: any signed-in user may start a new organisation. Throttled per client
   * IP after the session check (SDD §26): an hour window, since real users create few orgs.
   */
  @Post()
  @HttpCode(201)
  @UseGuards(SessionGuard, ClientIpThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 3_600_000 } })
  create(
    @CurrentUser() user: AuthUser,
    @Body(ZodBody(createOrgSchema)) body: CreateOrgInput,
  ): Promise<OrgDto> {
    return this.orgs.create(user, body);
  }

  @Get(':orgId')
  @UseGuards(SessionGuard, OrgGuard)
  @MinAccess('EMPLOYEE')
  get(@Org() org: OrgContext): Promise<OrgDto> {
    return this.orgs.get(org.orgId);
  }

  @Patch(':orgId')
  @UseGuards(SessionGuard, OrgGuard)
  @MinAccess('ADMIN')
  update(
    @Org() org: OrgContext,
    @Body(ZodBody(orgSettingsSchema)) body: OrgSettingsInput,
  ): Promise<OrgDto> {
    return this.orgs.update(org, body);
  }
}
