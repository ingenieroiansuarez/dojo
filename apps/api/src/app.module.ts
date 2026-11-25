import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AuthGuard } from './auth/auth.guard';
import { DemoAuthController } from './auth/demo-auth.controller';
import { TokenService } from './auth/token.service';
import { ProblemFilter } from './common/problem.filter';
import { APP_CONFIG, AppConfig, loadConfig } from './config/config';
import { DatabaseService } from './db/database.service';
import { HealthController } from './health/health.controller';
import { MeController } from './me/me.controller';
import { StudentsController } from './students/students.controller';

@Module({})
export class AppModule {
  static forRoot(config: AppConfig = loadConfig()) {
    return {
      module: AppModule,
      controllers: [HealthController, DemoAuthController, MeController, StudentsController],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        DatabaseService,
        TokenService,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: ProblemFilter },
      ],
    };
  }
}
