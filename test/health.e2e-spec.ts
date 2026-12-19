import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { createTestDataSource } from './support/test-db.js';

describe('GET /api/v1/health (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    // the app has no defaults, so the test supplies its own values instead of relying on a local .env
    Object.assign(process.env, {
      NODE_ENV: 'test',
      PORT: '3000',
      CORS_ORIGIN: 'http://localhost:3001',
      DATABASE_HOST: 'unused-in-tests',
      DATABASE_PORT: '5432',
      DATABASE_USER: 'test',
      DATABASE_PASSWORD: 'test',
      DATABASE_NAME: 'test',
      DATABASE_SSL: 'false',
      DATABASE_SYNCHRONIZE: 'true',
    });
    // swap the real Postgres connection for an in-memory one
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DataSource)
      .useValue(await createTestDataSource())
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
  });
  afterAll(() => app.close());

  it('returns ok under the /api/v1 prefix', async () => {
    await request(app.getHttpServer()).get('/api/v1/health').expect(200, { status: 'ok' });
  });

  it('does not expose the route without the prefix', async () => {
    await request(app.getHttpServer()).get('/health').expect(404);
  });
});
