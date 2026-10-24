import { Body, Controller, Headers, HttpCode, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  MEMBER_CSV_COLUMNS,
  SHIFT_CSV_COLUMNS,
  type ImportResultDto,
  type ImportRowError,
} from '@shiftswap/shared';
import { SessionGuard } from '../auth/session.guard';
import { DomainError } from '../common/domain-error';
import { ClientIpThrottlerGuard } from '../invites/client-ip-throttler.guard';
import { PrismaService } from '../prisma/prisma.service';
import { MinAccess } from '../tenancy/min-access.decorator';
import { Org, type OrgContext } from '../tenancy/org-context.decorator';
import { OrgGuard } from '../tenancy/org.guard';
import { readCsv } from './csv-reader';
import { IMPORT_BODY_TOO_LARGE, type ImportUploadRequest } from './import-body';
import { MemberImportApplier } from './member-import.applier';
import { MemberImportPlanner } from './member-import.planner';
import { ShiftImportApplier } from './shift-import.applier';
import { ShiftImportPlanner } from './shift-import.planner';

/** `dryRun` is exactly `true` or `false`; absent means a dry run. */
export function parseDryRun(value: unknown): boolean {
  if (value === undefined || value === 'true') return true;
  if (value === 'false') return false;
  throw new DomainError('VALIDATION_FAILED', 'Request validation failed', {
    issues: [{ path: 'dryRun', message: 'Use true or false' }],
  });
}

/** The raw CSV text; the size guard runs here so auth and access checks answer first. */
export function csvBody(req: ImportUploadRequest, body: unknown): string {
  if (req[IMPORT_BODY_TOO_LARGE]) {
    const row: ImportRowError = {
      row: 0,
      column: null,
      code: 'FILE_TOO_LARGE',
      message: 'The file is larger than 1 MB.',
    };
    throw new DomainError('IMPORT_INVALID', 'The file cannot be imported', { rows: [row] });
  }
  if (typeof body !== 'string') {
    throw new DomainError('VALIDATION_FAILED', 'Send the file as text/csv', {
      issues: [{ path: 'body', message: 'Send the CSV text with Content-Type text/csv' }],
    });
  }
  return body;
}

const byRow = (errors: ImportRowError[]) => [...errors].sort((a, b) => a.row - b.row);

/** CSV imports (SDD §22). Throttled per client IP after the auth guards (SDD §26). */
@Controller('orgs/:orgId/imports')
@UseGuards(SessionGuard, OrgGuard, ClientIpThrottlerGuard)
@Throttle({ default: { limit: 10, ttl: 60_000 } })
@MinAccess('MANAGER')
export class ImportsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly members: MemberImportPlanner,
    private readonly memberApplier: MemberImportApplier,
    private readonly shifts: ShiftImportPlanner,
    private readonly shiftApplier: ShiftImportApplier,
  ) {}

  @Post('members')
  @HttpCode(200)
  async importMembers(
    @Org() org: OrgContext,
    @Req() req: ImportUploadRequest,
    @Body() body: unknown,
    @Query('dryRun') dryRunParam?: unknown,
    @Headers('x-app-origin') appOrigin?: string,
  ): Promise<ImportResultDto> {
    const dryRun = parseDryRun(dryRunParam);
    const csv = readCsv(csvBody(req, body), MEMBER_CSV_COLUMNS);
    const plan = await this.members.plan(this.prisma, org, csv.rows, csv.listSeparator);
    const errors = byRow([...csv.errors, ...plan.errors]);
    if (!dryRun) {
      if (errors.length > 0) {
        throw new DomainError('IMPORT_INVALID', 'The file cannot be imported', { rows: errors });
      }
      // One locked transaction that re-plans under its locks; `inviteLink` vets the origin.
      return this.memberApplier.apply(org, csv.rows, csv.listSeparator, appOrigin);
    }
    return { dryRun: true, counts: plan.counts, errors, warnings: plan.warnings };
  }

  @Post('shifts')
  @HttpCode(200)
  async importShifts(
    @Org() org: OrgContext,
    @Req() req: ImportUploadRequest,
    @Body() body: unknown,
    @Query('dryRun') dryRunParam?: unknown,
  ): Promise<ImportResultDto> {
    const dryRun = parseDryRun(dryRunParam);
    const csv = readCsv(csvBody(req, body), SHIFT_CSV_COLUMNS);
    const plan = await this.shifts.plan(this.prisma, org, csv.rows, csv.listSeparator);
    const errors = byRow([...csv.errors, ...plan.errors]);
    if (!dryRun) {
      if (errors.length > 0) {
        throw new DomainError('IMPORT_INVALID', 'The file cannot be imported', { rows: errors });
      }
      // One locked transaction that re-plans under its locks.
      return this.shiftApplier.apply(org, csv.rows, csv.listSeparator);
    }
    return { dryRun: true, counts: plan.counts, errors, warnings: plan.warnings };
  }
}
