import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  const port = Number(process.env.API_PORT ?? 3001);
  const app = await NestFactory.create(AppModule);
  const openApiConfig = new DocumentBuilder()
    .setTitle('JobScout API')
    .setVersion('0.1.0')
    .setDescription(
      'Auth POST and search profile PUT requests require Origin to match the configured AUTH_ALLOWED_ORIGIN.',
    )
    .addCookieAuth('job_scout_session', { type: 'apiKey', in: 'cookie' }, 'session')
    .build();
  SwaggerModule.setup('openapi', app, SwaggerModule.createDocument(app, openApiConfig), {
    jsonDocumentUrl: 'openapi.json',
  });
  app.enableShutdownHooks();
  await app.listen(port, '127.0.0.1');
}

void bootstrap().catch((error: unknown) => {
  Logger.error(error, 'Bootstrap');
  process.exitCode = 1;
});
