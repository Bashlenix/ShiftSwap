import { Module } from '@nestjs/common';
import { MatchingModule } from '../matching/matching.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { TenancyModule } from '../tenancy/tenancy.module';
import { TradeApprovalService } from './trade-approval.service';
import { TradesController } from './trades.controller';
import { TradesService } from './trades.service';

@Module({
  imports: [TenancyModule, MatchingModule, NotificationsModule],
  controllers: [TradesController],
  providers: [TradesService, TradeApprovalService],
  exports: [TradesService],
})
export class TradesModule {}
