import { buildDatabaseOptions, type DatabaseEnv } from './database.options.js';
import { ENTITIES } from './entities.js';
import { MIGRATIONS } from './migrations/index.js';

const discrete: DatabaseEnv = {
  DATABASE_URL: undefined,
  DATABASE_HOST: 'db.example.com',
  DATABASE_PORT: 5433,
  DATABASE_USER: 'app',
  DATABASE_PASSWORD: 'secret',
  DATABASE_NAME: 'appdb',
  DATABASE_SSL: false,
  DATABASE_SYNCHRONIZE: true,
  DATABASE_MIGRATIONS_RUN: false,
};

describe('buildDatabaseOptions', () => {
  it('uses the discrete settings and registers every entity', () => {
    const options = buildDatabaseOptions(discrete);
    expect(options).toMatchObject({
      type: 'postgres',
      host: 'db.example.com',
      port: 5433,
      username: 'app',
      password: 'secret',
      database: 'appdb',
      ssl: false,
      synchronize: true,
    });
    expect(options.entities).toEqual(ENTITIES);
    expect(options).toMatchObject({ migrations: MIGRATIONS, migrationsRun: false });
    expect(ENTITIES.map((e) => e.name).sort()).toEqual(['Article', 'ChatMessage', 'Conversation', 'SyncJob']);
  });

  it('prefers DATABASE_URL over the discrete settings', () => {
    const options = buildDatabaseOptions({ ...discrete, DATABASE_URL: 'postgres://u:p@host:5432/db', DATABASE_SSL: true, DATABASE_SYNCHRONIZE: false, DATABASE_MIGRATIONS_RUN: true });
    expect(options).toMatchObject({ url: 'postgres://u:p@host:5432/db', ssl: true, synchronize: false, migrationsRun: true });
    expect(options).not.toHaveProperty('host');
  });

  it('fails loudly when a setting is missing and no URL is given', () => {
    expect(() => buildDatabaseOptions({ ...discrete, DATABASE_HOST: undefined })).toThrow(/Database settings are incomplete/);
  });
});
