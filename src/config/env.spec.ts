import { validateEnv } from './env.js';

const valid: Record<string, string> = {
  NODE_ENV: 'development',
  PORT: '8080',
  CORS_ORIGIN: 'https://app.example.com',
  DATABASE_HOST: 'db.example.com',
  DATABASE_PORT: '5433',
  DATABASE_USER: 'app',
  DATABASE_PASSWORD: 'secret',
  DATABASE_NAME: 'appdb',
  DATABASE_SSL: 'false',
  DATABASE_SYNCHRONIZE: 'true',
  DATABASE_MIGRATIONS_RUN: 'false',
  SCRAPER_BASE_URL: 'https://support.example.com',
  SCRAPER_LOCALE: 'en-us',
  SCRAPER_MAX_ARTICLES: '50',
  SCRAPER_PAGE_SIZE: '100',
  SCRAPER_MAX_ATTEMPTS: '4',
  SCRAPER_RETRY_BASE_MS: '500',
  SCRAPER_TIMEOUT_MS: '30000',
  SCRAPER_USER_AGENT: 'TestBot/1.0',
  SCRAPER_CRON_ENABLED: 'false',
  SCRAPER_DAILY_CRON: '0 0 * * *',
  SCRAPER_TIMEZONE: 'UTC',
  API_KEY: 'sk-test',
  VECTOR_STORE_STATE_FILE: './storage/vector-store-id',
  PYTHON_BIN: 'python3',
  UPLOAD_SCRIPT_PATH: './scripts/upload_to_vector_store.py',
  UPLOAD_TIMEOUT_MS: '1800000',
  ARTICLES_STORAGE_PATH: './storage/articles',
  SYNC_STALE_JOB_MS: '7200000',
  DASHBOARD_RECENT_SYNCS: '5',
  CHAT_MODEL: 'gpt-test',
  CHAT_SEARCH_RESULTS: '5',
  CHAT_HISTORY_LIMIT: '10',
  CHAT_CONVERSATIONS_LIMIT: '50',
  CHAT_RATE_LIMIT_MAX: '20',
  CHAT_RATE_LIMIT_WINDOW_MS: '60000',
  ADMIN_API_TOKEN: 'test-admin-token-1234',
  SYNC_REMOVE_DELETED: 'false',
};
const REQUIRED = Object.keys(valid);

describe('validateEnv', () => {
  it('parses a complete configuration', () => {
    expect(validateEnv(valid)).toEqual({
      NODE_ENV: 'development',
      PORT: 8080,
      CORS_ORIGIN: 'https://app.example.com',
      DATABASE_HOST: 'db.example.com',
      DATABASE_PORT: 5433,
      DATABASE_USER: 'app',
      DATABASE_PASSWORD: 'secret',
      DATABASE_NAME: 'appdb',
      DATABASE_SSL: false,
      DATABASE_SYNCHRONIZE: true,
      DATABASE_MIGRATIONS_RUN: false,
      SCRAPER_BASE_URL: 'https://support.example.com',
      SCRAPER_LOCALE: 'en-us',
      SCRAPER_MAX_ARTICLES: 50,
      SCRAPER_PAGE_SIZE: 100,
      SCRAPER_MAX_ATTEMPTS: 4,
      SCRAPER_RETRY_BASE_MS: 500,
      SCRAPER_TIMEOUT_MS: 30000,
      SCRAPER_USER_AGENT: 'TestBot/1.0',
      SCRAPER_CRON_ENABLED: false,
      SCRAPER_DAILY_CRON: '0 0 * * *',
      SCRAPER_TIMEZONE: 'UTC',
      API_KEY: 'sk-test',
      VECTOR_STORE_STATE_FILE: './storage/vector-store-id',
      PYTHON_BIN: 'python3',
      UPLOAD_SCRIPT_PATH: './scripts/upload_to_vector_store.py',
      UPLOAD_TIMEOUT_MS: 1800000,
      ARTICLES_STORAGE_PATH: './storage/articles',
      SYNC_STALE_JOB_MS: 7200000,
      DASHBOARD_RECENT_SYNCS: 5,
      CHAT_MODEL: 'gpt-test',
      CHAT_SEARCH_RESULTS: 5,
      CHAT_HISTORY_LIMIT: 10,
      CHAT_CONVERSATIONS_LIMIT: 50,
      CHAT_RATE_LIMIT_MAX: 20,
      CHAT_RATE_LIMIT_WINDOW_MS: 60000,
      ADMIN_API_TOKEN: 'test-admin-token-1234',
      SYNC_REMOVE_DELETED: false,
    });
  });

  it('has no defaults: an empty environment is rejected', () => {
    expect(() => validateEnv({})).toThrow(/NODE_ENV: is required; PORT: is required; CORS_ORIGIN: is required/);
  });

  it.each(REQUIRED)('names the missing variable %s', (name) => {
    const { [name]: _removed, ...rest } = valid;
    expect(() => validateEnv(rest)).toThrow(new RegExp(`${name}: is required`));
  });

  it('treats empty values as missing, not as a default', () => {
    expect(() => validateEnv({ ...valid, PORT: '' })).toThrow(/PORT: is required/);
    expect(() => validateEnv({ ...valid, DATABASE_PASSWORD: '' })).toThrow(/DATABASE_PASSWORD: is required/);
  });

  it('ignores unrelated variables', () => {
    expect(validateEnv({ ...valid, PATH: '/usr/bin' }).PORT).toBe(8080);
  });

  it('rejects invalid values with a readable message', () => {
    expect(() => validateEnv({ ...valid, PORT: 'abc' })).toThrow(/Invalid environment configuration: PORT/);
    expect(() => validateEnv({ ...valid, PORT: 'abc' })).not.toThrow(/is required/);
    expect(() => validateEnv({ ...valid, PORT: '-1' })).toThrow(/PORT/);
    expect(() => validateEnv({ ...valid, NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
    expect(() => validateEnv({ ...valid, DATABASE_PORT: 'x' })).toThrow(/DATABASE_PORT/);
  });

  describe('upload settings', () => {
    it('names a missing API key or state file instead of starting without them', () => {
      const { API_KEY, VECTOR_STORE_STATE_FILE, ...rest } = valid;
      void [API_KEY, VECTOR_STORE_STATE_FILE];
      expect(() => validateEnv(rest)).toThrow(/API_KEY: is required; VECTOR_STORE_STATE_FILE: is required/);
    });

    it('treats an empty key as missing', () => {
      expect(() => validateEnv({ ...valid, API_KEY: '' })).toThrow(/API_KEY: is required/);
    });

    it('accepts an OpenAI key and a Gemini key', () => {
      expect(validateEnv({ ...valid, API_KEY: 'sk-proj-abc' }).API_KEY).toBe('sk-proj-abc');
      expect(validateEnv({ ...valid, API_KEY: 'AIzaSyExample' }).API_KEY).toBe('AIzaSyExample');
    });

    it('rejects a key that belongs to neither provider, naming the variable', () => {
      expect(() => validateEnv({ ...valid, API_KEY: 'hello' })).toThrow(/API_KEY: API_KEY must be an OpenAI key/);
    });

    it('does not ask for a vector store id: it is created on the first upload', () => {
      expect(Object.keys(validateEnv(valid))).not.toContain('OPENAI_VECTOR_STORE_ID');
    });

    it('needs a positive upload timeout', () => {
      expect(() => validateEnv({ ...valid, UPLOAD_TIMEOUT_MS: '0' })).toThrow(/UPLOAD_TIMEOUT_MS/);
    });
  });

  describe('sync settings', () => {
    it('names a missing storage folder or stale-job limit', () => {
      const { ARTICLES_STORAGE_PATH, SYNC_STALE_JOB_MS, ...rest } = valid;
      void [ARTICLES_STORAGE_PATH, SYNC_STALE_JOB_MS];
      expect(() => validateEnv(rest)).toThrow(/ARTICLES_STORAGE_PATH: is required; SYNC_STALE_JOB_MS: is required/);
    });

    it('needs a positive stale-job limit', () => {
      expect(() => validateEnv({ ...valid, SYNC_STALE_JOB_MS: '0' })).toThrow(/SYNC_STALE_JOB_MS/);
    });
  });

  describe('scheduler settings', () => {
    it('names the missing variables', () => {
      const { SCRAPER_CRON_ENABLED, SCRAPER_DAILY_CRON, SCRAPER_TIMEZONE, ...rest } = valid;
      void [SCRAPER_CRON_ENABLED, SCRAPER_DAILY_CRON, SCRAPER_TIMEZONE];
      expect(() => validateEnv(rest)).toThrow(/SCRAPER_CRON_ENABLED: is required; SCRAPER_DAILY_CRON: is required; SCRAPER_TIMEZONE: is required/);
    });

    it('accepts a real cron expression and time zone', () => {
      const env = validateEnv({ ...valid, SCRAPER_CRON_ENABLED: 'true', SCRAPER_DAILY_CRON: '30 2 * * *', SCRAPER_TIMEZONE: 'Asia/Ho_Chi_Minh' });
      expect(env).toMatchObject({ SCRAPER_CRON_ENABLED: true, SCRAPER_DAILY_CRON: '30 2 * * *', SCRAPER_TIMEZONE: 'Asia/Ho_Chi_Minh' });
    });

    it('rejects an invalid cron expression, time zone or flag', () => {
      expect(() => validateEnv({ ...valid, SCRAPER_DAILY_CRON: 'every day' })).toThrow(/SCRAPER_DAILY_CRON: must be a valid cron expression/);
      expect(() => validateEnv({ ...valid, SCRAPER_TIMEZONE: 'Mars/Base' })).toThrow(/SCRAPER_TIMEZONE: must be an IANA time zone/);
      expect(() => validateEnv({ ...valid, SCRAPER_CRON_ENABLED: 'yes' })).toThrow(/SCRAPER_CRON_ENABLED/);
    });
  });

  describe('admin, rate limit, migrations and removal settings', () => {
    it('names the missing variables', () => {
      const { ADMIN_API_TOKEN, CHAT_RATE_LIMIT_MAX, CHAT_RATE_LIMIT_WINDOW_MS, DATABASE_MIGRATIONS_RUN, SYNC_REMOVE_DELETED, ...rest } = valid;
      void [ADMIN_API_TOKEN, CHAT_RATE_LIMIT_MAX, CHAT_RATE_LIMIT_WINDOW_MS, DATABASE_MIGRATIONS_RUN, SYNC_REMOVE_DELETED];
      expect(() => validateEnv(rest)).toThrow(
        /DATABASE_MIGRATIONS_RUN: is required; ADMIN_API_TOKEN: is required; CHAT_RATE_LIMIT_MAX: is required; CHAT_RATE_LIMIT_WINDOW_MS: is required; SYNC_REMOVE_DELETED: is required/,
      );
    });

    it('needs an admin token of at least 16 characters', () => {
      expect(() => validateEnv({ ...valid, ADMIN_API_TOKEN: 'short' })).toThrow(/ADMIN_API_TOKEN/);
    });

    it('needs a positive rate limit and window', () => {
      expect(() => validateEnv({ ...valid, CHAT_RATE_LIMIT_MAX: '0' })).toThrow(/CHAT_RATE_LIMIT_MAX/);
      expect(() => validateEnv({ ...valid, CHAT_RATE_LIMIT_WINDOW_MS: '0' })).toThrow(/CHAT_RATE_LIMIT_WINDOW_MS/);
    });

    it('does not allow DATABASE_SYNCHRONIZE and DATABASE_MIGRATIONS_RUN together', () => {
      expect(() => validateEnv({ ...valid, DATABASE_SYNCHRONIZE: 'true', DATABASE_MIGRATIONS_RUN: 'true' })).toThrow(/DATABASE_MIGRATIONS_RUN: cannot be true together/);
      expect(validateEnv({ ...valid, DATABASE_SYNCHRONIZE: 'false', DATABASE_MIGRATIONS_RUN: 'true' }).DATABASE_MIGRATIONS_RUN).toBe(true);
    });

    it('only removes deleted articles after a full crawl (SCRAPER_MAX_ARTICLES=0)', () => {
      expect(() => validateEnv({ ...valid, SYNC_REMOVE_DELETED: 'true', SCRAPER_MAX_ARTICLES: '50' })).toThrow(/SYNC_REMOVE_DELETED: needs SCRAPER_MAX_ARTICLES=0/);
      expect(validateEnv({ ...valid, SYNC_REMOVE_DELETED: 'true', SCRAPER_MAX_ARTICLES: '0' }).SYNC_REMOVE_DELETED).toBe(true);
    });
  });

  describe('chat settings', () => {
    it('allows no history (0) but needs at least one search result and one listed conversation', () => {
      expect(validateEnv({ ...valid, CHAT_HISTORY_LIMIT: '0' }).CHAT_HISTORY_LIMIT).toBe(0);
      expect(() => validateEnv({ ...valid, CHAT_HISTORY_LIMIT: '-1' })).toThrow(/CHAT_HISTORY_LIMIT/);
      expect(() => validateEnv({ ...valid, CHAT_SEARCH_RESULTS: '0' })).toThrow(/CHAT_SEARCH_RESULTS/);
      expect(() => validateEnv({ ...valid, CHAT_CONVERSATIONS_LIMIT: '0' })).toThrow(/CHAT_CONVERSATIONS_LIMIT/);
    });

    it('names a missing model', () => {
      const { CHAT_MODEL, ...rest } = valid;
      void CHAT_MODEL;
      expect(() => validateEnv(rest)).toThrow(/CHAT_MODEL: is required/);
    });
  });

  describe('dashboard settings', () => {
    it('lists at least one recent sync', () => {
      expect(() => validateEnv({ ...valid, DASHBOARD_RECENT_SYNCS: '0' })).toThrow(/DASHBOARD_RECENT_SYNCS/);
      expect(validateEnv({ ...valid, DASHBOARD_RECENT_SYNCS: '10' }).DASHBOARD_RECENT_SYNCS).toBe(10);
    });
  });

  describe('scraper settings', () => {
    it('allows 0 articles (no limit) but not a negative number', () => {
      expect(validateEnv({ ...valid, SCRAPER_MAX_ARTICLES: '0' }).SCRAPER_MAX_ARTICLES).toBe(0);
      expect(() => validateEnv({ ...valid, SCRAPER_MAX_ARTICLES: '-1' })).toThrow(/SCRAPER_MAX_ARTICLES/);
    });

    it('rejects a page size above the 100 Zendesk allows, or below 1', () => {
      expect(() => validateEnv({ ...valid, SCRAPER_PAGE_SIZE: '101' })).toThrow(/SCRAPER_PAGE_SIZE/);
      expect(() => validateEnv({ ...valid, SCRAPER_PAGE_SIZE: '0' })).toThrow(/SCRAPER_PAGE_SIZE/);
    });

    it('needs at least one attempt and a positive timeout', () => {
      expect(() => validateEnv({ ...valid, SCRAPER_MAX_ATTEMPTS: '0' })).toThrow(/SCRAPER_MAX_ATTEMPTS/);
      expect(() => validateEnv({ ...valid, SCRAPER_TIMEOUT_MS: '0' })).toThrow(/SCRAPER_TIMEOUT_MS/);
    });

    it('requires SCRAPER_BASE_URL to be a URL', () => {
      expect(() => validateEnv({ ...valid, SCRAPER_BASE_URL: 'support.example.com' })).toThrow(/SCRAPER_BASE_URL/);
    });
  });

  describe('booleans', () => {
    it.each(['yes', '1', 'TRUE', 'on'])('rejects %s instead of guessing', (value) => {
      expect(() => validateEnv({ ...valid, DATABASE_SSL: value })).toThrow(/DATABASE_SSL/);
      expect(() => validateEnv({ ...valid, DATABASE_SYNCHRONIZE: value })).toThrow(/DATABASE_SYNCHRONIZE/);
    });

    it('accepts exactly true and false', () => {
      expect(validateEnv({ ...valid, DATABASE_SSL: 'true' }).DATABASE_SSL).toBe(true);
      expect(validateEnv({ ...valid, DATABASE_SYNCHRONIZE: 'false' }).DATABASE_SYNCHRONIZE).toBe(false);
    });
  });

  describe('DATABASE_URL', () => {
    const { DATABASE_HOST, DATABASE_PORT, DATABASE_USER, DATABASE_PASSWORD, DATABASE_NAME, ...withoutDiscrete } = valid;
    void [DATABASE_HOST, DATABASE_PORT, DATABASE_USER, DATABASE_PASSWORD, DATABASE_NAME];

    it('replaces the discrete settings when present', () => {
      const env = validateEnv({ ...withoutDiscrete, DATABASE_URL: 'postgres://u:p@host:5432/db' });
      expect(env.DATABASE_URL).toBe('postgres://u:p@host:5432/db');
      expect(env.DATABASE_HOST).toBeUndefined();
    });

    it('requires every discrete setting when absent, and says so', () => {
      expect(() => validateEnv(withoutDiscrete)).toThrow(
        /DATABASE_HOST: is required when DATABASE_URL is not set; DATABASE_PORT: is required when DATABASE_URL is not set/,
      );
    });

    it('still requires SSL and synchronize flags', () => {
      const { DATABASE_SSL, ...rest } = withoutDiscrete;
      void DATABASE_SSL;
      expect(() => validateEnv({ ...rest, DATABASE_URL: 'postgres://h/db' })).toThrow(/DATABASE_SSL: is required/);
    });
  });
});
