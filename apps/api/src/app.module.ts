import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AcademiesController, BranchesController } from './academies/academies.controller';
import { CurriculaController } from './curricula/curricula.controller';
import {
  EvaluationsController,
  MyEvaluationsController,
} from './evaluations/evaluations.controller';
import { RubricsController } from './evaluations/rubrics.controller';
import {
  GoalsController,
  PromotionsController,
  RankSchemesController,
  StudentProgressController,
} from './progress/graduation.controller';
import { MyProgressController } from './progress/my-progress.controller';
import { MyJournalController, StaffJournalController } from './journal/journal.controller';
import { MyHistoryController } from './journal/history.controller';
import { LineageController, MyLineageController } from './lineage/lineage.controller';
import { MyJournalMediaController, StaffJournalMediaController } from './journal/media.controller';
import {
  MyHistoryClaimsController,
  StaffHistoryClaimsController,
} from './history/history-claims.controller';
import {
  CredentialSigner,
  IssueCredentialController,
  IssuerKeysController,
  MyCredentialsController,
} from './credentials/credentials.controller';
import { DisciplinesController } from './disciplines/disciplines.controller';
import { AffiliationsController } from './affiliations/affiliations.controller';
import { AuthGuard } from './auth/auth.guard';
import { DemoAuthController } from './auth/demo-auth.controller';
import { TokenService } from './auth/token.service';
import { accessLogMiddleware, type LogSink } from './common/access-log';
import { ProblemFilter } from './common/problem.filter';
import { requestIdMiddleware } from './common/request-id';
import { APP_CONFIG, AppConfig, loadConfig } from './config/config';
import { DatabaseService } from './db/database.service';
import { HealthController } from './health/health.controller';
import { ConsentsController } from './identity/consents.controller';
import { GuardiansController } from './identity/guardians.controller';
import { InvitationsController } from './identity/invitations.controller';
import { GuardianPanelController } from './me/guardian-panel.controller';
import { MeController } from './me/me.controller';
import { AuditService } from './platform/audit.service';
import { IdempotencyService } from './platform/idempotency.service';
import { OutboxService } from './platform/outbox.service';
import { StorageService } from './storage/storage.service';
import { CheckInController } from './sessions/checkin.controller';
import { AttendanceController, SessionsController } from './sessions/sessions.controller';
import { StudentsController } from './students/students.controller';

let activeSink: LogSink = (line) => process.stdout.write(`${line}\n`);

@Module({})
export class AppModule implements NestModule {
  static forRoot(config: AppConfig = loadConfig(), sink?: LogSink) {
    if (sink) activeSink = sink;
    return {
      module: AppModule,
      controllers: [
        HealthController,
        DemoAuthController,
        MeController,
        GuardianPanelController,
        StudentsController,
        AcademiesController,
        BranchesController,
        DisciplinesController,
        AffiliationsController,
        InvitationsController,
        GuardiansController,
        ConsentsController,
        SessionsController,
        AttendanceController,
        CurriculaController,
        RubricsController,
        EvaluationsController,
        MyEvaluationsController,
        RankSchemesController,
        PromotionsController,
        GoalsController,
        StudentProgressController,
        MyProgressController,
        MyJournalController,
        StaffJournalController,
        MyHistoryController,
        MyJournalMediaController,
        StaffJournalMediaController,
        MyHistoryClaimsController,
        StaffHistoryClaimsController,
        MyLineageController,
        LineageController,
        IssueCredentialController,
        MyCredentialsController,
        IssuerKeysController,
        CheckInController,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        DatabaseService,
        TokenService,
        IdempotencyService,
        AuditService,
        OutboxService,
        CredentialSigner,
        {
          provide: StorageService,
          useFactory: () => new StorageService(config.storageDir, config.storageSigningSecret),
        },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: ProblemFilter },
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(
        requestIdMiddleware,
        accessLogMiddleware((line) => activeSink(line)),
      )
      .forRoutes('{*splat}');
  }
}
