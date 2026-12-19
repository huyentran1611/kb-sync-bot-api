import type { MigrationInterface } from 'typeorm';
import { InitialSchema1797682485749 } from './1797682485749-InitialSchema.js';

/** Every migration, oldest first. A new migration is added here (the CLI only generates the file). */
export const MIGRATIONS: (new () => MigrationInterface)[] = [InitialSchema1797682485749];
