import { Module } from '@nestjs/common';
import { MatchingModule } from '../matching/matching.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OfferLifecycle } from '../offers/offer-lifecycle';
import { TenancyModule } from '../tenancy/tenancy.module';
import { TradeLifecycle } from '../trades/trade-lifecycle';
import { ShiftsController } from './shifts.controller';
import { ShiftsService } from './shifts.service';

@Module({
  imports: [TenancyModule, MatchingModule, NotificationsModule],
  controllers: [ShiftsController],
  // OfferLifecycle and TradeLifecycle live here (not in OffersModule / TradesModule) so
  // ShiftsService can call them without a module cycle.
  providers: [ShiftsService, OfferLifecycle, TradeLifecycle],
  exports: [ShiftsService, TradeLifecycle],
})
export class ShiftsModule {}
