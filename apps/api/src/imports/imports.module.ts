import { Module } from '@nestjs/common';
import { ImportsController } from './imports.controller';
import { MemberImportPlanner } from './member-import.planner';

/**
 * CSV import/export (SDD §22). The throttler options and storage come from the global
 * ThrottlerModule (InvitesModule); `@Throttle` on the controller sets the 10/min limit.
 */
@Module({
  controllers: [ImportsController],
  providers: [MemberImportPlanner],
})
export class ImportsModule {}
