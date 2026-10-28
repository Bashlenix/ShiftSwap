import { buildInviteMail } from './invite-mail';

const args = {
  to: 'ina@example.com',
  orgName: 'Café Lindenhof',
  link: 'http://localhost:5173/invites/abc_DEF-123',
  expiresAt: new Date('2026-11-01T12:00:00Z'),
  timeZone: 'Europe/Berlin',
  membershipId: 'm9',
};

describe('buildInviteMail', () => {
  it('keeps the subject and addressing', () => {
    const mail = buildInviteMail(args);
    expect(mail.subject).toBe("You're invited to Café Lindenhof on ShiftSwap");
    expect(mail.to).toBe('ina@example.com');
    expect(mail.kind).toBe('INVITE');
    expect(mail.recipientMembershipId).toBe('m9');
  });

  it('uses the branded layout with heading, CTA and expiry', () => {
    const { html } = buildInviteMail(args);
    expect(html).toContain('<html lang="en"');
    expect(html).toMatch(/<h1[^>]*>Join Café Lindenhof on ShiftSwap<\/h1>/);
    expect(html).toContain('You have been invited to join Café Lindenhof.');
    expect(html).toContain('This link expires on 1 Nov 2026.');
    expect(html).toMatch(
      /<a href="http:\/\/localhost:5173\/invites\/abc_DEF-123"[^>]*>Accept the invitation<\/a>/,
    );
    expect(html).toContain('If you did not expect this invitation, you can ignore this email.');
    expect(html).toContain('<title>You&#39;re invited to Café Lindenhof on ShiftSwap</title>');
  });

  it('carries the full message and link in the plain-text part', () => {
    expect(buildInviteMail(args).text).toBe(
      [
        'Join Café Lindenhof on ShiftSwap',
        '',
        'You have been invited to join Café Lindenhof.',
        '',
        'This link expires on 1 Nov 2026.',
        '',
        'Accept the invitation: http://localhost:5173/invites/abc_DEF-123',
        '',
        'If you did not expect this invitation, you can ignore this email.',
      ].join('\n'),
    );
  });

  it('escapes the organisation name in the HTML', () => {
    const { html } = buildInviteMail({ ...args, orgName: '<img src=x onerror=alert(1)>' });
    expect(html).not.toMatch(/<img/i);
    expect(html).toContain('Join &lt;img src=x onerror=alert(1)&gt; on ShiftSwap');
  });
});
