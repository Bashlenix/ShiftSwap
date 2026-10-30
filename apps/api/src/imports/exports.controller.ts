import { Controller, Get, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { SessionGuard } from '../auth/session.guard';
import { MinAccess } from '../tenancy/min-access.decorator';
import { Org, type OrgContext } from '../tenancy/org-context.decorator';
import { OrgGuard } from '../tenancy/org.guard';
import { parseExportRange, ShiftExporter } from './shift-export';

/** CSV exports (SDD §22). Not throttled: SDD §26 limits invites, imports and org signup. */
@Controller('orgs/:orgId/exports')
@UseGuards(SessionGuard, OrgGuard)
@MinAccess('MANAGER')
export class ExportsController {
  constructor(private readonly shifts: ShiftExporter) {}

  @Get('shifts')
  async exportShifts(
    @Org() org: OrgContext,
    @Res({ passthrough: true }) res: Response,
    @Query('from') from?: unknown,
    @Query('to') to?: unknown,
  ): Promise<string> {
    const range = parseExportRange(from, to);
    const text = await this.shifts.csv(org, range);
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="shifts-${range.from}-to-${range.to}.csv"`,
    });
    return text;
  }
}
