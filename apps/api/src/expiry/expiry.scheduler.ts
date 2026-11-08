import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { TradesService } from '../trades/trades.service';
import { OffersService } from '../offers/offers.service';

export const EXPIRY_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Expires due OPEN offers and active trades every 5 minutes (lazy expiry covers the gaps). Only registered when
 * ScheduleModule is loaded, i.e. not under NODE_ENV=test. Logs non-zero counts and error names only.
 */
@Injectable()
export class ExpiryScheduler {
  private readonly logger = new Logger(ExpiryScheduler.name);

  constructor(
    private readonly offers: OffersService,
    private readonly trades: TradesService,
  ) {}

  @Interval(EXPIRY_INTERVAL_MS)
  async tick(): Promise<void> {
    const now = new Date();
    await this.sweep('expired', () => this.offers.expireDue(now));
    await this.sweep('expiredTrades', () => this.trades.expireDue(now));
  }

  /** One independent sweep: a failure in one must not skip the other. */
  private async sweep(key: string, run: () => Promise<number>): Promise<void> {
    try {
      const count = await run();
      if (count > 0) this.logger.log({ [key]: count });
    } catch (err) {
      this.logger.error({ err: err instanceof Error ? err.name : typeof err });
    }
  }
}
