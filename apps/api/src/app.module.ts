import { DynamicModule, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { LoggerModule } from 'nestjs-pino';
import { AccountModule } from './account/account.module';
import { RetentionModule } from './retention/retention.module';
import { AuthModule } from './auth/auth.module';
import { pathOnly } from './config/log-url';
import { AuditModule } from './audit/audit.module';
import { SkillsModule } from './skills/skills.module';
import { AvailabilityModule } from './availability/availability.module';
import { ShiftsModule } from './shifts/shifts.module';
import { MailDispatchInterceptor } from './notifications/mail-dispatch.interceptor';
import { NotificationsModule } from './notifications/notifications.module';
import { OffersModule } from './offers/offers.module';
import { TradesModule } from './trades/trades.module';
import { ExpiryModule } from './expiry/expiry.module';
import { OrgsModule } from './orgs/orgs.module';
import { MembersModule } from './members/members.module';
import { InvitesModule } from './invites/invites.module';
import { ImportsModule } from './imports/imports.module';
import { MeController } from './me/me.controller';
import { HealthController } from './health/health.controller';
import type { PrismaClient } from './generated/prisma/client';
import { MailModule } from './mail/mail.module';
import { PrismaModule } from './prisma/prisma.module';

@Module({})
export class AppModule {
  static register(options: { prisma?: PrismaClient; env?: NodeJS.ProcessEnv } = {}): DynamicModule {
    const env = options.env ?? process.env;
    return {
      module: AppModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: {
            // Jest sets NODE_ENV=test; request logs would drown the test output.
            level: process.env.NODE_ENV === 'test' ? 'silent' : 'info',
            redact: ['req.headers.cookie', 'req.headers.authorization'],
            // IDs only: never log request bodies, emails or names.
            serializers: {
              req: (req: { id: unknown; method: string; url: string }) => ({
                id: req.id,
                method: req.method,
                url: pathOnly(req.url),
              }),
              res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
            },
            autoLogging: { ignore: (req) => (req.url ?? '').startsWith('/health/') },
          },
        }),
        PrismaModule.register(options.prisma),
        AuthModule.register(env),
        MailModule,
        AuditModule,
        SkillsModule,
        MembersModule.register(env),
        InvitesModule,
        ImportsModule.register(env),
        ShiftsModule,
        AvailabilityModule,
        OffersModule,
        TradesModule,
        ExpiryModule,
        NotificationsModule,
        OrgsModule,
        AccountModule,
        // Nightly retention purge (SDD §27); tests drive RetentionService.purge directly.
        RetentionModule,
        // Offer expiry scheduler (SDD §25); tests drive OffersService.expireDue directly.
        ...(env.NODE_ENV === 'test' ? [] : [ScheduleModule.forRoot()]),
      ],
      controllers: [HealthController, MeController],
      // Email outbox dispatch after each successful write request (SDD §23); same gate as
      // ScheduleModule, so tests drive NotificationMailer.dispatchPending directly.
      providers:
        env.NODE_ENV === 'test'
          ? []
          : [{ provide: APP_INTERCEPTOR, useExisting: MailDispatchInterceptor }],
    };
  }
}
