import { describe, expect, it } from 'vitest';
import { devLanOriginsEnabled, EnvValidationError, parseEnv } from '../../src/config/env';

const valid = {
  DATABASE_URL: 'postgres://pk:pw@localhost:5433/pahadi_khatki',
  REDIS_URL: 'redis://localhost:6380',
  APP_ORIGINS: 'http://localhost:3000, http://localhost:5173',
  COOKIE_DOMAIN: 'localhost',
  JWT_SECRET: 'x'.repeat(32),
  TOTP_ENC_KEY: Buffer.alloc(32, 7).toString('base64'),
};

describe('parseEnv', () => {
  it('parses a valid environment and applies defaults', () => {
    const env = parseEnv(valid);
    expect(env.DB_POOL_MAX).toBe(10);
    expect(env.PORT).toBe(4000);
    expect(env.PROCESS_NAME).toBe('pk-api');
    expect(env.APP_ORIGINS).toEqual(['http://localhost:3000', 'http://localhost:5173']);
    expect(env.SENTRY_DSN).toBeUndefined();
    expect(env.TRUST_PROXY).toBe(false);
  });

  it('fails with a readable message listing every missing variable', () => {
    const run = () => parseEnv({});
    expect(run).toThrow(EnvValidationError);
    try {
      run();
    } catch (err) {
      const message = (err as Error).message;
      for (const key of ['DATABASE_URL', 'REDIS_URL', 'APP_ORIGINS', 'COOKIE_DOMAIN', 'JWT_SECRET']) {
        expect(message).toContain(key);
      }
    }
  });

  it('rejects invalid values without echoing them', () => {
    const secret = 'too-short-secret';
    try {
      parseEnv({ ...valid, JWT_SECRET: secret, DATABASE_URL: 'mysql://nope', DB_POOL_MAX: '0' });
      expect.unreachable();
    } catch (err) {
      const e = err as EnvValidationError;
      expect(e.issues.some((i) => i.startsWith('JWT_SECRET'))).toBe(true);
      expect(e.issues.some((i) => i.startsWith('DATABASE_URL'))).toBe(true);
      expect(e.issues.some((i) => i.startsWith('DB_POOL_MAX'))).toBe(true);
      expect(e.message).not.toContain(secret);
    }
  });

  it('forbids the mock OTP provider in production and requires MSG91 credentials', () => {
    expect(() => parseEnv({ ...valid, NODE_ENV: 'production', OTP_PROVIDER: 'mock' })).toThrow(/OTP_PROVIDER/);
    expect(() => parseEnv({ ...valid, OTP_PROVIDER: 'msg91' })).toThrow(/MSG91_AUTH_KEY/);
    expect(() => parseEnv({ ...valid, TOTP_ENC_KEY: 'c2hvcnQ=' })).toThrow(/TOTP_ENC_KEY/);
  });

  it('OTP_DEV_STAFF_BYPASS_PHONES: empty by default, E.164 only, refused in production', () => {
    expect(parseEnv(valid).OTP_DEV_STAFF_BYPASS_PHONES).toEqual([]);
    expect(
      parseEnv({ ...valid, OTP_DEV_STAFF_BYPASS_PHONES: ' +919000000101 , +919000000102' }).OTP_DEV_STAFF_BYPASS_PHONES,
    ).toEqual(['+919000000101', '+919000000102']);
    expect(() => parseEnv({ ...valid, OTP_DEV_STAFF_BYPASS_PHONES: '9000000101' })).toThrow(
      /OTP_DEV_STAFF_BYPASS_PHONES/,
    );
    const prod = {
      ...valid,
      NODE_ENV: 'production',
      OTP_PROVIDER: 'msg91',
      MSG91_AUTH_KEY: 'k',
      MSG91_OTP_TEMPLATE_ID: 't',
    };
    const prodIssues = (extra: Record<string, string>) => {
      try {
        parseEnv({ ...prod, ...extra });
        return [];
      } catch (err) {
        return (err as EnvValidationError).issues;
      }
    };
    expect(
      prodIssues({ OTP_DEV_STAFF_BYPASS_PHONES: '+919000000101' }).some((i) =>
        i.startsWith('OTP_DEV_STAFF_BYPASS_PHONES'),
      ),
    ).toBe(true);
    expect(
      prodIssues({ OTP_DEV_STAFF_BYPASS_PHONES: '' }).some((i) => i.startsWith('OTP_DEV_STAFF_BYPASS_PHONES')),
    ).toBe(false);
  });

  it('DEFAULT_OTP: allows 6-digit OTP outside production, rejects invalid formats, and refuses in production', () => {
    expect(parseEnv({ ...valid, DEFAULT_OTP: '123456' }).DEFAULT_OTP).toBe('123456');
    expect(() => parseEnv({ ...valid, DEFAULT_OTP: '1234' })).toThrow(/DEFAULT_OTP/);
    expect(() => parseEnv({ ...valid, DEFAULT_OTP: 'abcdef' })).toThrow(/DEFAULT_OTP/);

    const prodIssues = (overrides: Record<string, string>) => {
      try {
        parseEnv({
          ...valid,
          NODE_ENV: 'production',
          OTP_PROVIDER: 'msg91',
          MSG91_AUTH_KEY: 'k',
          MSG91_OTP_TEMPLATE_ID: 't',
          STORAGE_DRIVER: 's3',
          AWS_REGION: 'ap-south-1',
          AWS_ACCESS_KEY_ID: 'k',
          AWS_SECRET_ACCESS_KEY: 's',
          AWS_S3_BUCKET_NAME: 'b',
          ...overrides,
        });
        return [];
      } catch (err) {
        return (err as EnvValidationError).issues;
      }
    };
    expect(prodIssues({ DEFAULT_OTP: '123456' }).some((i) => i.startsWith('DEFAULT_OTP'))).toBe(true);
  });

  it('ADMIN_IDLE_TIMEOUT_MIN: default 30, integer within 5–720, and longer than the access-token TTL', () => {
    expect(parseEnv(valid).ADMIN_IDLE_TIMEOUT_MIN).toBe(30);
    expect(parseEnv({ ...valid, ADMIN_IDLE_TIMEOUT_MIN: '120' }).ADMIN_IDLE_TIMEOUT_MIN).toBe(120);
    for (const bad of ['4', '721', '0', '-5', '12.5', 'abc']) {
      expect(() => parseEnv({ ...valid, ADMIN_IDLE_TIMEOUT_MIN: bad }), bad).toThrow(/ADMIN_IDLE_TIMEOUT_MIN/);
    }
    // 10 min idle with a 15 min access token would sign an active admin out on every refresh
    expect(() => parseEnv({ ...valid, ADMIN_IDLE_TIMEOUT_MIN: '10', ACCESS_TOKEN_TTL_SEC: '900' })).toThrow(
      /ADMIN_IDLE_TIMEOUT_MIN/,
    );
    expect(
      parseEnv({ ...valid, ADMIN_IDLE_TIMEOUT_MIN: '10', ACCESS_TOKEN_TTL_SEC: '300' }).ADMIN_IDLE_TIMEOUT_MIN,
    ).toBe(10);
  });

  it('DEV_ALLOW_LAN_ORIGINS: on by default in development only, never in test/production, refused =true in production', () => {
    expect(devLanOriginsEnabled(parseEnv(valid))).toBe(true); // NODE_ENV defaults to development
    expect(devLanOriginsEnabled(parseEnv({ ...valid, NODE_ENV: 'development', DEV_ALLOW_LAN_ORIGINS: 'false' }))).toBe(
      false,
    );
    expect(devLanOriginsEnabled(parseEnv({ ...valid, NODE_ENV: 'test' }))).toBe(false);
    expect(devLanOriginsEnabled(parseEnv({ ...valid, NODE_ENV: 'test', DEV_ALLOW_LAN_ORIGINS: 'true' }))).toBe(false);
    expect(devLanOriginsEnabled({ NODE_ENV: 'production', DEV_ALLOW_LAN_ORIGINS: undefined })).toBe(false);
    expect(devLanOriginsEnabled({ NODE_ENV: 'production', DEV_ALLOW_LAN_ORIGINS: 'true' })).toBe(false);
    expect(() => parseEnv({ ...valid, DEV_ALLOW_LAN_ORIGINS: 'yes' })).toThrow(/DEV_ALLOW_LAN_ORIGINS/);

    const prodIssues = (extra: Record<string, string>) => {
      try {
        parseEnv({ ...valid, NODE_ENV: 'production', ...extra });
        return [];
      } catch (err) {
        return (err as EnvValidationError).issues;
      }
    };
    expect(prodIssues({ DEV_ALLOW_LAN_ORIGINS: 'true' }).some((i) => i.startsWith('DEV_ALLOW_LAN_ORIGINS'))).toBe(true);
    expect(prodIssues({ DEV_ALLOW_LAN_ORIGINS: 'false' }).some((i) => i.startsWith('DEV_ALLOW_LAN_ORIGINS'))).toBe(
      false,
    );
    expect(prodIssues({}).some((i) => i.startsWith('DEV_ALLOW_LAN_ORIGINS'))).toBe(false);
  });

  it('treats an empty SENTRY_DSN as unset', () => {
    expect(parseEnv({ ...valid, SENTRY_DSN: '' }).SENTRY_DSN).toBeUndefined();
  });
});

describe('parseEnv — storage & revalidation (Phase 3)', () => {
  it('defaults to local storage outside production and refuses it in production', () => {
    expect(parseEnv(valid).STORAGE_DRIVER).toBe('local');
    expect(() =>
      parseEnv({
        ...valid,
        NODE_ENV: 'production',
        OTP_PROVIDER: 'msg91',
        MSG91_AUTH_KEY: 'k',
        MSG91_OTP_TEMPLATE_ID: 't',
      }),
    ).toThrow(/STORAGE_DRIVER/);
  });

  it('requires every R2 variable for the r2 driver', () => {
    expect(() =>
      parseEnv({ ...valid, STORAGE_DRIVER: 'r2', R2_ENDPOINT: 'https://x.r2.cloudflarestorage.com' }),
    ).toThrow(/R2_ENDPOINT/);
  });

  it('requires the revalidate URL and secret together', () => {
    expect(() => parseEnv({ ...valid, STOREFRONT_REVALIDATE_URL: 'http://localhost:3000/api/revalidate' })).toThrow(
      /REVALIDATE_SECRET/,
    );
  });
});

describe('parseEnv — e-mail OTP (D-66)', () => {
  const issuesOf = (extra: Record<string, string>) => {
    try {
      parseEnv({ ...valid, ...extra });
      return [];
    } catch (err) {
      return (err as EnvValidationError).issues;
    }
  };
  const smtp = {
    EMAIL_PROVIDER: 'smtp',
    SMTP_HOST: 'smtp.gmail.com',
    SMTP_USER: 'store@gmail.com',
    SMTP_PASS: 'abcd efgh ijkl mnop',
    EMAIL_FROM: 'Pahadi Khatki <store@gmail.com>',
  };

  it('defaults to the mock provider on port 465 outside production', () => {
    const env = parseEnv(valid);
    expect(env.EMAIL_PROVIDER).toBe('mock');
    expect(env.SMTP_PORT).toBe(465);
  });

  it('refuses EMAIL_PROVIDER=mock in production (like OTP_PROVIDER / SMS_PROVIDER)', () => {
    expect(issuesOf({ NODE_ENV: 'production' }).some((i) => i.startsWith('EMAIL_PROVIDER'))).toBe(true);
    expect(issuesOf({ NODE_ENV: 'production', ...smtp }).some((i) => i.startsWith('EMAIL_PROVIDER'))).toBe(false);
  });

  it('smtp needs host, user, password and From; the App Password loses its spaces; values are never echoed', () => {
    const missing = issuesOf({ EMAIL_PROVIDER: 'smtp', SMTP_PASS: 'super-secret-pass' });
    expect(missing.some((i) => i.startsWith('SMTP_HOST'))).toBe(true);
    expect(missing.join('\n')).not.toContain('super-secret-pass');
    const env = parseEnv({ ...valid, ...smtp, SMTP_PORT: '587' });
    expect(env.SMTP_PASS).toBe('abcdefghijklmnop');
    expect(env.SMTP_PORT).toBe(587);
  });

  it('OTP_PROVIDER=disabled is accepted in production (phone OTP off until DLT)', () => {
    expect(
      issuesOf({ NODE_ENV: 'production', OTP_PROVIDER: 'disabled' }).some((i) => i.startsWith('OTP_PROVIDER')),
    ).toBe(false);
  });
});
