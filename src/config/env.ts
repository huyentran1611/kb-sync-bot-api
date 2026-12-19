import { z } from 'zod';

// No defaults on purpose: every value must come from .env (see .env.sample).
export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']),
  PORT: z.coerce.number().int().positive(),
  /** Comma-separated frontend origins allowed by CORS (use * for any). */
  CORS_ORIGIN: z.string().min(1),
});

export type Env = z.infer<typeof envSchema>;

/** Used by ConfigModule: treat empty strings (e.g. `CORS_ORIGIN=`) as "not set". */
export function validateEnv(raw: Record<string, unknown>): Env {
  const cleaned = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== '' && v !== undefined));
  const parsed = envSchema.safeParse(cleaned);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${cleaned[String(i.path[0])] === undefined ? 'is required' : i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  return parsed.data;
}
