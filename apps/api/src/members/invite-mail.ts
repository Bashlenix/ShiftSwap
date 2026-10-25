import { renderEmail } from '../mail/email-layout';
import type { MailMessage } from '../mail/mail.service';

/** "31 Oct 2026" in the organisation's time zone. */
export function formatExpiry(expiresAt: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).formatToParts(expiresAt);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get('day')} ${get('month')} ${get('year')}`;
}

export function buildInviteMail(args: {
  to: string;
  orgName: string;
  link: string;
  expiresAt: Date;
  timeZone: string;
  membershipId: string;
}): MailMessage {
  const expiry = formatExpiry(args.expiresAt, args.timeZone);
  const subject = `You're invited to ${args.orgName} on ShiftSwap`;
  const { html, text } = renderEmail({
    title: subject,
    preheader: `You have been invited to join ${args.orgName} on ShiftSwap.`,
    heading: `Join ${args.orgName} on ShiftSwap`,
    // The expiry sits before the button: the layout has one CTA after all paragraphs.
    paragraphs: [
      `You have been invited to join ${args.orgName}.`,
      `This link expires on ${expiry}.`,
    ],
    cta: { label: 'Accept the invitation', url: args.link },
    footer: 'If you did not expect this invitation, you can ignore this email.',
  });
  return {
    to: args.to,
    subject,
    text,
    html,
    kind: 'INVITE',
    recipientMembershipId: args.membershipId,
  };
}
