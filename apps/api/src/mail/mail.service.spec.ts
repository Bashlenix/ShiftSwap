import { Logger } from '@nestjs/common';
import { MAIL_COOLDOWN_MS, MAIL_FAILURE_THRESHOLD, MailService } from './mail.service';

const msg = {
  to: 'secret.person@example.com',
  subject: 'Hello',
  text: 'Body',
  html: '<p>Body</p>',
  kind: 'INVITE',
  recipientMembershipId: 'm-1',
};

describe('MailService', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
    jest.restoreAllMocks();
  });

  it('records messages with the json transport', async () => {
    process.env.MAIL_TRANSPORT = 'json';
    const mail = new MailService();
    await expect(mail.send(msg)).resolves.toBe('sent');
    expect(mail.sent).toEqual([{ to: msg.to, subject: 'Hello', text: 'Body', html: msg.html }]);
  });

  it('resolves and warns without the address when SMTP is unreachable', async () => {
    delete process.env.MAIL_TRANSPORT;
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = '1';
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const mail = new MailService();
    await expect(mail.send(msg)).resolves.toBe('failed');
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('INVITE');
    expect(logged).toContain('m-1');
    expect(logged).not.toContain('secret.person');
    expect(mail.sent).toEqual([]);
  });

  it('stops trying SMTP after repeated failures and tries once again after the cooldown', async () => {
    delete process.env.MAIL_TRANSPORT;
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = '1';
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    let clock = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    const mail = new MailService();
    const sendMail = jest.spyOn(
      (mail as unknown as { transport: { sendMail: () => Promise<unknown> } }).transport,
      'sendMail',
    );

    for (let i = 0; i < MAIL_FAILURE_THRESHOLD; i++) await mail.send(msg);
    expect(sendMail).toHaveBeenCalledTimes(MAIL_FAILURE_THRESHOLD);
    expect(warn).toHaveBeenCalledWith({ circuit: 'open', cooldownMs: MAIL_COOLDOWN_MS });
    expect(mail.canSend()).toBe(false);

    // An invite during the pause is refused untried and logged with IDs only.
    await expect(mail.send(msg)).resolves.toBe('refused');
    expect(sendMail).toHaveBeenCalledTimes(MAIL_FAILURE_THRESHOLD);
    expect(warn).toHaveBeenLastCalledWith({
      kind: 'INVITE',
      recipientMembershipId: msg.recipientMembershipId,
      reason: 'circuit-open',
    });

    clock += MAIL_COOLDOWN_MS;
    expect(mail.canSend()).toBe(true);
    sendMail.mockResolvedValueOnce({});
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    await expect(mail.send(msg)).resolves.toBe('sent');
    expect(sendMail).toHaveBeenCalledTimes(MAIL_FAILURE_THRESHOLD + 1);
    expect(log).toHaveBeenCalledWith({ circuit: 'closed' });
  });
});
