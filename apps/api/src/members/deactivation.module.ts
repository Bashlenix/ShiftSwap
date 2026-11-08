import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { OffersModule } from '../offers/offers.module';
import { ShiftsModule } from '../shifts/shifts.module';
import { DeactivationService } from './deactivation.service';

/** Single provider of DeactivationService, shared by MembersModule and AccountModule. */
@Module({
  imports: [OffersModule, NotificationsModule, ShiftsModule],
  providers: [DeactivationService],
  exports: [DeactivationService],
})
export class DeactivationModule {}
