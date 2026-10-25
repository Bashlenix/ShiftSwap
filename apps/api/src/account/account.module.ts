import { Module } from '@nestjs/common';
import { DeactivationModule } from '../members/deactivation.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OffersModule } from '../offers/offers.module';
import { AccountService } from './account.service';

@Module({
  imports: [OffersModule, NotificationsModule, DeactivationModule],
  providers: [AccountService],
  exports: [AccountService],
})
export class AccountModule {}
