import {
  formatShiftTime,
  notificationPath,
  notificationText,
  type NotificationNames,
  type NotificationPayload,
  type NotificationType,
} from '@shiftswap/shared';
import { renderEmail } from '../mail/email-layout';
import type { MailMessage } from '../mail/mail.service';

/** A subject is one header line: control characters (CR/LF, tabs…) become a single space. */
const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f]+/g, ' ');

export function buildNotificationMail(args: {
  to: string;
  orgName: string;
  timeZone: string;
  orgId: string;
  baseUrl: string;
  type: NotificationType;
  payload: NotificationPayload;
  /** Display names resolved at send time (`namesFor`); a missing name gives the fallback copy. */
  names: NotificationNames;
  recipientMembershipId: string;
}): MailMessage {
  const n = { type: args.type, payload: args.payload, names: args.names };
  const text = notificationText(n, args.timeZone);
  const subject = oneLine(`${args.orgName}: ${text.replace(/\.$/, '')}`);
  const { shiftStartAt, shiftEndAt } = args.payload ?? {};
  const shift =
    shiftStartAt && shiftEndAt
      ? [`Shift: ${formatShiftTime(shiftStartAt, shiftEndAt, args.timeZone)} (${args.orgName})`]
      : [];
  const { html, text: plain } = renderEmail({
    title: subject,
    preheader: text,
    heading: text,
    paragraphs: shift,
    cta: { label: 'Open ShiftSwap', url: args.baseUrl + notificationPath(args.orgId, n) },
    footer: `You get this email because you are a member of ${args.orgName} on ShiftSwap.`,
  });
  return {
    to: args.to,
    subject,
    text: plain,
    html,
    kind: args.type,
    recipientMembershipId: args.recipientMembershipId,
  };
}
