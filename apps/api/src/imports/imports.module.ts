import { DynamicModule, Module } from '@nestjs/common';
import { MEMBERS_ENV, MembersService } from '../members/members.service';
import { ShiftsModule } from '../shifts/shifts.module';
import { ExportsController } from './exports.controller';
import { ImportsController } from './imports.controller';
import { MemberImportApplier } from './member-import.applier';
import { MemberImportPlanner } from './member-import.planner';
import { ShiftExporter } from './shift-export';
import { ShiftImportApplier } from './shift-import.applier';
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
      // ShiftsService: imports write shifts through the same path as manual edits.
      imports: [ShiftsModule],
      controllers: [ImportsController, ExportsController],
      providers: [
        MemberImportPlanner,
        MemberImportApplier,
        ShiftImportPlanner,
        ShiftImportApplier,
        ShiftExporter,
        MembersService,
        { provide: MEMBERS_ENV, useValue: env },
      ],
    };
  }
}
