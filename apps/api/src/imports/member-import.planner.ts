import { Injectable } from '@nestjs/common';
import {
  createMemberSchema,
  type AccessLevel,
  type ImportCounts,
  type ImportRowError,
  type ImportWarning,
} from '@shiftswap/shared';
import type { Prisma } from '../generated/prisma/client';
import type { OrgContext } from '../tenancy/org-context.decorator';
import { unescapeCell, type CsvRow } from './csv-reader';

/** PrismaService outside a transaction, or the interactive transaction client in apply. */
export type Db = Prisma.TransactionClient;

/** Resolved values of one valid row. */
export interface MemberData {
  displayName: string;
  /** Lowercased; null when the cell is empty. */
  email: string | null;
  /** Unique skill ids of this org. */
  skillIds: string[];
  /** null = org default. */
  weeklyLimitMin: number | null;
  /** On update, null = keep the stored level (empty cell). On create never null. */
  accessLevel: AccessLevel | null;
  /** external_id to store on create; null for an empty cell or a `shiftswap:` reference. */
  externalId: string | null;
}

export type MemberOp =
  | { kind: 'create'; line: number; data: MemberData & { accessLevel: AccessLevel } }
  /**
   * `setEmail`: the member has no email and no login; set it and issue an invite.
   * `levelChanged`: the planned access level differs from the stored one (needs the admin locks).
   */
  | {
      kind: 'update';
      line: number;
      membershipId: string;
      data: MemberData;
      levelChanged: boolean;
      setEmail?: string;
    }
  | { kind: 'unchanged'; line: number; membershipId: string };

export interface MemberPlan {
  ops: MemberOp[];
  errors: ImportRowError[];
  warnings: ImportWarning[];
  counts: ImportCounts;
}

const LEVELS: readonly AccessLevel[] = ['EMPLOYEE', 'MANAGER', 'ADMIN'];
const REF = /^shiftswap:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const HOURS = /^\d{1,2}([.,]\d)?$/;
const emailSchema = createMemberSchema.shape.email;

type Parsed = {
  line: number;
  externalId: string;
  displayName: string;
  email: string | null;
  skillNames: string[];
  weeklyLimitMin: number | null;
  accessLevel: AccessLevel | null;
};

/**
 * Validates member rows against the org (SDD §22) without writing. Reads are batched: one query
 * per kind (skills, matched members, email owners, active admins, same-name members) per file.
 * Re-run inside the apply transaction after the locks are taken.
 */
@Injectable()
export class MemberImportPlanner {
  async plan(
    db: Db,
    org: OrgContext,
    rows: CsvRow[],
    listSeparator: ';' | '|',
  ): Promise<MemberPlan> {
    const errors: ImportRowError[] = [];
    const warnings: ImportWarning[] = [];
    const badLines = new Set<number>();
    const err = (
      row: number,
      column: string | null,
      code: ImportRowError['code'],
      message: string,
    ) => {
      errors.push({ row, column, code, message });
      badLines.add(row);
    };

    // 1. Per-row format checks (no DB).
    const parsed: Parsed[] = [];
    for (const { line, values } of rows) {
      const cell = (c: string) => unescapeCell((values[c] ?? '').trim());
      const externalId = cell('external_id');
      const displayName = cell('display_name');
      if (displayName === '') err(line, 'display_name', 'REQUIRED', 'Enter a name.');
      else if (displayName.length > 80)
        err(line, 'display_name', 'TOO_LONG', 'Use at most 80 characters.');

      let email: string | null = null;
      const rawEmail = cell('email');
      if (rawEmail !== '') {
        const r = emailSchema.safeParse(rawEmail);
        if (r.success && r.data) email = r.data;
        else err(line, 'email', 'INVALID_FORMAT', 'Enter a valid email address.');
      }

      const skillNames = [
        ...new Map(
          cell('skills')
            .split(listSeparator)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => [s.toLowerCase(), s] as const),
        ).values(),
      ];

      let weeklyLimitMin: number | null = null;
      const hours = cell('weekly_limit_hours');
      if (hours !== '') {
        const h = HOURS.test(hours) ? Number(hours.replace(',', '.')) : NaN;
        if (Number.isFinite(h) && h >= 1 && h <= 80) weeklyLimitMin = Math.round(h * 60);
        else {
          err(
            line,
            'weekly_limit_hours',
            'INVALID_FORMAT',
            'Use 1 to 80 hours with at most one decimal.',
          );
        }
      }

      let accessLevel: AccessLevel | null = null;
      const level = cell('access_level').toUpperCase();
      if (level !== '') {
        if ((LEVELS as readonly string[]).includes(level)) accessLevel = level as AccessLevel;
        else err(line, 'access_level', 'INVALID_FORMAT', 'Use EMPLOYEE, MANAGER or ADMIN.');
      }

      const ref = REF.exec(externalId);
      if (externalId.startsWith('shiftswap:') && !ref) {
        err(line, 'external_id', 'INVALID_FORMAT', 'Use shiftswap:<id> as exported.');
      }
      parsed.push({
        line,
        externalId,
        displayName,
        email,
        skillNames,
        weeklyLimitMin,
        accessLevel,
      });
    }

    // 2. Batched reads.
    const refIds = [
      ...new Set(parsed.map((p) => REF.exec(p.externalId)?.[1].toLowerCase()).filter(isStr)),
    ];
    const extIds = [
      ...new Set(
        parsed.map((p) => p.externalId).filter((e) => e !== '' && !e.startsWith('shiftswap:')),
      ),
    ];
    const emails = [...new Set(parsed.map((p) => p.email).filter(isStr))];
    const skillNames = [
      ...new Set(parsed.flatMap((p) => p.skillNames.map((s) => s.toLowerCase()))),
    ];
    const newNames = [
      ...new Set(
        parsed.filter((p) => p.externalId === '' && p.displayName !== '').map((p) => p.displayName),
      ),
    ];

    const [skills, matched, emailOwners, admins, sameName] = await Promise.all([
      skillNames.length
        ? db.skill.findMany({
            where: { organizationId: org.orgId, name: { in: skillNames, mode: 'insensitive' } },
            select: { id: true, name: true },
          })
        : [],
      refIds.length || extIds.length
        ? db.membership.findMany({
            where: {
              organizationId: org.orgId,
              OR: [
                ...(refIds.length ? [{ id: { in: refIds } }] : []),
                ...(extIds.length ? [{ externalId: { in: extIds } }] : []),
              ],
            },
            include: {
              skills: { select: { skillId: true } },
              user: { select: { email: true } },
            },
          })
        : [],
      emails.length
        ? db.membership.findMany({
            where: {
              organizationId: org.orgId,
              OR: [
                { email: { in: emails, mode: 'insensitive' } },
                { user: { email: { in: emails, mode: 'insensitive' } } },
              ],
            },
            select: { id: true, email: true, user: { select: { email: true } } },
          })
        : [],
      db.membership.findMany({
        where: { organizationId: org.orgId, accessLevel: 'ADMIN', status: 'ACTIVE' },
        select: { id: true },
      }),
      newNames.length
        ? db.membership.findMany({
            where: {
              organizationId: org.orgId,
              status: 'ACTIVE',
              displayName: { in: newNames, mode: 'insensitive' },
            },
            select: { displayName: true },
          })
        : [],
    ]);

    const skillByName = new Map(skills.map((s) => [s.name.toLowerCase(), s.id]));
    const byId = new Map(matched.map((m) => [m.id, m]));
    const byExt = new Map(matched.filter((m) => m.externalId).map((m) => [m.externalId!, m]));
    /** lowercased email -> membership ids that own it (membership or login email). */
    const owners = new Map<string, Set<string>>();
    for (const o of emailOwners) {
      for (const e of [o.email, o.user?.email]) {
        if (!e) continue;
        const k = e.toLowerCase();
        if (!owners.has(k)) owners.set(k, new Set());
        owners.get(k)!.add(o.id);
      }
    }
    const takenNames = new Set(sameName.map((m) => m.displayName.toLowerCase()));
    // The admin set after all rows. LAST_ADMIN is checked once at the end, so the row order in
    // the file does not matter (demote A and promote C passes either way).
    const adminSet = new Set(admins.map((a) => a.id));
    let lastDemotionLine = 0;

    // 3. Row rules against the org and the rest of the file.
    const ops: MemberOp[] = [];
    const seenKeys = new Set<string>();
    const seenEmails = new Set<string>();
    for (const p of parsed) {
      const { line } = p;
      const ok = () => !badLines.has(line);

      const ref = REF.exec(p.externalId)?.[1].toLowerCase();
      const target = ref ? byId.get(ref) : p.externalId ? byExt.get(p.externalId) : undefined;
      if (ref && !target) {
        err(line, 'external_id', 'INVALID_FORMAT', 'No member of this organization has this id.');
      }
      const key = target ? `m:${target.id}` : p.externalId ? `x:${p.externalId}` : null;
      if (key && seenKeys.has(key)) {
        err(line, 'external_id', 'DUPLICATE_IN_FILE', 'This member appears earlier in the file.');
      }
      if (key) seenKeys.add(key);
      if (p.email) {
        if (seenEmails.has(p.email)) {
          err(
            line,
            'email',
            'DUPLICATE_IN_FILE',
            'This email address appears earlier in the file.',
          );
        }
        seenEmails.add(p.email);
      }

      const unknown = p.skillNames.filter((s) => !skillByName.has(s.toLowerCase()));
      if (unknown.length) {
        err(line, 'skills', 'UNKNOWN_SKILL', `Unknown skill: ${unknown.join(', ')}.`);
      }
      const skillIds = p.skillNames.map((s) => skillByName.get(s.toLowerCase())).filter(isStr);

      const emailTakenBy = (exceptId?: string) =>
        p.email !== null && [...(owners.get(p.email) ?? [])].some((id) => id !== exceptId);

      if (!target) {
        // Create.
        const level = p.accessLevel ?? 'EMPLOYEE';
        if (level === 'ADMIN' && org.accessLevel !== 'ADMIN') {
          err(line, 'access_level', 'ACCESS_LEVEL_FORBIDDEN', 'Only an admin can import an admin.');
        }
        if (emailTakenBy()) {
          err(line, 'email', 'EMAIL_TAKEN', 'This email address belongs to another member.');
        }
        if (p.externalId === '' && takenNames.has(p.displayName.toLowerCase())) {
          warnings.push({
            row: line,
            code: 'POSSIBLE_DUPLICATE',
            message: 'An active member already has this name.',
          });
        }
        if (ok()) {
          if (level === 'ADMIN') adminSet.add(`new:${line}`);
          ops.push({
            kind: 'create',
            line,
            data: {
              ...toData(p, skillIds),
              accessLevel: level,
              externalId: ref ? null : p.externalId || null,
            },
          });
        }
        continue;
      }

      // Update.
      if (target.status === 'DEACTIVATED') {
        err(
          line,
          null,
          'MEMBER_DEACTIVATED',
          'This person was deactivated — reactivate them first.',
        );
        continue;
      }
      let setEmail: string | undefined;
      if (p.email) {
        const stored = [target.email, target.user?.email].filter(isStr).map((e) => e.toLowerCase());
        if (stored.length > 0 || target.userId !== null) {
          if (!stored.includes(p.email)) {
            err(
              line,
              'email',
              'EMAIL_CHANGE_NOT_ALLOWED',
              'The email address of this member cannot be changed.',
            );
          }
        } else if (emailTakenBy(target.id)) {
          err(line, 'email', 'EMAIL_TAKEN', 'This email address belongs to another member.');
        } else {
          setEmail = p.email;
        }
      }
      const level = p.accessLevel ?? target.accessLevel;
      if (level !== target.accessLevel) {
        // Any access-level change needs an ADMIN actor (SDD §5, same as PATCH members).
        if (org.accessLevel !== 'ADMIN') {
          err(
            line,
            'access_level',
            'ACCESS_LEVEL_FORBIDDEN',
            'Only an admin can change access levels.',
          );
        } else if (target.accessLevel === 'ADMIN') {
          // Demotion: the member is an active admin (status checked above).
          if (ok()) {
            adminSet.delete(target.id);
            lastDemotionLine = line;
          }
        } else if (level === 'ADMIN' && ok()) {
          adminSet.add(target.id);
        }
      }
      if (!ok()) continue;

      const stored = new Set(target.skills.map((s) => s.skillId));
      const unchanged =
        setEmail === undefined &&
        p.displayName === target.displayName &&
        level === target.accessLevel &&
        p.weeklyLimitMin === target.weeklyLimitMin &&
        skillIds.length === stored.size &&
        skillIds.every((id) => stored.has(id));
      if (unchanged) {
        ops.push({ kind: 'unchanged', line, membershipId: target.id });
      } else {
        ops.push({
          kind: 'update',
          line,
          membershipId: target.id,
          data: { ...toData(p, skillIds), externalId: null },
          levelChanged: level !== target.accessLevel,
          ...(setEmail ? { setEmail } : {}),
        });
      }
    }

    // An empty final set means every admin was demoted; the last demotion emptied it.
    if (adminSet.size === 0 && lastDemotionLine > 0) {
      err(lastDemotionLine, 'access_level', 'LAST_ADMIN', 'The last admin cannot be demoted.');
      const at = ops.findIndex((o) => o.line === lastDemotionLine);
      if (at >= 0) ops.splice(at, 1);
    }

    errors.sort((a, b) => a.row - b.row);
    return {
      ops,
      errors,
      warnings,
      counts: {
        create: ops.filter((o) => o.kind === 'create').length,
        update: ops.filter((o) => o.kind === 'update').length,
        unchanged: ops.filter((o) => o.kind === 'unchanged').length,
      },
    };
  }
}

function isStr(v: string | null | undefined): v is string {
  return typeof v === 'string';
}

function toData(p: Parsed, skillIds: string[]): MemberData {
  return {
    displayName: p.displayName,
    email: p.email,
    skillIds,
    weeklyLimitMin: p.weeklyLimitMin,
    accessLevel: p.accessLevel,
    externalId: null,
  };
}
