import { validateEnv } from './env.js';

const valid = { NODE_ENV: 'development', PORT: '8080', CORS_ORIGIN: 'https://app.example.com' };

describe('validateEnv', () => {
  it('parses a complete configuration', () => {
    expect(validateEnv(valid)).toEqual({ NODE_ENV: 'development', PORT: 8080, CORS_ORIGIN: 'https://app.example.com' });
  });

  it('has no defaults: every variable is required', () => {
    expect(() => validateEnv({})).toThrow(/NODE_ENV: is required; PORT: is required; CORS_ORIGIN: is required/);
  });

  it.each(['NODE_ENV', 'PORT', 'CORS_ORIGIN'])('names the missing variable %s', (name) => {
    const { [name]: _removed, ...rest } = valid as Record<string, string>;
    expect(() => validateEnv(rest)).toThrow(new RegExp(`${name}: is required`));
  });

  it('treats empty values as missing, not as a default', () => {
    expect(() => validateEnv({ ...valid, PORT: '' })).toThrow(/PORT: is required/);
  });

  it('ignores unrelated variables', () => {
    expect(validateEnv({ ...valid, PATH: '/usr/bin' }).PORT).toBe(8080);
  });

  it('rejects invalid values with a readable message', () => {
    expect(() => validateEnv({ ...valid, PORT: 'abc' })).toThrow(/Invalid environment configuration: PORT/);
    expect(() => validateEnv({ ...valid, PORT: 'abc' })).not.toThrow(/is required/);
    expect(() => validateEnv({ ...valid, PORT: '-1' })).toThrow(/PORT/);
    expect(() => validateEnv({ ...valid, NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });
});
