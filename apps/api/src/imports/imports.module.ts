import { DynamicModule, Module } from '@nestjs/common';
import { MembersModule } from '../members/members.module';
import { ShiftsModule } from '../shifts/shifts.module';
import { DEFAULT_IMPORT_TX_TIMEOUT_MS, IMPORT_TX_TIMEOUT_MS } from './apply-retry';
import { ExportsController } from './exports.controller';
import { ImportsController } from './imports.controller';
import { MemberImportApplier } from './member-import.applier';
import { MemberImportPlanner } from './member-import.planner';
import { ShiftExporter } from './shift-export';
import { ShiftImportApplier } from './shift-import.applier';
import { ShiftImportPlanner } from './shift-import.planner';

/** Apply transaction timeout: `IMPORT_TX_TIMEOUT_MS` (a test hook), else 60 s. */
function txTimeoutMs(env: NodeJS.ProcessEnv): number {
  const ms = Number(env.IMPORT_TX_TIMEOUT_MS);
  return Number.isInteger(ms) && ms > 0 ? ms : DEFAULT_IMPORT_TX_TIMEOUT_MS;
}

/**
 * CSV import/export (SDD §22). The throttler options and storage come from the global
 * ThrottlerModule (InvitesModule); `@Throttle` on the controller sets the 10/min limit.
 * MembersService comes from MembersModule.register(env), the one provider the whole app shares.
 */
@Module({})
export class ImportsModule {
  static register(env: NodeJS.ProcessEnv): DynamicModule {
    return {
      module: ImportsModule,
      // ShiftsService: imports write shifts through the same path as manual edits.
      imports: [ShiftsModule, MembersModule.register(env)],
      controllers: [ImportsController, ExportsController],
      providers: [
        MemberImportPlanner,
        MemberImportApplier,
        ShiftImportPlanner,
        ShiftImportApplier,
        ShiftExporter,
        { provide: IMPORT_TX_TIMEOUT_MS, useValue: txTimeoutMs(env) },
      ],
    };
  }
}
