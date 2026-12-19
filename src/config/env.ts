import { z } from 'zod';

/** Strictly "true" or "false" — anything else is an error, nothing is assumed. */
const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

/** Connection settings that are only required when DATABASE_URL is not set. */
const DISCRETE_DATABASE_VARS = ['DATABASE_HOST', 'DATABASE_PORT', 'DATABASE_USER', 'DATABASE_PASSWORD', 'DATABASE_NAME'] as const;

// No defaults on purpose: every value must come from .env (see .env.sample).
export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']),
    PORT: z.coerce.number().int().positive(),
    /** Comma-separated frontend origins allowed by CORS (use * for any). */
    CORS_ORIGIN: z.string().min(1),

    /** Railway/Render style connection string. When set it wins over the discrete DATABASE_* settings. */
    DATABASE_URL: z.string().min(1).optional(),
    DATABASE_HOST: z.string().min(1).optional(),
    DATABASE_PORT: z.coerce.number().int().positive().optional(),
    DATABASE_USER: z.string().min(1).optional(),
    DATABASE_PASSWORD: z.string().min(1).optional(),
    DATABASE_NAME: z.string().min(1).optional(),
    DATABASE_SSL: bool,
    /** Let TypeORM create/alter tables from the entities (no migrations yet). */
    DATABASE_SYNCHRONIZE: bool,
  })
  .superRefine((env, ctx) => {
    if (env.DATABASE_URL) return;
    for (const name of DISCRETE_DATABASE_VARS) {
      if (env[name] === undefined) {
        ctx.addIssue({ code: 'custom', path: [name], message: 'is required when DATABASE_URL is not set' });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

/** Used by ConfigModule: treat empty strings (e.g. `CORS_ORIGIN=`) as "not set". */
export function validateEnv(raw: Record<string, unknown>): Env {
  const cleaned = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== '' && v !== undefined));
  const parsed = envSchema.safeParse(cleaned);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => {
        const name = String(i.path[0]);
        const message = i.code !== 'custom' && cleaned[name] === undefined ? 'is required' : i.message;
        return `${name}: ${message}`;
      })
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  return parsed.data;
}
