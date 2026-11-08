import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  proposeTradeSchema,
  tradeVersionSchema,
  type ProposeTradeInput,
  type TradeDto,
  type TradeOptionDto,
  type TradeReviewDto,
  type TradeVersionInput,
} from '@shiftswap/shared';
import type { Response } from 'express';
import { SessionGuard } from '../auth/session.guard';
import { DomainError } from '../common/domain-error';
import { ZodBody } from '../common/zod-body.pipe';
import { Org, type OrgContext } from '../tenancy/org-context.decorator';
import { MinAccess } from '../tenancy/min-access.decorator';
import { OrgGuard } from '../tenancy/org.guard';
import { TradeApprovalService } from './trade-approval.service';
import { TradesService, type TradeScope } from './trades.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCOPES: readonly TradeScope[] = ['mine', 'review'];

/** Unknown / malformed trade ids look like any other missing trade. */
function uuidOrNotFound(id: string): string {
  if (!UUID.test(id)) throw new DomainError('NOT_FOUND', 'Not found');
  return id;
}

@Controller('orgs/:orgId/trades')
@UseGuards(SessionGuard, OrgGuard)
export class TradesController {
  constructor(
    private readonly trades: TradesService,
    private readonly approval: TradeApprovalService,
  ) {}

  /** `review` is MANAGER-only; the service answers 403 so the route stays open to `mine`. */
  @Get()
  list(
    @Org() org: OrgContext,
    @Query('scope') scope?: string,
  ): Promise<TradeDto[] | TradeReviewDto[]> {
    if (!SCOPES.includes(scope as TradeScope)) {
      throw new DomainError('VALIDATION_FAILED', 'Request validation failed', {
        issues: [{ path: 'scope', message: `Must be one of ${SCOPES.join(', ')}` }],
      });
    }
    return scope === 'review' ? this.trades.review(org) : this.trades.list(org);
  }

  /** Suggested exchanges for the caller's own shift. Declared before `:tradeId`. */
  @Get('options')
  options(@Org() org: OrgContext, @Query('shiftId') shiftId?: string): Promise<TradeOptionDto[]> {
    if (shiftId === undefined) {
      throw new DomainError('VALIDATION_FAILED', 'Request validation failed', {
        issues: [{ path: 'shiftId', message: 'Required' }],
      });
    }
    return this.trades.options(org, uuidOrNotFound(shiftId));
  }

  /** 201 for a new trade, 200 when the same pair is already active (idempotent replay). */
  @Post()
  async propose(
    @Org() org: OrgContext,
    @Body(ZodBody(proposeTradeSchema)) body: ProposeTradeInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TradeDto> {
    const { trade, created } = await this.trades.propose(org, body);
    res.status(created ? 201 : 200);
    return trade;
  }

  @Get(':tradeId')
  get(@Org() org: OrgContext, @Param('tradeId') id: string): Promise<TradeDto> {
    return this.trades.get(org, uuidOrNotFound(id));
  }

  @Post(':tradeId/accept')
  @HttpCode(200)
  accept(
    @Org() org: OrgContext,
    @Param('tradeId') id: string,
    @Body(ZodBody(tradeVersionSchema)) body: TradeVersionInput,
  ): Promise<TradeDto> {
    return this.trades.accept(org, uuidOrNotFound(id), body.version);
  }

  @Post(':tradeId/decline')
  @HttpCode(200)
  decline(
    @Org() org: OrgContext,
    @Param('tradeId') id: string,
    @Body(ZodBody(tradeVersionSchema)) body: TradeVersionInput,
  ): Promise<TradeDto> {
    return this.trades.decline(org, uuidOrNotFound(id), body.version);
  }

  @Post(':tradeId/cancel')
  @HttpCode(200)
  cancel(
    @Org() org: OrgContext,
    @Param('tradeId') id: string,
    @Body(ZodBody(tradeVersionSchema)) body: TradeVersionInput,
  ): Promise<TradeDto> {
    return this.trades.cancel(org, uuidOrNotFound(id), body.version);
  }

  @Post(':tradeId/approve')
  @MinAccess('MANAGER')
  @HttpCode(200)
  approve(
    @Org() org: OrgContext,
    @Param('tradeId') id: string,
    @Body(ZodBody(tradeVersionSchema)) body: TradeVersionInput,
  ): Promise<TradeDto> {
    return this.approval.approve(org, uuidOrNotFound(id), body.version);
  }

  @Post(':tradeId/reject')
  @MinAccess('MANAGER')
  @HttpCode(200)
  reject(
    @Org() org: OrgContext,
    @Param('tradeId') id: string,
    @Body(ZodBody(tradeVersionSchema)) body: TradeVersionInput,
  ): Promise<TradeDto> {
    return this.approval.reject(org, uuidOrNotFound(id), body.version);
  }
}
