/**
 * DataSource for the TypeORM CLI (npm run migration:run / migration:revert / migration:generate).
 * The settings come from the same .env as the app; the CLI never synchronizes the schema.
 */
import { DataSource, type DataSourceOptions } from 'typeorm';
import { validateDatabaseEnv } from '../config/env.js';
import { buildDatabaseOptions } from './database.options.js';

const env = validateDatabaseEnv(process.env);

export default new DataSource({
  ...(buildDatabaseOptions(env) as DataSourceOptions),
  synchronize: false,
  migrationsRun: false,
});
