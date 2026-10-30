import { assertValidEnv } from './env';

const secret = 'x'.repeat(32);

describe('assertValidEnv', () => {
  it('accepts an empty environment (every var has a default)', () => {
    expect(() => assertValidEnv({})).not.toThrow();
  });

  it('accepts the Compose configuration', () => {
    expect(() =>
      assertValidEnv({
        DATABASE_URL: 'postgresql://shiftswap:shiftswap@db:5432/shiftswap',
        SEED_ON_START: 'true',
        SMTP_HOST: 'mailpit',
        AUTH_SECRET_FILE: '/data/auth-secret.env',
        TRUSTED_ORIGINS: 'http://127.0.0.1:5173',
        CODESPACE_NAME: '',
        GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: '',
        BETTER_AUTH_SECRET: secret,
      }),
    ).not.toThrow();
  });

  it('accepts a Codespace and the test setup', () => {
    expect(() =>
      assertValidEnv({
        NODE_ENV: 'test',
        PORT: '3000',
        CODESPACE_NAME: 'bashlenix-abc123',
        GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: 'app.github.dev',
        ALLOW_CODESPACE_ORIGINS: 'false',
        TRUSTED_ORIGINS: 'http://web:5173, https://example.com',
        MAIL_TRANSPORT: 'json',
        SMTP_PORT: '1025',
        IMPORT_TX_TIMEOUT_MS: '300',
        DATABASE_URL: 'postgres://u:p@localhost:5433/shiftswap_test',
      }),
    ).not.toThrow();
  });

  it('treats empty values as unset where the reader does too', () => {
    expect(() =>
      assertValidEnv({
        SEED_ON_START: '',
        ALLOW_CODESPACE_ORIGINS: '',
        TRUSTED_ORIGINS: '',
        IMPORT_TX_TIMEOUT_MS: '',
      }),
    ).not.toThrow();
  });

  it('ignores env vars it does not know', () => {
    expect(() => assertValidEnv({ HOME: '/home/node', PATH: '/usr/bin' })).not.toThrow();
  });

  it.each([
    ['NODE_ENV', 'prod'],
    ['PORT', 'abc'],
    ['PORT', '70000'],
    ['PORT', '30.5'],
    ['DATABASE_URL', 'mysql://u:p@db/x'],
    ['DATABASE_URL', 'not a url'],
    ['BETTER_AUTH_SECRET', 'short'],
    ['SEED_ON_START', 'yes'],
    ['ALLOW_CODESPACE_ORIGINS', 'TRUE'],
    ['TRUSTED_ORIGINS', 'http://web:5173/'],
    ['TRUSTED_ORIGINS', 'http://web:5173,web:5173/app'],
    ['CODESPACE_NAME', 'Has Spaces'],
    ['MAIL_TRANSPORT', 'sendmail'],
    ['SMTP_PORT', '0'],
    ['SMTP_PORT', ''],
    ['PORT', ''],
    ['SMTP_HOST', ''],
    ['DATABASE_URL', ''],
    ['IMPORT_TX_TIMEOUT_MS', '50'],
    ['IMPORT_TX_TIMEOUT_MS', 'abc'],
  ])('rejects %s=%s and names the variable', (name, value) => {
    expect(() => assertValidEnv({ [name]: value })).toThrow(
      new RegExp(`^Invalid environment: ${name} `),
    );
  });

  it('lists every problem in one error', () => {
    expect(() => assertValidEnv({ PORT: 'abc', SEED_ON_START: 'yes' })).toThrow(
      /PORT .*; SEED_ON_START /,
    );
  });

  it('never puts the value in the message', () => {
    expect(() => assertValidEnv({ BETTER_AUTH_SECRET: 'leaky-secret' })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('leaky-secret') }),
    );
  });
});
