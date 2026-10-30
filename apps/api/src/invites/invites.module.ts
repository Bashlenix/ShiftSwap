import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { InvitesController } from './invites.controller';
import { InvitesService } from './invites.service';

/**
 * Registers the global ThrottlerModule. There is no APP_GUARD: only routes that add
 * ClientIpThrottlerGuard are limited (invites, CSV imports, org creation).
 */
@Module({
  imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 20 }])],
  controllers: [InvitesController],
  providers: [InvitesService],
})
export class InvitesModule {}
