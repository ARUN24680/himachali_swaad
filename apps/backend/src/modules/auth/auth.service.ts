import { createHash, createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { maskEmail, maskPhone, normaliseEmail, type Role, type SessionUser } from '@pk/shared';
import bcrypt from 'bcryptjs';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { Db, Queryable } from '../../config/db';
import type { EmailOtpProvider } from '../../integrations/email/email-otp-provider';
import type { OtpProvider } from '../../integrations/sms/otp-provider';
import { AppError } from '../../utils/app-error';
import { audit } from '../audit/audit.service';
import * as repo from './auth.repository';
import { DEV_CUSTOMER_REFRESH_PREFIX, hashToken, newRefreshToken, type TokenService } from './auth.tokens';
import { currentTotp, decryptSecret, encryptSecret, newTotpSecret, totpUrl, verifyTotp } from './auth.totp';
import type { UserRow } from './auth.validation';

/** D-21 limits. */
export const OTP_TTL_SEC = 5 * 60;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_SEND_LIMIT = 3;
export const OTP_SEND_WINDOW_SEC = 10 * 60;
export const OTP_RESEND_AFTER_SEC = 30;
/** D-19 */
export const BCRYPT_COST = 12;
/**
 * Two tabs refreshing at the same moment both present the same token; the loser sees it already
 * rotated. Within this window that is a race, not theft — reject without revoking the family (D-48).
 */
export const REFRESH_RACE_GRACE_MS = 10_000;
/**
 * ADMIN idle timeout (audit 2026-11-03 M-8 / R-12): the admin console refreshes only when the
 * 15-min access token expires, so a refresh token's age is the time since the admin was last
 * active. Older than this → session ended, family revoked. Staff on the packing desk and
 * customers are not affected. Overridden by env ADMIN_IDLE_TIMEOUT_MIN.
 */
export const DEFAULT_ADMIN_IDLE_TIMEOUT_MIN = 30;
const TOTP_PENDING_TTL_SEC = 10 * 60;
/** Staff login lockout (Phase 10 §10.1, OWASP ASVS 2.2.1). */
export const LOGIN_MAX_FAILURES = 5;
const LOGIN_FAIL_WINDOW_SEC = 15 * 60;
const LOGIN_LOCK_SEC = 15 * 60;

// Constant-time path for unknown emails: compare against a real bcrypt hash of a random string.
const DUMMY_HASH = bcrypt.hashSync(randomUUID(), BCRYPT_COST);

export interface RequestContext {
  ip: string | null;
  userAgent: string | null;
}

export interface IssuedSession {
  user: SessionUser;
  pickupLocationIds: string[];
  accessToken: string;
  refreshToken: string;
}

export interface AuthServiceDeps {
  db: Db;
  redis: Redis;
  logger: Logger;
  tokens: TokenService;
  otpProvider: OtpProvider;
  /** Customer e-mail OTP delivery (D-66). */
  emailOtpProvider: EmailOtpProvider;
  /** HMAC key for OTP hashes in Redis. */
  otpPepper: string;
  /** 32-byte AES key for TOTP secrets at rest. */
  totpKey: Buffer;
  refreshTtlSec: number;
  /** ADMIN idle session timeout in minutes (see DEFAULT_ADMIN_IDLE_TIMEOUT_MIN). */
  adminIdleTimeoutMin?: number;
  /**
   * Dev-only (env OTP_DEV_STAFF_BYPASS_PHONES, refused in production): exact E.164 phones of active
   * KITCHEN_PARTNER users allowed to finish the customer OTP flow. Skips only the staff refusal —
   * the code is verified exactly as for everyone else.
   */
  otpDevStaffBypassPhones?: readonly string[];
  /**
   * Dev/testing fallback OTP (e.g. 123456), refused in production. If provided, it overrides random
   * code generation and matches on verify — for phone and e-mail OTP alike.
   */
  defaultOtp?: string;
}

interface OtpKeys {
  code: string;
  sends: string;
  cooldown: string;
}

const otpKeys = (phone: string): OtpKeys => ({
  code: `pk:otp:code:${phone}`,
  sends: `pk:otp:sends:${phone}`,
  cooldown: `pk:otp:cooldown:${phone}`,
});

/** E-mail OTP keys (D-66) carry a SHA-256 of the normalised address, not the address (PII). */
export const emailOtpKeys = (email: string): OtpKeys => {
  const id = createHash('sha256').update(normaliseEmail(email)).digest('hex');
  return {
    code: `pk:otp:email:code:${id}`,
    sends: `pk:otp:email:sends:${id}`,
    cooldown: `pk:otp:email:cooldown:${id}`,
  };
};

const STAFF: readonly Role[] = ['ADMIN', 'KITCHEN_PARTNER'];
const INVALID_LOGIN = 'Invalid email or password';
const INVALID_OTP = 'That code is incorrect or has expired. Request a new one.';

/** Short, non-reversible tag for logging which email failed without storing the email (PII). */
const emailTag = (email: string) => createHash('sha256').update(email.toLowerCase()).digest('hex').slice(0, 12);

/** Admin "force logout" (Phase 9 staff management): revoke every refresh-token family of a user. */
/** Admin password reset: lift a lockout for this e-mail at once (D-57 b). */
export async function clearLoginLock(redis: Redis, email: string): Promise<void> {
  await redis.del(`pk:login-lock:${emailTag(email)}`, `pk:login-fail:${emailTag(email)}`);
}

export const revokeAllSessions = (q: Queryable, userId: string) => repo.revokeAllForUser(q, userId);

export function toSessionUser(u: UserRow): SessionUser {
  return {
    id: u.id,
    role: u.role,
    fullName: u.full_name,
    phoneMasked: maskPhone(u.phone),
    email: u.email,
    totpEnabled: u.totp_secret_enc !== null,
  };
}

/** Worker job CLEANUP_REFRESH_TOKENS — no auth deps needed. */
export const cleanupRefreshTokens = (db: Queryable): Promise<number> => repo.deleteExpiredRefreshFamilies(db);

export function createAuthService(deps: AuthServiceDeps) {
  const { db, redis, tokens } = deps;
  const staffOtpBypass = new Set(deps.otpDevStaffBypassPhones ?? []);
  const adminIdleTimeoutMin = deps.adminIdleTimeoutMin ?? DEFAULT_ADMIN_IDLE_TIMEOUT_MIN;

  /** `subject` = the phone (E.164) or `email:<normalised address>`. */
  const otpHash = (subject: string, code: string) =>
    createHmac('sha256', deps.otpPepper).update(`${subject}:${code}`).digest('hex');

  /** Dev-only (D-57 i): an active KITCHEN_PARTNER whose phone is in OTP_DEV_STAFF_BYPASS_PHONES. */
  const isDevCustomer = (user: UserRow) =>
    user.is_active && user.role === 'KITCHEN_PARTNER' && user.phone !== null && staffOtpBypass.has(user.phone);

  /**
   * Creates a refresh-token row (new family unless one is given) and signs an access token.
   * `devCustomer`: the dev OTP bypass session — acts as CUSTOMER on the storefront (D-57 i).
   */
  async function issueSession(
    client: Queryable,
    user: UserRow,
    ctx: RequestContext,
    familyId: string = randomUUID(),
    devCustomer = false,
  ) {
    const refreshToken = (devCustomer ? DEV_CUSTOMER_REFRESH_PREFIX : '') + newRefreshToken();
    const refreshId = await repo.insertRefreshToken(client, {
      userId: user.id,
      familyId,
      tokenHash: hashToken(refreshToken),
      expiresAt: new Date(Date.now() + deps.refreshTtlSec * 1000),
      userAgent: ctx.userAgent?.slice(0, 300) ?? null,
      ip: ctx.ip,
    });
    if (devCustomer) {
      const accessToken = await tokens.signAccess({ userId: user.id, role: user.role, devCustomer: true });
      const sessionUser: SessionUser = { ...toSessionUser(user), role: 'CUSTOMER', totpEnabled: false };
      return { refreshId, session: { user: sessionUser, pickupLocationIds: [], accessToken, refreshToken } };
    }
    const pickupLocationIds = user.role === 'KITCHEN_PARTNER' ? await repo.listPickupLocationIds(client, user.id) : [];
    const accessToken = await tokens.signAccess({
      userId: user.id,
      role: user.role,
      pickupLocationIds,
      mfa: user.totp_secret_enc !== null,
    });
    return { refreshId, session: { user: toSessionUser(user), pickupLocationIds, accessToken, refreshToken } };
  }

  /**
   * Dev-only staff OTP bypass (D-57 i). Runs only after the code matched. The session is a CUSTOMER
   * session for this account (`dc` claim); the DB role stays KITCHEN_PARTNER and the staff login is
   * unaffected. ADMIN is never allowed here — that would skip password + TOTP.
   */
  async function devStaffBypassUser(client: Queryable, phone: string): Promise<UserRow | null> {
    if (!staffOtpBypass.has(phone)) return null;
    const user = await repo.findUserByPhone(client, phone);
    if (!user || !isDevCustomer(user)) return null;
    await repo.touchLastLogin(client, user.id);
    deps.logger.warn(
      { userId: user.id, role: user.role, phoneMasked: maskPhone(phone) },
      'DEV OTP staff bypass used (OTP_DEV_STAFF_BYPASS_PHONES) — never enable in production',
    );
    return user;
  }

  /**
   * Shared OTP issue path (phone + e-mail): 30 s resend cooldown, 3 sends / 10 min per identity,
   * 6-digit code stored only as an HMAC with a 5-min TTL (D-21, D-48 d). `deliver` runs outside any
   * DB transaction (D-30); a delivery failure drops the stored code.
   */
  async function issueOtp(
    keys: OtpKeys,
    subject: string,
    deliver: (code: string) => Promise<void>,
  ): Promise<{ sent: true; resendAfterSec: number }> {
    const cooldownSet = await redis.set(keys.cooldown, '1', 'EX', OTP_RESEND_AFTER_SEC, 'NX');
    if (cooldownSet === null) {
      const ttl = await redis.ttl(keys.cooldown);
      throw new AppError('RATE_LIMITED', 'Please wait before requesting another code.', {
        retryAfterSeconds: Math.max(ttl, 1),
      });
    }

    const sends = await redis.incr(keys.sends);
    if (sends === 1) await redis.expire(keys.sends, OTP_SEND_WINDOW_SEC);
    if (sends > OTP_SEND_LIMIT) {
      const ttl = await redis.ttl(keys.sends);
      throw new AppError('RATE_LIMITED', 'Too many codes requested. Try again later.', {
        retryAfterSeconds: Math.max(ttl, 1),
      });
    }

    const code = deps.defaultOtp ?? String(randomInt(0, 1_000_000)).padStart(6, '0');
    await redis
      .multi()
      .hset(keys.code, { hash: otpHash(subject, code), attempts: '0' })
      .expire(keys.code, OTP_TTL_SEC)
      .exec();

    try {
      await deliver(code);
    } catch {
      await redis.del(keys.code);
      throw new AppError('UPSTREAM_UNAVAILABLE', 'We could not send the code right now. Please try again.');
    }
    return { sent: true, resendAfterSec: OTP_RESEND_AFTER_SEC };
  }

  /**
   * Shared OTP check: max 5 attempts per code (counted atomically before comparing), constant-time
   * compare, the code is burned on success. DEFAULT_OTP (dev only) also matches. Throws OTP_INVALID.
   */
  async function consumeOtp(codeKey: string, subject: string, otp: string): Promise<void> {
    const stored = await redis.hget(codeKey, 'hash');
    const isDefaultMatch = Boolean(deps.defaultOtp && otp === deps.defaultOtp);

    if (!stored && !isDefaultMatch) throw new AppError('OTP_INVALID', INVALID_OTP);

    if (stored) {
      // Count the attempt before comparing, atomically — parallel guesses cannot exceed the limit
      const attempts = await redis.hincrby(codeKey, 'attempts', 1);
      if (attempts > OTP_MAX_ATTEMPTS) {
        await redis.del(codeKey);
        throw new AppError('OTP_INVALID', INVALID_OTP);
      }

      const matches = timingSafeEqual(Buffer.from(stored, 'hex'), Buffer.from(otpHash(subject, otp), 'hex'));
      if (!matches && !isDefaultMatch) {
        if (attempts >= OTP_MAX_ATTEMPTS) await redis.del(codeKey);
        throw new AppError('OTP_INVALID', INVALID_OTP);
      }
    }
    await redis.del(codeKey);
  }

  return {
    // ── Customer phone OTP (D-18, D-21) ─────────────────────────────────────
    /** Same response whether or not the phone is registered (no user enumeration). */
    async sendOtp(phone: string): Promise<{ sent: true; resendAfterSec: number }> {
      // OTP_PROVIDER=disabled (D-66): refuse before touching the cooldown / send counters
      if (deps.otpProvider.disabled) {
        throw new AppError(
          'UPSTREAM_UNAVAILABLE',
          'Phone sign-in is not available yet. Please sign in with your email.',
        );
      }
      return issueOtp(otpKeys(phone), phone, async (code) => {
        try {
          await deps.otpProvider.send(phone, code);
        } catch (err) {
          deps.logger.error({ err, provider: deps.otpProvider.name }, 'OTP delivery failed');
          throw err;
        }
      });
    },

    async verifyOtp(phone: string, otp: string, ctx: RequestContext): Promise<IssuedSession> {
      await consumeOtp(otpKeys(phone).code, phone, otp);
      return db.transaction(async (client) => {
        const customer = await repo.upsertCustomerByPhone(client, phone);
        if (customer) return (await issueSession(client, customer, ctx)).session;
        const devCustomer = await devStaffBypassUser(client, phone);
        // Staff or deactivated phone: never log in via OTP. Same message as a wrong code.
        if (!devCustomer) throw new AppError('OTP_INVALID', INVALID_OTP);
        return (await issueSession(client, devCustomer, ctx, undefined, true)).session;
      });
    },

    // ── Customer e-mail OTP (D-66) — same limits as phone (D-21, D-48 d) ─────
    /** Same response whether or not the e-mail is registered, or belongs to staff (no enumeration). */
    async sendEmailOtp(rawEmail: string): Promise<{ sent: true; resendAfterSec: number }> {
      const email = normaliseEmail(rawEmail);
      // HMAC subject is namespaced so a phone code can never verify an e-mail and vice versa
      return issueOtp(emailOtpKeys(email), `email:${email}`, async (code) => {
        try {
          await deps.emailOtpProvider.send(email, code);
        } catch (err) {
          // Never the code or the full address in logs; SMTP errors can echo the recipient, so log only the class
          deps.logger.error(
            {
              provider: deps.emailOtpProvider.name,
              emailMasked: maskEmail(email),
              errName: err instanceof Error ? err.name : typeof err,
              errCode: (err as { code?: unknown } | null)?.code ?? null,
              responseCode: (err as { responseCode?: unknown } | null)?.responseCode ?? null,
            },
            'email OTP delivery failed',
          );
          throw err;
        }
      });
    },

    async verifyEmailOtp(rawEmail: string, code: string, ctx: RequestContext): Promise<IssuedSession> {
      const email = normaliseEmail(rawEmail);
      await consumeOtp(emailOtpKeys(email).code, `email:${email}`, code);
      return db.transaction(async (client) => {
        // CUSTOMER only (D-48 a): a staff or deactivated e-mail is never opened via OTP — same answer as a wrong code
        const customer = await repo.upsertCustomerByEmail(client, email);
        if (!customer) {
          deps.logger.warn({ emailMasked: maskEmail(email) }, 'email OTP refused for a non-customer account');
          throw new AppError('OTP_INVALID', INVALID_OTP);
        }
        return (await issueSession(client, customer, ctx)).session;
      });
    },

    // ── Staff login (D-19) ───────────────────────────────────────────────────
    async staffLogin(
      input: { email: string; password: string; totp?: string },
      ctx: RequestContext,
    ): Promise<IssuedSession> {
      // Account lockout (Phase 10 §10.1): 5 failures in 15 min lock the e-mail for 15 min
      const lockKey = `pk:login-lock:${emailTag(input.email)}`;
      const failKey = `pk:login-fail:${emailTag(input.email)}`;
      const lockTtl = await redis.ttl(lockKey);
      if (lockTtl > 0) {
        throw new AppError('RATE_LIMITED', 'Too many failed sign-ins. Try again later.', {
          retryAfterSeconds: lockTtl,
        });
      }
      const user = await repo.findUserByEmail(db, input.email);
      const passwordOk = await bcrypt.compare(input.password, user?.password_hash ?? DUMMY_HASH);

      const failure = async (reason: string, u: UserRow | null) => {
        const fails = await redis.incr(failKey);
        if (fails === 1) await redis.expire(failKey, LOGIN_FAIL_WINDOW_SEC);
        if (fails >= LOGIN_MAX_FAILURES) {
          await redis.set(lockKey, '1', 'EX', LOGIN_LOCK_SEC);
          await redis.del(failKey);
        }
        await audit(db, {
          actorId: u?.id ?? null,
          action: 'STAFF_LOGIN_FAILED',
          entityType: 'user',
          entityId: u?.id ?? `email:${emailTag(input.email)}`,
          after: { reason },
          ip: ctx.ip,
        });
        deps.logger.warn({ reason, userId: u?.id, emailTag: emailTag(input.email) }, 'staff login failed');
      };

      if (!user || !passwordOk || !user.password_hash || !STAFF.includes(user.role) || !user.is_active) {
        const reason = !user
          ? 'unknown_email'
          : !passwordOk
            ? 'bad_password'
            : !user.is_active
              ? 'inactive'
              : 'not_staff';
        await failure(reason, user);
        throw new AppError('UNAUTHENTICATED', INVALID_LOGIN);
      }

      if (user.totp_secret_enc) {
        if (!input.totp) throw new AppError('TOTP_REQUIRED', 'Enter the code from your authenticator app.');
        if (!verifyTotp(decryptSecret(user.totp_secret_enc, deps.totpKey), input.totp)) {
          await failure('bad_totp', user);
          throw new AppError('UNAUTHENTICATED', 'That authentication code is incorrect.');
        }
      }

      await redis.del(failKey);
      return db.transaction(async (client) => {
        await repo.touchLastLogin(client, user.id);
        const { session } = await issueSession(client, user, ctx);
        await audit(client, {
          actorId: user.id,
          action: 'STAFF_LOGIN_SUCCESS',
          entityType: 'user',
          entityId: user.id,
          after: { role: user.role, totp: user.totp_secret_enc !== null },
          ip: ctx.ip,
        });
        return session;
      });
    },

    // ── Sessions (D-20) ──────────────────────────────────────────────────────
    /** Rotates the refresh token. A revoked token presented again ⇒ the whole family is revoked. */
    async refresh(rawToken: string, ctx: RequestContext): Promise<IssuedSession> {
      const outcome = await db.transaction(async (client) => {
        const row = await repo.findRefreshTokenForUpdate(client, hashToken(rawToken));
        if (!row) return { kind: 'unknown' as const };

        if (row.revoked_at) {
          const sinceRevoked = Date.now() - row.revoked_at.getTime();
          if (row.replaced_by_id && sinceRevoked < REFRESH_RACE_GRACE_MS) return { kind: 'race' as const };
          const revoked = await repo.revokeFamily(client, row.family_id);
          await audit(client, {
            actorId: row.user_id,
            action: 'TOKEN_REUSE_DETECTED',
            entityType: 'refresh_token_family',
            entityId: row.family_id,
            after: { revokedTokens: revoked, presentedTokenId: row.id },
            ip: ctx.ip,
          });
          return { kind: 'reuse' as const, userId: row.user_id, familyId: row.family_id };
        }

        if (row.expires_at.getTime() <= Date.now()) return { kind: 'expired' as const };

        const user = await repo.findUserById(client, row.user_id);
        // A dev-customer family ends as soon as the account leaves the bypass list (D-57 i)
        const devCustomer = rawToken.startsWith(DEV_CUSTOMER_REFRESH_PREFIX);
        if (!user || !user.is_active || (devCustomer && !isDevCustomer(user))) {
          await repo.revokeFamily(client, row.family_id);
          return { kind: 'inactive' as const };
        }

        // ADMIN idle timeout: this token was issued at the last refresh; too old = inactive admin
        const tokenAgeMs = Date.now() - row.created_at.getTime();
        if (user.role === 'ADMIN' && !devCustomer && tokenAgeMs > adminIdleTimeoutMin * 60_000) {
          const revoked = await repo.revokeFamily(client, row.family_id);
          await audit(client, {
            actorId: row.user_id,
            action: 'SESSION_IDLE_TIMEOUT',
            entityType: 'refresh_token_family',
            entityId: row.family_id,
            after: {
              revokedTokens: revoked,
              idleTimeoutMin: adminIdleTimeoutMin,
              tokenAgeSec: Math.floor(tokenAgeMs / 1000),
            },
            ip: ctx.ip,
          });
          return { kind: 'idle_timeout' as const, userId: row.user_id, familyId: row.family_id };
        }

        const { refreshId, session } = await issueSession(client, user, ctx, row.family_id, devCustomer);
        await repo.markRotated(client, row.id, refreshId);
        return { kind: 'ok' as const, session };
      });

      if (outcome.kind === 'ok') return outcome.session;
      if (outcome.kind === 'reuse') {
        deps.logger.warn(
          { userId: outcome.userId, familyId: outcome.familyId },
          'SECURITY refresh token reuse — family revoked',
        );
      }
      if (outcome.kind === 'idle_timeout') {
        deps.logger.info(
          { userId: outcome.userId, familyId: outcome.familyId, idleTimeoutMin: adminIdleTimeoutMin },
          'admin session ended after inactivity — family revoked',
        );
        throw new AppError(
          'UNAUTHENTICATED',
          'You were signed out after a period of inactivity. Please sign in again.',
          {
            reason: 'idle_timeout',
          },
        );
      }
      throw new AppError('UNAUTHENTICATED', 'Your session has ended. Please sign in again.', { reason: outcome.kind });
    },

    async logout(rawToken: string | undefined): Promise<void> {
      if (!rawToken) return;
      const row = await repo.findRefreshToken(db, hashToken(rawToken));
      if (row) await repo.revokeFamily(db, row.family_id);
    },

    async logoutAll(userId: string, ctx: RequestContext): Promise<void> {
      await db.transaction(async (client) => {
        const revoked = await repo.revokeAllForUser(client, userId);
        await audit(client, {
          actorId: userId,
          action: 'LOGOUT_ALL',
          entityType: 'user',
          entityId: userId,
          after: { revokedTokens: revoked },
          ip: ctx.ip,
        });
      });
    },

    async me(
      userId: string,
      opts: { devCustomer?: boolean } = {},
    ): Promise<{ user: SessionUser; pickupLocationIds: string[] }> {
      const user = await repo.findUserById(db, userId);
      if (!user || !user.is_active)
        throw new AppError('UNAUTHENTICATED', 'Your session has ended. Please sign in again.');
      if (opts.devCustomer) {
        if (!isDevCustomer(user))
          throw new AppError('UNAUTHENTICATED', 'Your session has ended. Please sign in again.');
        return { user: { ...toSessionUser(user), role: 'CUSTOMER', totpEnabled: false }, pickupLocationIds: [] };
      }
      const pickupLocationIds = user.role === 'KITCHEN_PARTNER' ? await repo.listPickupLocationIds(db, user.id) : [];
      return { user: toSessionUser(user), pickupLocationIds };
    },

    /** Revokes every session (including this one) and issues a fresh session for the caller. */
    async changePassword(userId: string, input: { currentPassword: string; newPassword: string }, ctx: RequestContext) {
      const user = await repo.findUserById(db, userId);
      if (!user?.password_hash || !STAFF.includes(user.role)) throw new AppError('FORBIDDEN', 'Not allowed.');
      if (!(await bcrypt.compare(input.currentPassword, user.password_hash))) {
        throw new AppError('UNAUTHENTICATED', 'Your current password is incorrect.');
      }
      const newHash = await bcrypt.hash(input.newPassword, BCRYPT_COST);
      return db.transaction(async (client) => {
        await repo.updatePasswordHash(client, user.id, newHash);
        const revoked = await repo.revokeAllForUser(client, user.id);
        await audit(client, {
          actorId: user.id,
          action: 'PASSWORD_CHANGED',
          entityType: 'user',
          entityId: user.id,
          after: { revokedTokens: revoked },
          ip: ctx.ip,
        });
        return (await issueSession(client, user, ctx)).session;
      });
    },

    // ── ADMIN TOTP 2FA (D-19) — enforcement switches on in Phase 10 ──────────
    async totpSetup(userId: string): Promise<{ otpauthUrl: string }> {
      const user = await repo.findUserById(db, userId);
      if (!user || user.role !== 'ADMIN') throw new AppError('FORBIDDEN', 'Not allowed.');
      const secret = newTotpSecret();
      // Pending until the admin proves the authenticator works (totpVerify)
      await redis.set(`pk:totp:pending:${userId}`, encryptSecret(secret, deps.totpKey), 'EX', TOTP_PENDING_TTL_SEC);
      return { otpauthUrl: totpUrl(secret, user.email ?? user.id) };
    },

    async totpVerify(
      userId: string,
      code: string,
      ctx: RequestContext,
    ): Promise<{ enabled: true; accessToken: string }> {
      const pendingKey = `pk:totp:pending:${userId}`;
      const pending = await redis.get(pendingKey);
      if (!pending) throw new AppError('VALIDATION_ERROR', 'Setup expired. Start two-factor setup again.');
      if (!verifyTotp(decryptSecret(pending, deps.totpKey), code)) {
        throw new AppError('VALIDATION_ERROR', 'That code is incorrect. Check your authenticator app and try again.');
      }
      await db.transaction(async (client) => {
        await repo.setTotpSecret(client, userId, pending);
        await audit(client, {
          actorId: userId,
          action: 'TOTP_ENROLLED',
          entityType: 'user',
          entityId: userId,
          ip: ctx.ip,
        });
      });
      await redis.del(pendingKey);
      // Fresh access token carrying `mfa` so the admin console opens without signing in again
      const accessToken = await tokens.signAccess({ userId, role: 'ADMIN', mfa: true });
      return { enabled: true, accessToken };
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;

/** Re-exported for tests that need to act as an authenticator app. */
export { currentTotp };
