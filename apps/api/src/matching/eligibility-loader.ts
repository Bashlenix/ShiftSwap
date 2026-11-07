import { Injectable } from '@nestjs/common';
import type { PreferenceEntry } from '@shiftswap/shared';
import { Prisma, type PrismaClient } from '../generated/prisma/client';
import type { OrgContext } from '../tenancy/org-context.decorator';
import { preferenceForShift } from './preference';
import type { Preference } from './ranking';
import { durationMin, weekWindow } from './time';
import type { EligibilityContext, Interval, TargetShift } from './types';

const DAY_MS = 24 * 60 * 60 * 1000;
const SWAP_HISTORY_MS = 30 * DAY_MS;

export interface LoadedCandidate {
  ctx: EligibilityContext;
  swapsLast30Days: number;
  weeklyMinutes: number;
  preference: Preference;
  /** Stored weekly preference rows, so callers can run preferenceForShift for shifts other than the target. */
  preferences: PreferenceEntry[];
}

interface MemberRow {
  id: string;
  userId: string | null;
  status: 'ACTIVE' | 'DEACTIVATED';
  weeklyLimitMin: number | null;
  skillIds: string[];
  preferences: PreferenceEntry[];
}

type Db = PrismaClient | Prisma.TransactionClient;

interface ShiftLike {
  id: string;
  startAt: Date;
  endAt: Date;
  assignedMembershipId: string | null;
  skills: { skillId: string }[];
}

@Injectable()
export class EligibilityLoader {
  static toTargetShift(row: ShiftLike): TargetShift {
    return {
      id: row.id,
      startAt: row.startAt,
      endAt: row.endAt,
      requiredSkillIds: row.skills.map((s) => s.skillId),
      assignedMembershipId: row.assignedMembershipId,
    };
  }

  toTargetShift(row: ShiftLike): TargetShift {
    return EligibilityLoader.toTargetShift(row);
  }

  /**
   * Everything checkEligibility and ranking need, for many members, in exactly 4 queries.
   * Omitted `membershipIds` = all ACTIVE memberships of the org.
   * `opts.window` = "the shifts I will check fall in this interval". Existing shifts and
   * unavailability are loaded from min(default from, weekStart(window.start) - 1 day) to
   * max(default to, weekEnd(window.end) + 1 day), so the target's week and every week the window
   * touches (plus 1 day each side, for rest/daily rules) are always covered; callers need no padding.
   * weeklyMinutes and preference stay scoped to the target shift.
   */
  async load(
    db: Db,
    org: OrgContext,
    shift: TargetShift,
    membershipIds?: string[],
    opts?: { window?: Interval },
  ): Promise<Map<string, LoadedCandidate>> {
    const week = weekWindow(shift.startAt, org.timezone);
    let from = new Date(week.startAt.getTime() - DAY_MS);
    let to = new Date(week.endAt.getTime() + DAY_MS);
    if (opts?.window) {
      const wFrom = weekWindow(opts.window.startAt, org.timezone).startAt.getTime() - DAY_MS;
      const wTo = weekWindow(opts.window.endAt, org.timezone).endAt.getTime() + DAY_MS;
      from = new Date(Math.min(from.getTime(), wFrom));
      to = new Date(Math.max(to.getTime(), wTo));
    }
    const since = new Date(Date.now() - SWAP_HISTORY_MS);
    // One raw query: Prisma's include would add a second query for skills (the join strategy
    // needs a schema preview feature), and the "4 queries" budget is part of the contract.
    const scope = membershipIds
      ? Prisma.sql`m.id = ANY(${membershipIds})`
      : Prisma.sql`m.status = 'ACTIVE'`;
    const members = await db.$queryRaw<MemberRow[]>(Prisma.sql`
      SELECT m.id, m.user_id AS "userId", m.status::text AS status,
             m.weekly_limit_min AS "weeklyLimitMin",
             COALESCE(array_agg(ms.skill_id) FILTER (WHERE ms.skill_id IS NOT NULL), '{}') AS "skillIds",
             COALESCE((SELECT json_agg(json_build_object('weekday', p.weekday, 'slot', p.slot, 'value', p.value))
                       FROM preferences p WHERE p.membership_id = m.id), '[]') AS "preferences"
      FROM memberships m
      LEFT JOIN membership_skills ms ON ms.membership_id = m.id
      WHERE m.organization_id = ${org.orgId} AND ${scope}
      GROUP BY m.id`);
    const ids = members.map((m) => m.id);

    const [shifts, unavailability, swaps] = await Promise.all([
      db.shift.findMany({
        where: {
          organizationId: org.orgId,
          deletedAt: null,
          assignedMembershipId: { in: ids },
          startAt: { lt: to },
          endAt: { gt: from },
        },
        select: { id: true, startAt: true, endAt: true, assignedMembershipId: true },
      }),
      db.unavailability.findMany({
        where: {
          organizationId: org.orgId,
          membershipId: { in: ids },
          startAt: { lt: to },
          endAt: { gt: from },
        },
        select: { membershipId: true, startAt: true, endAt: true },
      }),
      db.acceptance.groupBy({
        by: ['membershipId'],
        where: {
          organizationId: org.orgId,
          membershipId: { in: ids },
          status: 'SELECTED',
          updatedAt: { gte: since },
        },
        _count: { _all: true },
      }),
    ]);

    const shiftsBy = new Map<string, { id: string; startAt: Date; endAt: Date }[]>();
    for (const s of shifts) {
      const list = shiftsBy.get(s.assignedMembershipId!) ?? [];
      list.push({ id: s.id, startAt: s.startAt, endAt: s.endAt });
      shiftsBy.set(s.assignedMembershipId!, list);
    }
    const unavBy = new Map<string, { startAt: Date; endAt: Date }[]>();
    for (const u of unavailability) {
      const list = unavBy.get(u.membershipId) ?? [];
      list.push({ startAt: u.startAt, endAt: u.endAt });
      unavBy.set(u.membershipId, list);
    }
    const swapsBy = new Map(swaps.map((r) => [r.membershipId, r._count._all]));

    const result = new Map<string, LoadedCandidate>();
    for (const m of members) {
      const candidateShifts = shiftsBy.get(m.id) ?? [];
      const weeklyMinutes = candidateShifts
        .filter((s) => s.id !== shift.id && s.startAt >= week.startAt && s.startAt < week.endAt)
        .reduce((sum, s) => sum + durationMin(s), 0);
      result.set(m.id, {
        ctx: {
          org: org.policy,
          candidate: {
            id: m.id,
            status: m.status,
            hasLogin: m.userId !== null,
            skillIds: m.skillIds,
            weeklyLimitMin: m.weeklyLimitMin,
          },
          candidateShifts,
          unavailability: unavBy.get(m.id) ?? [],
        },
        swapsLast30Days: swapsBy.get(m.id) ?? 0,
        weeklyMinutes,
        preference: preferenceForShift(m.preferences, shift, org.timezone),
        preferences: m.preferences,
      });
    }
    return result;
  }
}
