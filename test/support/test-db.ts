import { randomUUID } from 'node:crypto';
import { DataType, newDb } from 'pg-mem';
import type { DataSource } from 'typeorm';
import { ENTITIES } from '../../src/database/entities.js';

/** In-memory PostgreSQL (pg-mem) wired to the real TypeORM entities. */
export async function createTestDataSource(): Promise<DataSource> {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  db.public.registerFunction({ name: 'current_database', returns: DataType.text, implementation: () => 'optibot_test' });
  db.public.registerFunction({ name: 'version', returns: DataType.text, implementation: () => 'PostgreSQL 16.0 (pg-mem)' });
  db.public.registerFunction({ name: 'quote_ident', args: [DataType.text], returns: DataType.text, implementation: (s: string) => s });
  db.public.registerFunction({ name: 'obj_description', args: [DataType.regclass, DataType.text], returns: DataType.text, implementation: () => null });
  db.registerExtension('uuid-ossp', (schema) => {
    schema.registerFunction({ name: 'uuid_generate_v4', returns: DataType.uuid, implementation: randomUUID, impure: true });
  });
  const ds = (await db.adapters.createTypeormDataSource({
    type: 'postgres',
    entities: ENTITIES,
    synchronize: true,
  })) as DataSource;
  await ds.initialize();
  return ds;
}
