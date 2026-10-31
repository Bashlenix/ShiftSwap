import type { ShiftDto } from '@shiftswap/shared';
import { localToInstant } from '../../lib/format';
import { localParts } from './week';

export interface MovePatch {
  startAt?: string;
  endAt?: string;
  assignedMembershipId?: string | null;
}

/**
 * The PATCH fields that move `shift` to `day` (`YYYY-MM-DD`) and `assignee` (null = unassigned).
 * Keeps the wall-clock start time and the length; only sends what changes. `null` = nothing moves.
 */
export function movePatch(
  shift: ShiftDto,
  day: string,
  assignee: string | null,
  timeZone: string,
): MovePatch | null {
  const patch: MovePatch = {};
  const start = localParts(shift.startAt, timeZone);
  if (start.date !== day) {
    const startAt = localToInstant(`${day}T${start.time}`, timeZone);
    const length = Date.parse(shift.endAt) - Date.parse(shift.startAt);
    patch.startAt = startAt;
    patch.endAt = new Date(Date.parse(startAt) + length).toISOString();
  }
  if (assignee !== shift.assignedMembershipId) patch.assignedMembershipId = assignee;
  return Object.keys(patch).length > 0 ? patch : null;
}
