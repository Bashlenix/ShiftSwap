import type {
  NotificationDto,
  NotificationNames,
  NotificationPayload,
  NotificationType,
} from './notifications';
import { describe, expect, it } from 'vitest';
import { notificationText } from './notification-text';

const T = 'Sat 24 Oct, 10:00–18:00';
const NAMES: Required<NotificationNames> = {
  actor: 'Lukas Wolf',
  owner: 'Mia Berg',
  selected: 'Tom Klein',
  subject: 'Anna Roth',
  initiator: 'Mia Berg',
  counterparty: 'Tom Klein',
};
const n = (
  type: NotificationType,
  role?: string,
  names: NotificationNames = {},
  extra: Partial<NotificationPayload> = {},
): NotificationDto => ({
  id: 'n1',
  type,
  names,
  readAt: null,
  createdAt: '2026-10-20T10:00:00Z',
  payload: {
    shiftStartAt: '2026-10-24T08:00:00Z',
    shiftEndAt: '2026-10-24T16:00:00Z',
    ...(role ? { role: role as never } : {}),
    ...extra,
  },
});
const text = (
  type: NotificationType,
  role?: string,
  names: NotificationNames = {},
  extra: Partial<NotificationPayload> = {},
) => notificationText(n(type, role, names, extra), 'Europe/Berlin');

// [type, role, extra payload, named text, fallback text]
type Row = [NotificationType, string, Partial<NotificationPayload>, string, string];
const ROWS: Row[] = [
  [
    'OFFER_CREATED',
    'eligible',
    { kind: 'GIVE_AWAY' },
    `Mia Berg is offering their shift ${T}.`,
    `New shift available: ${T}.`,
  ],
  [
    'OFFER_CREATED',
    'eligible',
    { kind: 'OPEN_SHIFT' },
    `New open shift: ${T}.`,
    `New open shift: ${T}.`,
  ],
  [
    'OFFER_CREATED',
    'manager',
    {},
    `Mia Berg offered their shift ${T}.`,
    `A shift was offered: ${T}.`,
  ],
  [
    'ACCEPTANCE_RECEIVED',
    'owner',
    {},
    `Lukas Wolf accepted your offer for ${T}.`,
    `Someone accepted your offer for ${T}.`,
  ],
  [
    'ACCEPTANCE_RECEIVED',
    'manager',
    {},
    `Lukas Wolf accepted Mia Berg's offer for ${T}.`,
    `Someone accepted the offer for ${T}.`,
  ],
  [
    'OFFER_APPROVED',
    'selected',
    {},
    `Lukas Wolf approved you for Mia Berg's shift ${T}.`,
    `You got the shift ${T}.`,
  ],
  [
    'OFFER_APPROVED',
    'owner',
    {},
    `Lukas Wolf approved Tom Klein to take your shift ${T}.`,
    `Your offer for ${T} was approved.`,
  ],
  [
    'OFFER_APPROVED',
    'notSelected',
    {},
    `Mia Berg's shift ${T} went to Tom Klein.`,
    `The shift ${T} went to someone else.`,
  ],
  [
    'OFFER_REJECTED',
    'owner',
    {},
    `Lukas Wolf rejected your offer for ${T}. You keep the shift.`,
    `Your offer for ${T} was rejected.`,
  ],
  [
    'OFFER_REJECTED',
    'candidate',
    {},
    `Lukas Wolf rejected Mia Berg's offer for ${T}.`,
    `The offer for ${T} was rejected.`,
  ],
  [
    'OFFER_EXPIRED',
    'owner',
    {},
    `Your offer for ${T} expired. You keep the shift.`,
    `Your offer for ${T} expired. You keep the shift.`,
  ],
  [
    'OFFER_EXPIRED',
    'manager',
    { kind: 'GIVE_AWAY' },
    `Mia Berg's offer for ${T} expired without a taker.`,
    `The offer for ${T} expired.`,
  ],
  [
    'OFFER_EXPIRED',
    'manager',
    { kind: 'OPEN_SHIFT' },
    `The open shift ${T} expired unfilled.`,
    `The open shift ${T} expired unfilled.`,
  ],
  [
    'ACCEPTANCE_INVALIDATED',
    'candidate',
    { reason: 'OWNER_DEACTIVATED' },
    `Mia Berg's offer for ${T} was cancelled. Look under Find extra shifts if you still want it.`,
    `The offer for ${T} was cancelled. Look under Find extra shifts if you still want it.`,
  ],
  [
    'ACCEPTANCE_INVALIDATED',
    'candidate',
    {},
    `Mia Berg's shift ${T} changed. Ask for this shift again if you still want it.`,
    `The shift ${T} changed. Ask for this shift again if you still want it.`,
  ],
  [
    'OPEN_SHIFT_FILLED',
    'manager',
    {},
    `Lukas Wolf took the open shift ${T}.`,
    `The open shift ${T} was filled.`,
  ],
  [
    'OPEN_SHIFT_FILLED',
    'selected',
    {},
    `You took the open shift ${T}.`,
    `You took the open shift ${T}.`,
  ],
  [
    'MEMBER_DEACTIVATED',
    'manager',
    {},
    `Lukas Wolf deactivated Anna Roth. Their future shifts were reposted as open shifts.`,
    `A member was deactivated. Their future shifts were reposted as open shifts.`,
  ],
];

describe('notificationText', () => {
  it.each(ROWS)('%s / %s %j: named', (type, role, extra, named) => {
    expect(text(type, role, NAMES, extra)).toBe(named);
  });

  it.each(ROWS)('%s / %s %j: fallback without names', (type, role, extra, _named, fallback) => {
    expect(text(type, role, {}, extra)).toBe(fallback);
  });

  it('uses the whole fallback when only some names are known (never mixes forms)', () => {
    expect(text('OFFER_APPROVED', 'notSelected', { selected: 'Tom Klein' })).toBe(
      `The shift ${T} went to someone else.`,
    );
    expect(text('OFFER_APPROVED', 'owner', { actor: 'Lukas Wolf' })).toBe(
      `Your offer for ${T} was approved.`,
    );
    expect(text('OFFER_APPROVED', 'selected', { owner: 'Mia Berg' })).toBe(
      `You got the shift ${T}.`,
    );
  });

  it('MEMBER_DEACTIVATED works without a shift time', () => {
    const note = { type: 'MEMBER_DEACTIVATED' as const, payload: {}, names: NAMES };
    expect(notificationText(note, 'UTC')).toBe(
      'Lukas Wolf deactivated Anna Roth. Their future shifts were reposted as open shifts.',
    );
  });

  it('MEMBER_DEACTIVATED self-deletion uses the account-deletion copy, named or not', () => {
    const self = { actorMembershipId: 'm1', subjectMembershipId: 'm1' };
    const expected =
      'A member deleted their account. Their future shifts were reposted as open shifts.';
    expect(text('MEMBER_DEACTIVATED', 'manager', NAMES, self)).toBe(expected);
    expect(text('MEMBER_DEACTIVATED', 'manager', {}, self)).toBe(expected);
    const other = { actorMembershipId: 'm2', subjectMembershipId: 'm1' };
    expect(text('MEMBER_DEACTIVATED', 'manager', NAMES, other)).toBe(
      'Lukas Wolf deactivated Anna Roth. Their future shifts were reposted as open shifts.',
    );
  });

  it('ACCEPTANCE_INVALIDATED RECHECK_FAILED says the member can no longer take the shift', () => {
    const extra = { reason: 'RECHECK_FAILED' as const };
    expect(text('ACCEPTANCE_INVALIDATED', 'candidate', NAMES, extra)).toBe(
      `You can no longer take Mia Berg's shift ${T}.`,
    );
    expect(text('ACCEPTANCE_INVALIDATED', 'candidate', {}, extra)).toBe(
      `You can no longer take the shift ${T}.`,
    );
  });

  it('never crashes on unknown combinations or missing times', () => {
    expect(text('OFFER_CREATED', 'owner')).toBe('You have a new notification.');
    expect(text('OFFER_APPROVED')).toBe('You have a new notification.');
    expect(text('SOMETHING_NEW' as NotificationType, 'x')).toBe('You have a new notification.');
    expect(
      notificationText({ ...n('OFFER_EXPIRED', 'owner'), payload: { role: 'owner' } }, 'UTC'),
    ).toBe('You have a new notification.');
  });

  it('works when names is omitted entirely', () => {
    expect(
      notificationText(
        { type: 'OFFER_CREATED', payload: n('OFFER_CREATED', 'manager').payload },
        'Europe/Berlin',
      ),
    ).toBe(`A shift was offered: ${T}.`);
  });

  describe('trades', () => {
    const FB = 'You have a new notification.';
    const G = 'Sun 25 Oct, 10:00–18:00';
    const trade = {
      incomingShiftStartAt: '2026-10-25T09:00:00Z',
      incomingShiftEndAt: '2026-10-25T17:00:00Z',
    };
    it('names the proposer to the counterparty, with both shifts', () => {
      expect(text('TRADE_PROPOSED', 'counterparty', NAMES, trade)).toBe(
        `Mia Berg asks to exchange your shift ${T} for ${G}.`,
      );
      expect(text('TRADE_PROPOSED', 'counterparty', {}, trade)).toBe(
        `A colleague asks to exchange your shift ${T} for ${G}.`,
      );
    });
    it('tells both people the outcome and that they keep their shift on failure', () => {
      expect(text('TRADE_APPROVED', 'initiator', NAMES, trade)).toBe(
        `Exchange approved: you now work ${G} instead of ${T}.`,
      );
      expect(text('TRADE_REJECTED', 'counterparty', NAMES, trade)).toContain(
        'You keep your shift.',
      );
      expect(text('TRADE_INVALIDATED', 'initiator', NAMES, trade)).toContain(
        'You keep your shift.',
      );
      expect(text('TRADE_CANCELLED', 'counterparty', NAMES, trade)).toBe(
        `Mia Berg withdrew the exchange of your shift ${T} for ${G}. You keep your shift.`,
      );
    });
    it('asks managers to review an agreed exchange', () => {
      expect(text('TRADE_ACCEPTED', 'manager', NAMES, trade)).toBe(
        `Mia Berg and Tom Klein want to exchange shifts (${T} ↔ ${G}). Please review.`,
      );
    });
    it('says why an exchange was invalidated, neutral for an unknown or missing reason', () => {
      const cases = [
        ['SHIFT_CHANGED', 'a shift was changed'],
        ['SHIFT_DELETED', 'a shift was removed'],
        ['MEMBER_DEACTIVATED', 'one of the people is no longer active'],
        ['RECHECK_FAILED', 'it no longer fits the scheduling rules'],
      ] as const;
      for (const [tradeReason, why] of cases) {
        expect(text('TRADE_INVALIDATED', 'initiator', NAMES, { ...trade, tradeReason })).toBe(
          `The exchange of your shift ${T} for ${G} is no longer possible because ${why}. You keep your shift.`,
        );
        expect(text('TRADE_INVALIDATED', 'manager', NAMES, { ...trade, tradeReason })).toBe(
          `A shift exchange waiting for review (${T} ↔ ${G}) is no longer possible because ${why}.`,
        );
      }
      expect(text('TRADE_INVALIDATED', 'counterparty', NAMES, trade)).toBe(
        `The exchange of your shift ${T} for ${G} is no longer possible. You keep your shift.`,
      );
      expect(
        text('TRADE_INVALIDATED', 'manager', NAMES, {
          ...trade,
          tradeReason: 'BOGUS' as unknown as 'SHIFT_CHANGED',
        }),
      ).toBe(`A shift exchange waiting for review (${T} ↔ ${G}) is no longer possible.`);
    });
    it('tells managers when the counterparty withdrew their agreement', () => {
      expect(text('TRADE_DECLINED', 'manager', NAMES, trade)).toBe(
        `Tom Klein withdrew their agreement to the exchange waiting for review (${T} ↔ ${G}). Nothing was swapped.`,
      );
      expect(text('TRADE_DECLINED', 'manager', {}, trade)).toBe(
        `A shift exchange waiting for review (${T} ↔ ${G}) was withdrawn. Nothing was swapped.`,
      );
    });
    it('tells the initiator about consent and refusal, named or not', () => {
      expect(text('TRADE_ACCEPTED', 'initiator', NAMES, trade)).toBe(
        `Tom Klein agreed to exchange your shift ${T} for ${G}. A manager decides next.`,
      );
      expect(text('TRADE_ACCEPTED', 'initiator', {}, trade)).toBe(
        `Your colleague agreed to exchange your shift ${T} for ${G}. A manager decides next.`,
      );
      expect(text('TRADE_DECLINED', 'initiator', NAMES, trade)).toBe(
        `Tom Klein declined to exchange your shift ${T} for ${G}. You keep your shift.`,
      );
      expect(text('TRADE_DECLINED', 'initiator', {}, trade)).toBe(
        `Your exchange request (${T} for ${G}) was declined. You keep your shift.`,
      );
    });
    it('tells both people about withdrawal and expiry, and managers about ended reviews', () => {
      expect(text('TRADE_CANCELLED', 'counterparty', {}, trade)).toBe(
        `The exchange of your shift ${T} for ${G} was withdrawn. You keep your shift.`,
      );
      expect(text('TRADE_EXPIRED', 'initiator', NAMES, trade)).toBe(
        `The exchange of your shift ${T} for ${G} expired. You keep your shift.`,
      );
      expect(text('TRADE_EXPIRED', 'manager', NAMES, trade)).toBe(
        `A shift exchange waiting for review (${T} ↔ ${G}) expired.`,
      );
      expect(text('TRADE_CANCELLED', 'manager', NAMES, trade)).toBe(
        `A shift exchange waiting for review (${T} ↔ ${G}) was withdrawn.`,
      );
    });
    it('falls back for an unknown role or a type without trade copy', () => {
      expect(text('TRADE_PROPOSED', 'stranger' as never, NAMES, trade)).toBe(FB);
      expect(text('TRADE_PROPOSED', 'manager', NAMES, trade)).toBe(FB);
    });
    it('falls back without the incoming shift', () => {
      expect(text('TRADE_PROPOSED', 'counterparty', NAMES)).toBe(FB);
    });
  });
});
