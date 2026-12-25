import { Module } from '@nestjs/common';

import { HealthController } from './health.controller';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { LocalEmailAdapter } from './auth/local-email.adapter';
import { DatabaseService } from './database/database.service';

@Module({
  controllers: [HealthController, AuthController],
  providers: [DatabaseService, AuthService, LocalEmailAdapter],
})
export class AppModule {}
