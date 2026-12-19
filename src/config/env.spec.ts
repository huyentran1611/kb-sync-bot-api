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
