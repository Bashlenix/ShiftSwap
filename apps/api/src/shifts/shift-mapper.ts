import type { AccessLevel, RuleCode, ShiftDto } from '@shiftswap/shared';
import type { Prisma, Shift } from '../generated/prisma/client';

/** Shift + required skills + id of its OPEN offer (at most one, partial unique index). */
export const SHIFT_INCLUDE = {
  skills: { select: { skillId: true } },
  offers: { where: { status: 'OPEN' as const }, select: { id: true } },
} satisfies Prisma.ShiftInclude;

export type ShiftRow = Shift & {
  skills: { skillId: string }[];
  offers?: { id: string }[];
};

/** The opt-in counts only while the marker is still the assignee. */
export function isOpenToExchange(s: {
  assignedMembershipId: string | null;
  exchangeOpenByMembershipId: string | null;
}): boolean {
  return s.assignedMembershipId !== null && s.exchangeOpenByMembershipId === s.assignedMembershipId;
}

/** Who reads a shift DTO: decides whether the exchange opt-in is shown. */
export interface ShiftViewer {
  membershipId: string;
  accessLevel: AccessLevel;
}

/**
 * The opt-in is private: shown only to the shift's assignee and to managers/admins. Everyone
 * else reads `false`; employees see it only as a match label in `/trades/options`.
 */
function visibleOpenToExchange(row: ShiftRow, viewer: ShiftViewer): boolean {
  const mayView =
    viewer.accessLevel !== 'EMPLOYEE' || row.assignedMembershipId === viewer.membershipId;
  return mayView && isOpenToExchange(row);
}

export function toShiftDto(row: ShiftRow, viewer: ShiftViewer): ShiftDto {
  return {
    id: row.id,
    startAt: row.startAt.toISOString(),
    endAt: row.endAt.toISOString(),
    requiredSkillIds: row.skills.map((s) => s.skillId).sort(),
    assignedMembershipId: row.assignedMembershipId,
    location: row.location,
    notes: row.notes,
    version: row.version,
    openOfferId: row.offers?.[0]?.id ?? null,
    openToExchange: visibleOpenToExchange(row, viewer),
  };
}

/** The fields an audit snapshot needs. */
export type AuditableShift = Pick<
  ShiftRow,
  'startAt' | 'endAt' | 'assignedMembershipId' | 'skills'
>;

/** Audit snapshot: IDs and scheduling fields only. */
export function toAuditSnapshot(row: AuditableShift) {
  return {
    startAt: row.startAt.toISOString(),
    endAt: row.endAt.toISOString(),
    assignedMembershipId: row.assignedMembershipId,
    requiredSkillIds: row.skills.map((s) => s.skillId).sort(),
  };
}

export type Warnings = RuleCode[];
