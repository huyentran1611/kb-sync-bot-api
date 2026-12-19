import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { configureApp } from '../src/app.setup.js';
import { createTestDataSource } from './support/test-db.js';
import { testEnv } from './support/test-env.js';

describe('GET /api/v1/health (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    // the app has no defaults, so the test supplies its own values instead of relying on a local .env
    Object.assign(process.env, testEnv());
    // AppModule reads the environment when it is imported, so import it only after the values above are set
    const { AppModule } = await import('../src/app.module.js');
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
