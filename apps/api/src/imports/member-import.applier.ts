import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ImportResultDto } from '@shiftswap/shared';
import { AuditService } from '../audit/audit.service';
import { withAfterCommit } from '../common/after-commit';
import { DomainError } from '../common/domain-error';
import { lockMembersAndAdmins, lockOpenInvitesOf } from '../members/admin-locks';
import {
  lockEmail,
  MembersService,
  type AfterCommit,
  type ImportMarks,
} from '../members/members.service';
import { PrismaService } from '../prisma/prisma.service';
import { shareLockSkills } from '../skills/skill-locks';
import type { OrgContext } from '../tenancy/org-context.decorator';
import {
  busyError,
  IMPORT_TX_TIMEOUT_MS,
  isExternalIdRace,
  isTxConflict,
  isTxStartTimeout,
  isTxTimeout,
  retryBackoffMs,
  sleep,
  tooLargeToApply,
} from './apply-retry';
import type { CsvRow } from './csv-reader';
import {
  MemberImportPlanner,
  type Db,
  type MemberOp,
  type MemberPlan,
} from './member-import.planner';

const MAX_ATTEMPTS = 3;
const CSV = { source: 'CSV' } as const;

/** What a plan needs locked before it may be written. */
interface LockSet {
  emails: string[];
  membershipIds: string[];
  /** All ACTIVE admins too: some update changes an access level. */
  admins: boolean;
  skillIds: string[];
}

/**
 * Thrown inside the transaction when the re-plan needs a lock the first plan did not take.
 * `lockAdmins`: the re-plan failed with LAST_ADMIN on an admin set read without the admin
 * locks; the retry must lock the admins so that the answer is final.
 */
class LocksChanged extends Error {
  constructor(readonly lockAdmins = false) {
    super('locks changed');
  }
}

type UpdateOp = Extract<MemberOp, { kind: 'update' }>;

/**
 * Applies a member CSV (SDD §22) in ONE transaction: plan, lock in the global order (advisory
 * email locks -> open invites -> memberships (+ active admins) -> skills), re-plan on the
 * transaction client under those locks, then write. Any row error writes nothing (422
 * IMPORT_INVALID). Invite mails go out after commit.
 */
@Injectable()
export class MemberImportApplier {
  private readonly logger = new Logger(MemberImportApplier.name);

  constructor(
    @Inject(IMPORT_TX_TIMEOUT_MS) private readonly timeoutMs: number,
    private readonly prisma: PrismaService,
    private readonly planner: MemberImportPlanner,
    private readonly members: MembersService,
    private readonly audit: AuditService,
  ) {}

  async apply(
    org: OrgContext,
    rows: CsvRow[],
    listSeparator: ';' | '|',
    appOrigin?: string,
  ): Promise<ImportResultDto> {
    let lockAdmins = false;
    for (let attempt = 1; ; attempt++) {
      try {
        const plan = await withAfterCommit(
          this.prisma,
          (tx, after) => this.applyInTx(tx, after, org, rows, listSeparator, appOrigin, lockAdmins),
          { timeout: this.timeoutMs },
        );
        this.logger.log({ orgId: org.orgId, ...plan.counts }, 'member import applied');
        return { dryRun: false, counts: plan.counts, errors: [], warnings: plan.warnings };
      } catch (e) {
        // Past the timeout the transaction rolled back; a retry would time out again.
        if (isTxTimeout(e)) throw tooLargeToApply();
        // Retry when the data moved under us; the rolled-back attempt wrote and sent nothing.
        if (e instanceof LocksChanged && e.lockAdmins) lockAdmins = true;
        if (!(e instanceof LocksChanged) && !isExternalIdRace(e) && !isTxConflict(e)) throw e;
        if (attempt >= MAX_ATTEMPTS) {
          // No pooled connection for the transaction: the server is busy, nobody changed data.
          if (isTxStartTimeout(e)) throw busyError();
          throw new DomainError('VERSION_CONFLICT', 'Members were changed by someone else');
        }
        await sleep(retryBackoffMs(attempt));
      }
    }
  }

  private async applyInTx(
    tx: Db,
    after: AfterCommit,
    org: OrgContext,
    rows: CsvRow[],
    listSeparator: ';' | '|',
    appOrigin: string | undefined,
    lockAdmins: boolean,
  ): Promise<MemberPlan> {
    const first = await this.planner.plan(tx, org, rows, listSeparator);
    const want = needs(first);
    const locked = await this.lock(tx, org.orgId, lockAdmins ? { ...want, admins: true } : want);
    const plan = await this.planner.plan(tx, org, rows, listSeparator);
    if (plan.errors.length > 0) {
      // The admin set was read without the admin locks (the first plan had no level change), so
      // a LAST_ADMIN here may be stale: retry once with the admins locked; then it is final.
      if (!locked.admins && plan.errors.some((e) => e.code === 'LAST_ADMIN')) {
        throw new LocksChanged(true);
      }
      throw new DomainError('IMPORT_INVALID', 'The file cannot be imported', { rows: plan.errors });
    }
    if (!covers(locked, needs(plan))) throw new LocksChanged();

    // Mails are collected here and sent by ONE post-commit job that is not awaited, so a large
    // file's invites never hold the response. A rolled-back attempt never queues that job.
    const mails: Array<() => Promise<void>> = [];
    const queue: AfterCommit = (job) => void mails.push(job);
    const invites = plan.ops.some(
      (o) => (o.kind === 'create' && o.data.email) || (o.kind === 'update' && o.setEmail),
    );
    // One org read per apply instead of one per invite.
    const orgRow = invites
      ? await tx.organization.findUniqueOrThrow({
          where: { id: org.orgId },
          select: { name: true, timezone: true },
        })
      : undefined;
    const marks = { ...CSV, orgRow };

    for (const op of writeOrder(plan.ops)) {
      if (op.kind === 'create') {
        const { data } = op;
        await this.members.createInTx(
          tx,
          queue,
          org,
          { ...data, appOrigin },
          { ...marks, externalId: data.externalId },
        );
      } else if (op.kind === 'update') {
        await this.update(tx, queue, org, op, appOrigin, marks);
      }
    }
    if (mails.length > 0) after(async () => void this.sendInBackground(org.orgId, mails));
    return plan;
  }

  private async sendInBackground(orgId: string, mails: Array<() => Promise<void>>) {
    for (const send of mails) {
      try {
        await send();
      } catch (err) {
        // Name only: never the address or the content.
        this.logger.warn({ orgId, error: err instanceof Error ? err.name : 'unknown' });
      }
    }
  }

  /** Global lock order; never inverted. Returns what was actually locked. */
  private async lock(tx: Db, orgId: string, want: LockSet): Promise<LockSet> {
    const emails = [...new Set(want.emails)].sort();
    for (const email of emails) await lockEmail(tx, orgId, email);
    await lockOpenInvitesOf(tx, orgId, want.membershipIds);
    await lockMembersAndAdmins(tx, orgId, want.membershipIds, want.admins);
    // A skill deleted meanwhile is simply not locked; the re-plan reports UNKNOWN_SKILL.
    await shareLockSkills(tx, orgId, want.skillIds);
    return { ...want, emails };
  }

  /** Replaces name, skills and limit (and the level unless the cell was empty). */
  private async update(
    tx: Db,
    after: AfterCommit,
    org: OrgContext,
    op: UpdateOp,
    appOrigin: string | undefined,
    marks: ImportMarks,
  ): Promise<void> {
    const { data, membershipId, setEmail } = op;
    const updated = await tx.membership.update({
      where: { id: membershipId },
      data: {
        displayName: data.displayName,
        weeklyLimitMin: data.weeklyLimitMin,
        ...(data.accessLevel ? { accessLevel: data.accessLevel } : {}),
        ...(setEmail ? { email: setEmail } : {}),
        skills: {
          deleteMany: {},
          create: data.skillIds.map((skillId) => ({ skillId })),
        },
      },
      include: { skills: { select: { skillId: true } } },
    });
    await this.audit.record(tx, {
      orgId: org.orgId,
      actorMembershipId: org.membershipId,
      action: 'member.updated',
      entityType: 'membership',
      entityId: membershipId,
      // Field name only for the email: audit rows never hold addresses.
      ...(setEmail ? { after: { fields: ['email'] } } : {}),
      metadata: {
        accessLevel: updated.accessLevel,
        skillIds: updated.skills.map((s) => s.skillId),
        weeklyLimitMin: updated.weeklyLimitMin,
        ...CSV,
      },
    });
    if (setEmail) {
      await this.members.issueInvite(tx, after, org, membershipId, setEmail, appOrigin, marks);
    }
  }
}

/**
 * Creates sorted by external_id (rows without one last, in file order), then the rest in file
 * order. Two imports creating the same new ids then insert them in the same order, so they
 * queue on the unique index instead of deadlocking.
 */
function writeOrder(ops: MemberOp[]): MemberOp[] {
  const key = (o: MemberOp) => (o.kind === 'create' ? o.data.externalId : null);
  const keyed = ops.filter((o) => key(o) !== null);
  keyed.sort((a, b) => (key(a)! < key(b)! ? -1 : key(a)! > key(b)! ? 1 : 0));
  return [...keyed, ...ops.filter((o) => key(o) === null)];
}

/** The locks a plan's writes need. */
function needs(plan: MemberPlan): LockSet {
  const updates = plan.ops.filter((o): o is UpdateOp => o.kind === 'update');
  const writes = plan.ops.filter((o) => o.kind !== 'unchanged');
  return {
    emails: [
      ...plan.ops.flatMap((o) => (o.kind === 'create' && o.data.email ? [o.data.email] : [])),
      ...updates.flatMap((o) => (o.setEmail ? [o.setEmail] : [])),
    ],
    membershipIds: [...new Set(updates.map((o) => o.membershipId))].sort(),
    admins: updates.some((o) => o.levelChanged),
    skillIds: [...new Set(writes.flatMap((o) => o.data.skillIds))],
  };
}

function covers(locked: LockSet, want: LockSet): boolean {
  const has = (held: string[], need: string[]) => need.every((x) => held.includes(x));
  return (
    has(locked.emails, want.emails) &&
    has(locked.membershipIds, want.membershipIds) &&
    (locked.admins || !want.admins) &&
    has(locked.skillIds, want.skillIds)
  );
}
