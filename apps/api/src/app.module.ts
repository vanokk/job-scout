import { Module } from '@nestjs/common';

import { HealthController } from './health.controller';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { LocalEmailAdapter } from './auth/local-email.adapter';
import { LocalEmailController } from './auth/local-email.controller';
import { DatabaseService } from './database/database.service';
import { SearchProfileController } from './search-profile/search-profile.controller';
import { SearchProfileService } from './search-profile/search-profile.service';
import { ScanJobsController } from './scan-jobs/scan-jobs.controller';
import { ScanJobsService } from './scan-jobs/scan-jobs.service';
import { SearchResultsController } from './search-results/search-results.controller';
import { SearchResultsService } from './search-results/search-results.service';

@Module({
  controllers: [
    HealthController,
    AuthController,
    LocalEmailController,
    SearchProfileController,
    ScanJobsController,
    SearchResultsController,
  ],
  providers: [
    DatabaseService,
    AuthService,
    LocalEmailAdapter,
    SearchProfileService,
    ScanJobsService,
    SearchResultsService,
  ],
})
export class AppModule {}
