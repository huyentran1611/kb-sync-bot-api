/**
 * DataSource for the TypeORM CLI (npm run migration:run / migration:revert / migration:generate).
 * Every setting comes from the same .env as the app. The CLI refuses to run when DATABASE_SYNCHRONIZE is true,
 * because the schema would be rebuilt from the entities on connect and the migrations would then fail or diff nothing.
 */
import { DataSource, type DataSourceOptions } from 'typeorm';
import { validateDatabaseEnv } from '../config/env.js';
import { buildDatabaseOptions } from './database.options.js';

const env = validateDatabaseEnv(process.env);

if (env.DATABASE_SYNCHRONIZE) {
  throw new Error('The migration CLI needs DATABASE_SYNCHRONIZE=false in .env (synchronize rebuilds the schema on connect)');
}

export default new DataSource(buildDatabaseOptions(env) as DataSourceOptions);
