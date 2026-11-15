import { buildNotificationMail } from './notification-mail';

const HOSTILE = '<img src=x onerror=alert(1)>';

const base = {
  to: 'a@example.com',
  orgName: 'Café Lindenhof',
  timeZone: 'Europe/Berlin',
  orgId: 'o1',
  baseUrl: 'http://localhost:5173',
  type: 'OFFER_APPROVED' as const,
  payload: {
    role: 'selected' as const,
    shiftStartAt: '2026-11-06T17:00:00Z',
    shiftEndAt: '2026-11-06T22:00:00Z',
  },
  names: {},
  recipientMembershipId: 'm1',
};

const accepted = {
  ...base,
  type: 'ACCEPTANCE_RECEIVED' as const,
  payload: {
    role: 'owner' as const,
    offerId: 'off1',
    actorMembershipId: 'm2',
    shiftStartAt: '2026-11-06T17:00:00Z',
    shiftEndAt: '2026-11-06T22:00:00Z',
  },
  names: { actor: 'Lukas Wolf' },
};

describe('buildNotificationMail', () => {
  it('builds subject and text with the deep link (fallback copy without names)', () => {
    const mail = buildNotificationMail(base);
    expect(mail.subject).toBe('Café Lindenhof: You got the shift Fri 6 Nov, 18:00–23:00');
    expect(mail.text).toContain('Open ShiftSwap: http://localhost:5173/orgs/o1/me/shifts');
    expect(mail.text).toContain(
      'You get this email because you are a member of Café Lindenhof on ShiftSwap.',
    );
    expect(mail.html).toMatch(
      /<a href="http:\/\/localhost:5173\/orgs\/o1\/me\/shifts"[^>]*>Open ShiftSwap<\/a>/,
    );
  });

  it('uses the named copy for subject, heading and preheader', () => {
    const mail = buildNotificationMail(accepted);
    expect(mail.subject).toBe(
      'Café Lindenhof: Lukas Wolf accepted your offer for Fri 6 Nov, 18:00–23:00',
    );
    expect(mail.html).toMatch(
      /<h1[^>]*>Lukas Wolf accepted your offer for Fri 6 Nov, 18:00–23:00\.<\/h1>/,
    );
    expect(mail.html).toMatch(
      /<div style="display:none;[^"]*">Lukas Wolf accepted your offer for Fri 6 Nov, 18:00–23:00\./,
    );
    expect(mail.html).toContain(`<title>${'Café Lindenhof: Lukas Wolf accepted your offer'}`);
  });

  it('carries the full message in the plain-text part', () => {
    const mail = buildNotificationMail(accepted);
    expect(mail.text).toBe(
      [
        'Lukas Wolf accepted your offer for Fri 6 Nov, 18:00–23:00.',
        '',
        'Shift: Fri 6 Nov, 18:00–23:00 (Café Lindenhof)',
        '',
        'Open ShiftSwap: http://localhost:5173/orgs/o1/me/requests',
        '',
        'You get this email because you are a member of Café Lindenhof on ShiftSwap.',
      ].join('\n'),
    );
    expect(mail.html).toContain('Shift: Fri 6 Nov, 18:00–23:00 (Café Lindenhof)');
  });

  it('links an outcome the recipient follows as a request to My requests', () => {
    const mail = buildNotificationMail({
      ...base,
      payload: { ...base.payload, role: 'notSelected' as const },
    });
    expect(mail.text).toContain('Open ShiftSwap: http://localhost:5173/orgs/o1/me/requests');
    expect(mail.html).toMatch(
      /<a href="http:\/\/localhost:5173\/orgs\/o1\/me\/requests"[^>]*>Open ShiftSwap<\/a>/,
    );
  });

  it('escapes a hostile name in the HTML (heading, title, preheader) and keeps the subject one plain line', () => {
    const mail = buildNotificationMail({ ...accepted, names: { actor: HOSTILE } });
    expect(mail.html).not.toContain(HOSTILE);
    expect(mail.html).not.toMatch(/<img/i);
    // Heading, preheader and <title>.
    expect(mail.html.match(/&lt;img src=x onerror=alert\(1\)&gt;/g)).toHaveLength(3);
    // The subject is a plain-text header: the name shows literally, never as markup.
    expect(mail.subject).toBe(
      `Café Lindenhof: ${HOSTILE} accepted your offer for Fri 6 Nov, 18:00–23:00`,
    );
  });

  it('never lets a name break the subject header onto a new line', () => {
    const mail = buildNotificationMail({ ...accepted, names: { actor: 'Eve\r\nBcc: x@y.z' } });
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.subject).toBe(
      'Café Lindenhof: Eve Bcc: x@y.z accepted your offer for Fri 6 Nov, 18:00–23:00',
    );
  });

  it('escapes the organisation name in the HTML', () => {
    const mail = buildNotificationMail({ ...base, orgName: '<b>X</b>' });
    expect(mail.html).toContain('&lt;b&gt;X&lt;/b&gt;');
    expect(mail.html).not.toContain('<b>X</b>');
  });

  it('uses the notification type as kind', () => {
    const mail = buildNotificationMail(base);
    expect(mail.kind).toBe('OFFER_APPROVED');
    expect(mail.recipientMembershipId).toBe('m1');
    expect(mail.to).toBe('a@example.com');
  });
});
