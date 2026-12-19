import { ValidationPipe, type INestApplication } from '@nestjs/common';

export const API_PREFIX = 'api/v1';

/** Shared by main.ts and the e2e tests so both run with the same prefix and validation. */
export function configureApp(app: INestApplication): void {
  app.setGlobalPrefix(API_PREFIX);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
}
