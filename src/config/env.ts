import { CronTime } from 'cron';
import { z } from 'zod';
import { detectProvider } from '../modules/ai/provider.js';

function isRecognisedKey(key: string): boolean {
  try {
    detectProvider(key);
    return true;
  } catch {
    return false;
  }
}

const cronExpression = z.string().min(1).refine((v) => CronTime.validateCronExpression(v).valid, 'must be a valid cron expression');
const timeZone = z.string().min(1).refine((v) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: v });
    return true;
  } catch {
    return false;
  }
}, 'must be an IANA time zone such as UTC or Asia/Ho_Chi_Minh');

/** Strictly "true" or "false" — anything else is an error, nothing is assumed. */
const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

/** Connection settings that are only required when DATABASE_URL is not set. */
const DISCRETE_DATABASE_VARS = ['DATABASE_HOST', 'DATABASE_PORT', 'DATABASE_USER', 'DATABASE_PASSWORD', 'DATABASE_NAME'] as const;

// No defaults on purpose: every value must come from .env (see .env.example).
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
    // Daily sync inside the app. The one-shot job (`npm run sync`) never reads these.
    /** Run the sync on a schedule while the app is up. Keep false when the platform's cron runs `npm run sync`. */
    SCRAPER_CRON_ENABLED: bool,
    /** Cron expression of the daily sync, e.g. "0 0 * * *". */
    SCRAPER_DAILY_CRON: cronExpression,
    /** Time zone the cron expression is read in. */
    SCRAPER_TIMEZONE: timeZone,

    // Scraper (Zendesk Help Center API)
    SCRAPER_BASE_URL: z.url(),
    SCRAPER_LOCALE: z.string().min(1),
    /** Max articles per run, most recently updated first. 0 = no limit. */
    SCRAPER_MAX_ARTICLES: z.coerce.number().int().min(0),
    /** Articles per request; Zendesk allows at most 100. */
    SCRAPER_PAGE_SIZE: z.coerce.number().int().min(1).max(100),
    /** Total tries per request, including the first one. */
    SCRAPER_MAX_ATTEMPTS: z.coerce.number().int().min(1),
    /** Wait before the first retry; doubles on each further retry. */
    SCRAPER_RETRY_BASE_MS: z.coerce.number().int().min(0),
    SCRAPER_TIMEOUT_MS: z.coerce.number().int().positive(),
    SCRAPER_USER_AGENT: z.string().min(1),

    /** API key of the AI provider (OpenAI or Gemini, recognised by its prefix); used by the upload script and the chat. */
    API_KEY: z.string().min(1).refine(isRecognisedKey, 'API_KEY must be an OpenAI key ("sk-...") or a Gemini key ("AIza...")'),
    /** Where the id of the vector store is kept: created on the first upload, reused on every later run. */
    VECTOR_STORE_STATE_FILE: z.string().min(1),

    // Python script that uploads the Markdown files
    PYTHON_BIN: z.string().min(1),
    UPLOAD_SCRIPT_PATH: z.string().min(1),
    /** Kill the script when a single run takes longer than this. */
    UPLOAD_TIMEOUT_MS: z.coerce.number().int().positive(),

    // Sync
    /** Folder where the Markdown files are written (one `<slug>.md` per article). */
    ARTICLES_STORAGE_PATH: z.string().min(1),
    /** A job still "running" after this long is assumed dead (crashed process) and is marked as failed. */
    SYNC_STALE_JOB_MS: z.coerce.number().int().positive(),

    // Dashboard
    /** How many of the latest sync jobs GET /dashboard/stats lists. */
    DASHBOARD_RECENT_SYNCS: z.coerce.number().int().min(1),

    // Chat
    CHAT_MODEL: z.string().min(1),
    /** Passages the file_search tool may return per question. */
    CHAT_SEARCH_RESULTS: z.coerce.number().int().min(1),
    /** Earlier messages of a conversation sent to the model with each question. 0 = none. */
    CHAT_HISTORY_LIMIT: z.coerce.number().int().min(0),
    /** Conversations returned by GET /chat/conversations. */
    CHAT_CONVERSATIONS_LIMIT: z.coerce.number().int().min(1),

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
