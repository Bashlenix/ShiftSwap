import { Injectable, Logger } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import { CircuitBreaker } from './circuit-breaker';

/** Consecutive failed sends that pause email (the SMTP timeouts would otherwise stack up). */
export const MAIL_FAILURE_THRESHOLD = 5;
/** Pause before one trial send checks whether the mail server is back. */
export const MAIL_COOLDOWN_MS = 120_000;

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** What the mail is for (e.g. INVITE); logged on failure. */
  kind: string;
  recipientMembershipId: string;
}

/** sent: handed to the server. failed: the server call failed. refused: not tried (circuit open). */
export type SendResult = 'sent' | 'failed' | 'refused';

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly transport: Transporter;
  private readonly from: string;
  private readonly capture: boolean;
  private readonly breaker = new CircuitBreaker({
    failureThreshold: MAIL_FAILURE_THRESHOLD,
    cooldownMs: MAIL_COOLDOWN_MS,
  });

  /** Messages captured by the json transport (tests only). */
  readonly sent: Array<{ to: string; subject: string; text: string; html: string }> = [];

  constructor() {
    const env = process.env;
    this.from = env.MAIL_FROM ?? 'ShiftSwap <no-reply@shiftswap.test>';
    this.capture = env.MAIL_TRANSPORT === 'json';
    this.transport = this.capture
      ? createTransport({ jsonTransport: true })
      : createTransport({
          host: env.SMTP_HOST ?? 'mailpit',
          port: Number(env.SMTP_PORT ?? 1025),
          secure: false,
          ignoreTLS: true,
          connectionTimeout: 5000,
          greetingTimeout: 5000,
          socketTimeout: 10000,
        });
  }

  /** False while the circuit is open: a send now would be refused without being tried. */
  canSend(): boolean {
    return this.breaker.canCall();
  }

  /**
   * Never throws. Failures are logged with IDs only (never the address). While the circuit is
   * open the send is refused untried ('refused'); an invite refused this way is not re-sent
   * (Members → Resend invite).
   */
  async send(msg: MailMessage): Promise<SendResult> {
    const logFields = { kind: msg.kind, recipientMembershipId: msg.recipientMembershipId };
    const ticket = this.breaker.tryAcquire();
    if (ticket === undefined) {
      this.logger.warn({ ...logFields, reason: 'circuit-open' });
      return 'refused';
    }
    try {
      await this.transport.sendMail({
        from: this.from,
        to: msg.to,
        subject: msg.subject,
        text: msg.text,
        html: msg.html,
      });
      if (this.breaker.recordSuccess(ticket)) this.logger.log({ circuit: 'closed' });
      if (this.capture)
        this.sent.push({ to: msg.to, subject: msg.subject, text: msg.text, html: msg.html });
      return 'sent';
    } catch {
      this.logger.warn(logFields);
      if (this.breaker.recordFailure(ticket)) {
        this.logger.warn({ circuit: 'open', cooldownMs: MAIL_COOLDOWN_MS });
      }
      return 'failed';
    }
  }
}
