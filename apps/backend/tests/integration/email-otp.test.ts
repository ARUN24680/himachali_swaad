import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { EmailOtpProvider } from '../../src/integrations/email/email-otp-provider';
import { DisabledOtpProvider } from '../../src/integrations/sms/otp-provider';
import type { MockPaymentGateway } from '../../src/integrations/razorpay/mock';
import { emailOtpKeys, OTP_TTL_SEC } from '../../src/modules/auth/auth.service';
import { as, catalogActors } from '../helpers/catalog';
import { liveProduct, nextIp, orderBody, placeOrder, uniquePhone } from '../helpers/checkout';
import { createStaff } from '../helpers/factories';
import { confirmedOrder } from '../helpers/logistics';
import { emailOtpLogin, jarFrom, otpLogin } from '../helpers/session';
import { buildTestApp, fromBrowser, testAuthConfig, testGateway } from '../helpers/test-app';
import { capturingLogger } from '../helpers/test-logger';
import { createTestDb, type TestDb } from '../helpers/test-db';

/** D-66: customer e-mail OTP login (same rules as phone OTP, D-21 / D-48) + My Orders by verified e-mail. */
let t: TestDb;
let redis: Redis;
let app: FastifyInstance;
let gateway: MockPaymentGateway;
let actors: Awaited<ReturnType<typeof catalogActors>>;
const auth = testAuthConfig();
const codeFor = (email: string) => auth.emailOtpProvider.lastCodeFor(email);
const uniqueEmail = () => `cust-${randomBytes(5).toString('hex')}@example.com`;

const send = (email: string, ip = nextIp(), a: FastifyInstance = app) =>
  a.inject({
    method: 'POST',
    url: '/api/v1/auth/email-otp/send',
    headers: fromBrowser(),
    payload: { email },
    remoteAddress: ip,
  });
const verify = (email: string, code: string, ip = nextIp(), a: FastifyInstance = app) =>
  a.inject({
    method: 'POST',
    url: '/api/v1/auth/email-otp/verify',
    headers: fromBrowser(),
    payload: { email, code },
    remoteAddress: ip,
  });
const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

beforeAll(async () => {
  t = await createTestDb();
  redis = new Redis(inject('redisUrl'), { maxRetriesPerRequest: null });
  gateway = testGateway(redis);
  app = await buildTestApp({ db: t.db, redis }, { auth, gateway });
  actors = await catalogActors(app, t.db);
});
afterAll(async () => {
  await app.close();
  await redis.quit();
  await t.destroy();
});

describe('POST /auth/email-otp/send + /verify (D-66)', () => {
  it('logs a new e-mail in as an e-mail-only CUSTOMER with httpOnly cookies; address is normalised', async () => {
    const email = uniqueEmail();
    const sent = await send(`  ${email.toUpperCase()} `);
    expect(sent.statusCode).toBe(200);
    expect(sent.json().data).toEqual({ sent: true, resendAfterSec: 30 });
    const code = codeFor(email)!;
    expect(code).toMatch(/^\d{6}$/);

    const res = await verify(email.toUpperCase(), code);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.user).toMatchObject({ role: 'CUSTOMER', email, phoneMasked: null, totpEnabled: false });
    const jar = jarFrom(res);
    expect(jar.pk_at).toBeTruthy();
    expect(jar.pk_rt).toBeTruthy();
    const rawCookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
    expect(rawCookies.every((c) => /HttpOnly/i.test(c))).toBe(true);

    const me = await as(app, jar).get('/api/v1/auth/me');
    expect(me.json().data.user).toMatchObject({ role: 'CUSTOMER', email });
    const row = await t.db.query('SELECT phone, email, role FROM users WHERE email = $1', [email]);
    expect(row.rows).toEqual([{ phone: null, email, role: 'CUSTOMER' }]);

    // Second login → same account (upsert), code is single-use
    expect((await verify(email, code)).json().error.code).toBe('OTP_INVALID');
    await redis.del(emailOtpKeys(email).cooldown); // skip the 30 s resend cooldown
    const again = await emailOtpLogin(app, email, codeFor);
    expect(again.res.json().data.user.id).toBe(res.json().data.user.id);
  });

  it('stores only an HMAC of the code under a hashed key, with a 5-minute TTL', async () => {
    const email = uniqueEmail();
    await send(email);
    const code = codeFor(email)!;
    const key = emailOtpKeys(email).code;
    expect(key).not.toContain(email);
    expect(key).not.toContain(email.split('@')[0]!);
    const stored = await redis.hgetall(key);
    expect(stored.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(code);
    const ttl = await redis.ttl(key);
    expect(ttl).toBeGreaterThan(OTP_TTL_SEC - 5);
    expect(ttl).toBeLessThanOrEqual(OTP_TTL_SEC);
  });

  it('rejects a wrong code, an expired code and a malformed request', async () => {
    const email = uniqueEmail();
    await send(email);
    const code = codeFor(email)!;
    const bad = await verify(email, wrong(code));
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('OTP_INVALID');
    expect(jarFrom(bad).pk_at).toBeUndefined();

    await redis.del(emailOtpKeys(email).code); // what Redis does when the 5-min TTL runs out
    expect((await verify(email, code)).json().error.code).toBe('OTP_INVALID');

    expect((await send('not-an-email')).json().error.code).toBe('VALIDATION_ERROR');
    expect((await verify(email, '12345')).json().error.code).toBe('VALIDATION_ERROR');
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/email-otp/verify',
          headers: fromBrowser(),
          payload: { email, otp: code }, // phone-OTP field name is not accepted here
          remoteAddress: nextIp(),
        })
      ).statusCode,
    ).toBe(400);
  });

  it('invalidates the code after 5 wrong attempts — the 6th fails even with the right code', async () => {
    const email = uniqueEmail();
    await send(email);
    const code = codeFor(email)!;
    for (let i = 0; i < 5; i++) expect((await verify(email, wrong(code))).json().error.code).toBe('OTP_INVALID');
    const sixth = await verify(email, code);
    expect(sixth.statusCode).toBe(400);
    expect(sixth.json().error.code).toBe('OTP_INVALID');
    expect(await redis.exists(emailOtpKeys(email).code)).toBe(0);
  });

  it('enforces the 30-second resend cooldown (429 + Retry-After)', async () => {
    const email = uniqueEmail();
    expect((await send(email)).statusCode).toBe(200);
    const again = await send(email.toUpperCase()); // same address after normalisation
    expect(again.statusCode).toBe(429);
    expect(again.json().error.code).toBe('RATE_LIMITED');
    expect(again.json().error.details.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('limits sends to 3 per e-mail per 10 minutes (4th → 429)', async () => {
    const email = uniqueEmail();
    for (let i = 0; i < 3; i++) {
      await redis.del(emailOtpKeys(email).cooldown); // skip the 30 s resend cooldown
      expect((await send(email)).statusCode).toBe(200);
    }
    await redis.del(emailOtpKeys(email).cooldown);
    const fourth = await send(email);
    expect(fourth.statusCode).toBe(429);
    expect(fourth.json().error.code).toBe('RATE_LIMITED');
    expect(Number(fourth.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('limits sends per IP (10 / 10 min)', async () => {
    const ip = nextIp();
    for (let i = 0; i < 10; i++) expect((await send(uniqueEmail(), ip)).statusCode).toBe(200);
    const eleventh = await send(uniqueEmail(), ip);
    expect(eleventh.statusCode).toBe(429);
    expect(eleventh.json().error.code).toBe('RATE_LIMITED');
  });

  it('never opens a staff or deactivated account via e-mail OTP; send answers the same (no enumeration)', async () => {
    const admin = await createStaff(t.db, { role: 'ADMIN' });
    const partner = await createStaff(t.db, { role: 'KITCHEN_PARTNER' });
    const inactive = uniqueEmail();
    await t.db.query(`INSERT INTO users (email, role, is_active) VALUES ($1, 'CUSTOMER', FALSE)`, [inactive]);

    const unknown = (await send(uniqueEmail())).json();
    for (const email of [admin.email, partner.email, inactive]) {
      const s = await send(email.toUpperCase());
      expect(s.statusCode).toBe(200);
      expect(s.json().data).toEqual(unknown.data);
      const res = await verify(email, codeFor(email.toLowerCase())!);
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('OTP_INVALID');
      expect(jarFrom(res).pk_at).toBeUndefined();
    }
    const roles = await t.db.query('SELECT role, is_active, last_login_at FROM users WHERE id = $1', [admin.id]);
    expect(roles.rows[0]).toMatchObject({ role: 'ADMIN', is_active: true, last_login_at: null });
  });

  it('a phone code cannot verify an e-mail (separate HMAC namespace)', async () => {
    const email = uniqueEmail();
    await send(email);
    const stored = (await redis.hget(emailOtpKeys(email).code, 'hash'))!;
    expect(stored).toBeTruthy();
    // same code issued for a phone has a different hash
    const phone = uniquePhone();
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/otp/send',
      headers: fromBrowser(),
      payload: { phone },
      remoteAddress: nextIp(),
    });
    expect(await redis.hget(`pk:otp:code:${phone}`, 'hash')).not.toBe(stored);
  });
});

describe('e-mail OTP delivery + config', () => {
  it('SMTP failure → 503 UPSTREAM_UNAVAILABLE, the stored code is dropped, logs hold no code or full address', async () => {
    const { logger, lines } = capturingLogger();
    const failing: EmailOtpProvider = {
      name: 'smtp',
      send: async (to) => Promise.reject(Object.assign(new Error(`550 rejected ${to}`), { responseCode: 550 })),
    };
    const a = await buildTestApp({ db: t.db, redis }, { logger, auth: testAuthConfig({ emailOtpProvider: failing }) });
    try {
      const email = uniqueEmail();
      const res = await send(email, nextIp(), a);
      expect(res.statusCode).toBe(503);
      expect(res.json().error.code).toBe('UPSTREAM_UNAVAILABLE');
      expect(await redis.exists(emailOtpKeys(email).code)).toBe(0);
      const logged = JSON.stringify(lines);
      expect(logged).toContain('email OTP delivery failed');
      expect(logged).toContain('c***@example.com');
      expect(logged).not.toContain(email);
    } finally {
      await a.close();
    }
  });

  it('DEFAULT_OTP (dev) is accepted for e-mail OTP like for phone OTP', async () => {
    const a = await buildTestApp({ db: t.db, redis }, { auth: testAuthConfig({ defaultOtp: '424242' }) });
    try {
      const email = uniqueEmail();
      expect((await send(email, nextIp(), a)).statusCode).toBe(200);
      const res = await verify(email, '424242', nextIp(), a);
      expect(res.statusCode).toBe(200);
      expect(res.json().data.user.role).toBe('CUSTOMER');
    } finally {
      await a.close();
    }
  });

  it('OTP_PROVIDER=disabled: phone /otp/send → 503 without sending; e-mail OTP keeps working', async () => {
    const a = await buildTestApp(
      { db: t.db, redis },
      { auth: testAuthConfig({ otpProvider: new DisabledOtpProvider() }) },
    );
    try {
      const phone = uniquePhone();
      const res = await a.inject({
        method: 'POST',
        url: '/api/v1/auth/otp/send',
        headers: fromBrowser(),
        payload: { phone },
        remoteAddress: nextIp(),
      });
      expect(res.statusCode).toBe(503);
      expect(res.json().error.code).toBe('UPSTREAM_UNAVAILABLE');
      expect(await redis.exists(`pk:otp:cooldown:${phone}`)).toBe(0);
      expect((await send(uniqueEmail(), nextIp(), a)).statusCode).toBe(200);
    } finally {
      await a.close();
    }
  });
});

describe('My Orders by verified e-mail (D-66, D-55 d)', () => {
  it('a guest order placed with an e-mail shows in My Orders after e-mail login; others get 404', async () => {
    const email = uniqueEmail();
    const guest = await confirmedOrder(app, t.db, gateway, actors.kitchenA.id, 1, { email: email.toUpperCase() });
    const { jar } = await emailOtpLogin(app, email, codeFor);

    const list = await as(app, jar).get('/api/v1/me/orders');
    expect(list.statusCode).toBe(200);
    expect(list.json().data).toMatchObject({
      total: 1,
      orders: [{ orderCode: guest.orderCode, status: 'CONFIRMED', itemCount: 1 }],
    });
    const detail = await as(app, jar).get(`/api/v1/me/orders/${guest.orderCode}`);
    expect(detail.statusCode).toBe(200);
    expect(detail.json().data).toMatchObject({ orderCode: guest.orderCode, canCancel: true });

    const other = (await emailOtpLogin(app, uniqueEmail(), codeFor)).jar;
    expect((await as(app, other).get(`/api/v1/me/orders/${guest.orderCode}`)).statusCode).toBe(404);
    expect((await as(app, other).get('/api/v1/me/orders')).json().data).toMatchObject({ total: 0, orders: [] });
  });

  it('phone matching still works: the phone-OTP customer sees the same guest order', async () => {
    const phone = uniquePhone();
    const guest = await confirmedOrder(app, t.db, gateway, actors.kitchenA.id, 1, { phone, email: uniqueEmail() });
    const { jar } = await otpLogin(app, phone, (ph) => auth.otpProvider.lastCodeFor(ph));
    const list = await as(app, jar).get('/api/v1/me/orders');
    expect(list.json().data.orders.map((o: { orderCode: string }) => o.orderCode)).toEqual([guest.orderCode]);
  });

  it("a staff account's e-mail never matches guest orders (staff e-mails aren't OTP-verified)", async () => {
    const partner = actors.partner;
    const guest = await confirmedOrder(app, t.db, gateway, actors.kitchenA.id, 1, { email: partner.email });
    const { rows } = await t.db.query(
      "SELECT CASE WHEN role = 'CUSTOMER' THEN email END AS e FROM users WHERE id = $1",
      [partner.id],
    );
    expect(rows[0]!.e).toBeNull();
    expect((await as(app, actors.partnerJar).get(`/api/v1/me/orders/${guest.orderCode}`)).statusCode).toBe(403);
  });
});

describe('checkout e-mail is required (D-66)', () => {
  it('rejects a missing, blank or invalid e-mail with 400 VALIDATION_ERROR; stores it normalised', async () => {
    const p = await liveProduct(t.db, actors.kitchenA.id, { stock: 5 });
    const items = [{ productId: p.id, quantity: 1 }];
    const withEmail = (email: string | undefined) => {
      const body = orderBody(items);
      return { ...body, customer: { fullName: body.customer.fullName, phone: body.customer.phone, email } };
    };
    for (const email of [undefined, '', '   ', 'asha@', 'not an email']) {
      const res = await placeOrder(app, items, { body: withEmail(email) });
      expect(res.statusCode, String(email)).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_ERROR');
    }
    const okRes = await placeOrder(app, items, { body: withEmail('  Asha.Thakur@Example.COM ') });
    expect(okRes.statusCode).toBe(201);
    const { rows } = await t.db.query('SELECT customer_email::text AS e FROM orders WHERE order_code = $1', [
      okRes.json().data.orderCode,
    ]);
    expect(rows[0]!.e).toBe('asha.thakur@example.com');
  });
});
