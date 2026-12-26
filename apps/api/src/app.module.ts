import { Module } from '@nestjs/common';

import { HealthController } from './health.controller';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { LocalEmailAdapter } from './auth/local-email.adapter';
import { LocalEmailController } from './auth/local-email.controller';
import { DatabaseService } from './database/database.service';

@Module({
  controllers: [HealthController, AuthController, LocalEmailController],
  providers: [DatabaseService, AuthService, LocalEmailAdapter],
})
export class AppModule {}
