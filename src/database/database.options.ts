import type { TypeOrmModuleOptions } from '@nestjs/typeorm';
import type { Env } from '../config/env.js';
import { ENTITIES } from './entities.js';
import { MIGRATIONS } from './migrations/index.js';

export type DatabaseEnv = Pick<
  Env,
  | 'DATABASE_URL'
  | 'DATABASE_HOST'
  | 'DATABASE_PORT'
  | 'DATABASE_USER'
  | 'DATABASE_PASSWORD'
  | 'DATABASE_NAME'
  | 'DATABASE_SSL'
  | 'DATABASE_SYNCHRONIZE'
  | 'DATABASE_MIGRATIONS_RUN'
>;

/** TypeORM options from validated env. DATABASE_URL, when present, wins over the discrete settings. */
export function buildDatabaseOptions(env: DatabaseEnv): TypeOrmModuleOptions {
  const common = {
    type: 'postgres' as const,
    entities: ENTITIES,
    ssl: env.DATABASE_SSL,
    synchronize: env.DATABASE_SYNCHRONIZE,
    migrations: MIGRATIONS,
    migrationsRun: env.DATABASE_MIGRATIONS_RUN,
  };

  if (env.DATABASE_URL) return { ...common, url: env.DATABASE_URL };

  const { DATABASE_HOST: host, DATABASE_PORT: port, DATABASE_USER: username, DATABASE_PASSWORD: password, DATABASE_NAME: database } = env;
  if (host === undefined || port === undefined || username === undefined || password === undefined || database === undefined) {
    // validateEnv already guarantees this; the check keeps the types honest and fails loudly if it is bypassed
    throw new Error('Database settings are incomplete: set DATABASE_URL or all of DATABASE_HOST/PORT/USER/PASSWORD/NAME');
  }
  return { ...common, host, port, username, password, database };
}
