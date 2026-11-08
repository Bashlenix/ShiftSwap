import { Module } from '@nestjs/common';
import { OffersModule } from '../offers/offers.module';
import { TradesModule } from '../trades/trades.module';
import { ExpiryScheduler } from './expiry.scheduler';

/** Hosts the expiry sweep so Offers and Trades never need to import each other. */
@Module({
  imports: [OffersModule, TradesModule],
  providers: [ExpiryScheduler],
})
export class ExpiryModule {}
