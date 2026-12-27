import type { AuthConfig } from '../app';
import {
  MockEmailOtpProvider,
  SmtpEmailOtpProvider,
  type EmailOtpProvider,
} from '../integrations/email/email-otp-provider';
import {
  DisabledOtpProvider,
  MockOtpProvider,
  Msg91OtpProvider,
  type OtpProvider,
} from '../integrations/sms/otp-provider';
import { OTP_TTL_SEC } from '../modules/auth/auth.service';
import type { Env } from './env';

/** Translates validated env into the auth dependencies (D-20 cookies, D-21 OTP provider). */
export function authConfigFromEnv(env: Env): AuthConfig {
  const otpProvider: OtpProvider =
    env.OTP_PROVIDER === 'msg91'
      ? new Msg91OtpProvider({ authKey: env.MSG91_AUTH_KEY!, templateId: env.MSG91_OTP_TEMPLATE_ID! })
      : env.OTP_PROVIDER === 'disabled'
        ? new DisabledOtpProvider()
        : new MockOtpProvider({ echoToConsole: env.NODE_ENV === 'development' });

  // env.ts guarantees the SMTP settings when EMAIL_PROVIDER=smtp and refuses mock in production
  const emailOtpProvider: EmailOtpProvider =
    env.EMAIL_PROVIDER === 'smtp'
      ? new SmtpEmailOtpProvider({
          host: env.SMTP_HOST!,
          port: env.SMTP_PORT,
          user: env.SMTP_USER!,
          pass: env.SMTP_PASS!,
          from: env.EMAIL_FROM!,
          validMinutes: OTP_TTL_SEC / 60,
          storefrontUrl: env.STOREFRONT_PUBLIC_URL,
        })
      : new MockEmailOtpProvider({ echoToConsole: env.NODE_ENV === 'development' });

  return {
    jwtSecret: env.JWT_SECRET,
    totpKey: Buffer.from(env.TOTP_ENC_KEY, 'base64'),
    adminTotpRequired: env.NODE_ENV === 'production' || env.ADMIN_TOTP_REQUIRED === 'true',
    otpProvider,
    emailOtpProvider,
    // Belt and braces: env validation already refuses a non-empty list in production
    otpDevStaffBypassPhones: env.NODE_ENV === 'production' ? [] : env.OTP_DEV_STAFF_BYPASS_PHONES,
    defaultOtp: env.DEFAULT_OTP,
    adminIdleTimeoutMin: env.ADMIN_IDLE_TIMEOUT_MIN,
    cookies: {
      // Host-only cookie on localhost; `.pahadikhatki.in` in staging/prod so admin + storefront share the API session
      domain: env.COOKIE_DOMAIN === 'localhost' ? undefined : env.COOKIE_DOMAIN,
      secure: env.NODE_ENV === 'production',
      accessTtlSec: env.ACCESS_TOKEN_TTL_SEC,
      refreshTtlSec: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60,
    },
  };
}
