import { DynamicModule, Module } from '@nestjs/common';
import { MEMBERS_ENV, MembersService } from '../members/members.service';
import { ImportsController } from './imports.controller';
import { MemberImportApplier } from './member-import.applier';
import { MemberImportPlanner } from './member-import.planner';
import { ShiftImportPlanner } from './shift-import.planner';

/**
 * CSV import/export (SDD §22). The throttler options and storage come from the global
 * ThrottlerModule (InvitesModule); `@Throttle` on the controller sets the 10/min limit.
 * MembersService is stateless and provided here with the app env (as AccountModule does with
 * DeactivationService), because MembersModule is a dynamic module registered with that env.
 */
@Module({})
export class ImportsModule {
  static register(env: NodeJS.ProcessEnv): DynamicModule {
    return {
      module: ImportsModule,
      controllers: [ImportsController],
      providers: [
        MemberImportPlanner,
        MemberImportApplier,
        ShiftImportPlanner,
        MembersService,
        { provide: MEMBERS_ENV, useValue: env },
      ],
    };
  }
}
