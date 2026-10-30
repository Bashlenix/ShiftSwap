import { Injectable, Logger } from '@nestjs/common';
import type { NotificationPayload } from '@shiftswap/shared';
import { MailService, type SendResult } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { AppOriginRegistry } from './app-origin';
import { buildNotificationMail } from './notification-mail';
import { namesFor, resolveNames } from './notification-names';

/**
 * Sends the emails for committed notification rows (the `notifications` table is the outbox).
 * At most once: rows are marked dispatched in their own short transaction BEFORE sending, so
 * overlapping dispatchers never send a row twice and a failed send is never retried (SDD §23).
 * While the mail circuit is open nothing is claimed, and rows claimed but not yet tried when it
 * opens are released, so an SMTP outage delays those emails instead of losing them.
 */
@Injectable()
export class NotificationMailer {
  private readonly logger = new Logger(NotificationMailer.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly origins: AppOriginRegistry,
  ) {}

  /** Returns the number of emails MailService.send tried (sent or failed, not refused). */
  async dispatchPending(limit = 100): Promise<number> {
    if (!this.mail.canSend()) return 0;
    const ids = await this.claim(limit);
    if (ids.length === 0) return 0;

    const rows = await this.prisma.notification.findMany({
      where: { id: { in: ids } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: {
        recipient: {
          select: { status: true, user: { select: { email: true, deletedAt: true } } },
        },
        organization: { select: { name: true, timezone: true } },
      },
    });

    // Names are read at send time (current displayName; "Deleted user" after deletion), with one
    // org-scoped query per organisation in the batch.
    const byOrg = new Map<string, NotificationPayload[]>();
    for (const row of rows) {
      const list = byOrg.get(row.organizationId) ?? [];
      list.push(row.payload as NotificationPayload);
      byOrg.set(row.organizationId, list);
    }
    const names = new Map<string, Map<string, string>>();
    for (const [orgId, payloads] of byOrg) {
      try {
        names.set(orgId, await resolveNames(this.prisma, orgId, payloads));
      } catch (err) {
        // The rows are already claimed (at most once): send them with the generic copy rather
        // than lose them. IDs and the error code/name only in the log, never its message.
        const e = err as { code?: unknown; name?: unknown } | null;
        this.logger.warn({ orgId, error: String(e?.code ?? e?.name ?? 'unknown') });
        names.set(orgId, new Map());
      }
    }

    const baseUrl = this.origins.baseUrl();
    let sent = 0;
    for (const [i, row] of rows.entries()) {
      const user = row.recipient.user;
      // Recipient gone since the row was written: skip; the row stays marked dispatched.
      if (row.recipient.status !== 'ACTIVE' || !user || user.deletedAt) continue;
      let result: SendResult;
      // One bad row (e.g. a malformed payload) must not cost the rest of the batch its emails.
      try {
        result = await this.mail.send(
          buildNotificationMail({
            to: user.email,
            orgName: row.organization.name,
            timeZone: row.organization.timezone,
            orgId: row.organizationId,
            baseUrl,
            type: row.type,
            payload: row.payload as NotificationPayload,
            names: namesFor(row.payload as NotificationPayload, names.get(row.organizationId)!),
            recipientMembershipId: row.recipientMembershipId,
          }),
        );
      } catch {
        // IDs only: never the address or the error message (it may contain either).
        this.logger.warn({ kind: row.type, recipientMembershipId: row.recipientMembershipId });
        continue;
      }
      if (result === 'refused') {
        await this.release(rows.slice(i).map((r) => r.id));
        break;
      }
      sent++;
    }
    return sent;
  }

  /**
   * Hands never-tried rows back to the outbox; they were not sent, so this is no retry. If the
   * update fails the rows stay marked dispatched and their emails are lost (at most once).
   */
  private async release(ids: string[]): Promise<void> {
    try {
      await this.prisma.$executeRaw`
        UPDATE "notifications" SET email_dispatched_at = NULL WHERE id = ANY(${ids}::text[])`;
      this.logger.warn({ released: ids.length, reason: 'circuit-open' });
    } catch (err) {
      const e = err as { code?: unknown; name?: unknown } | null;
      this.logger.warn({
        notReleased: ids,
        reason: 'circuit-open',
        error: String(e?.code ?? e?.name ?? 'unknown'),
      });
    }
  }

  /**
   * Claims up to `limit` pending rows and marks them dispatched, then commits. SKIP LOCKED lets a
   * concurrent dispatcher take the next rows instead of waiting. Locks notification rows only
   * (outside the invites → offers → shifts → memberships → skills order).
   */
  private claim(limit: number): Promise<string[]> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "notifications" WHERE email_dispatched_at IS NULL AND type <> 'MEMBER_DEACTIVATED'
         ORDER BY created_at, id LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
      const ids = rows.map((r) => r.id);
      if (ids.length === 0) return ids;
      await tx.$executeRaw`
        UPDATE "notifications" SET email_dispatched_at = now() WHERE id = ANY(${ids}::text[])`;
      return ids;
    });
  }
}
