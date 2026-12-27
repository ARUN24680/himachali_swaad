import { maskEmail } from '@pk/shared';
import nodemailer from 'nodemailer';
import { loadEmailLogo } from './templates/assets';
import { LOGIN_LOGO_CID, loginCodeEmail, type LoginCodeEmail } from './templates/login-code';

/**
 * Login-code e-mail (D-66). Same shape as the phone OtpProvider (D-21): a thin client with no DB
 * access and no business rules. The service calls it outside any DB transaction (D-30).
 */
export interface EmailOtpProvider {
  readonly name: string;
  send(email: string, code: string): Promise<void>;
}

/**
 * Subject + HTML + text of the login e-mail. The branded template lives in templates/login-code.ts;
 * the code is the only dynamic value (digits only, validated there).
 */
export function otpEmailContent(
  code: string,
  validMinutes: number,
  opts: { storefrontUrl?: string; withLogo?: boolean } = {},
): LoginCodeEmail {
  return loginCodeEmail(code, { validMinutes, ...opts });
}

/** Dev/test provider. Keeps the last code per e-mail in memory (test hook); refused in production. */
export class MockEmailOtpProvider implements EmailOtpProvider {
  readonly name = 'mock';
  private readonly outbox = new Map<string, string>();

  constructor(private readonly opts: { echoToConsole?: boolean } = {}) {}

  async send(email: string, code: string): Promise<void> {
    this.outbox.set(email, code);
    // Development convenience only — env validation forbids EMAIL_PROVIDER=mock in production.
    if (this.opts.echoToConsole) process.stdout.write(`\n[DEV EMAIL OTP] ${maskEmail(email)} → ${code}\n\n`);
  }

  /** Test hook: the last code sent to `email` (normalised). */
  lastCodeFor(email: string): string | undefined {
    return this.outbox.get(email);
  }
}

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  /** e.g. `Pahadi Khatki <yourstore@gmail.com>` — Gmail rewrites a From that isn't the account. */
  from: string;
  /** Per-message socket/greeting timeout so a stuck SMTP server can't hold the request. */
  timeoutMs?: number;
  validMinutes: number;
  /** Footer link in the e-mail (STOREFRONT_PUBLIC_URL). */
  storefrontUrl?: string;
}

/** Inline image attached to the message, referenced from the HTML as `cid:<cid>`. */
export interface MailAttachment {
  filename: string;
  content: Buffer;
  cid: string;
  contentType: string;
}

/** Minimal surface of a nodemailer transport (tests inject a fake). */
export interface MailTransport {
  sendMail(msg: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html: string;
    attachments?: MailAttachment[];
  }): Promise<unknown>;
}

/**
 * SMTP (Gmail at launch: smtp.gmail.com:465 + an App Password, ~500 messages/day). Port 465 =
 * implicit TLS; any other port (587) upgrades with STARTTLS and refuses to send in clear text.
 */
export class SmtpEmailOtpProvider implements EmailOtpProvider {
  readonly name = 'smtp';
  private readonly transport: MailTransport;
  /** Logo read once at start-up; without it the e-mail falls back to a text wordmark. */
  private readonly logo: Buffer | null;

  constructor(
    private readonly config: SmtpConfig,
    transport?: MailTransport,
    logo: Buffer | null = loadEmailLogo(),
  ) {
    this.logo = logo;
    const timeout = config.timeoutMs ?? 10_000;
    this.transport =
      transport ??
      nodemailer.createTransport({
        host: config.host,
        port: config.port,
        secure: config.port === 465,
        requireTLS: config.port !== 465,
        auth: { user: config.user, pass: config.pass },
        connectionTimeout: timeout,
        greetingTimeout: timeout,
        socketTimeout: timeout,
      });
  }

  async send(email: string, code: string): Promise<void> {
    const content = otpEmailContent(code, this.config.validMinutes, {
      storefrontUrl: this.config.storefrontUrl,
      withLogo: this.logo !== null,
    });
    const attachments: MailAttachment[] = this.logo
      ? [{ filename: 'pahadi-khatki-logo.png', content: this.logo, cid: LOGIN_LOGO_CID, contentType: 'image/png' }]
      : [];
    await this.transport.sendMail({ from: this.config.from, to: email, ...content, attachments });
  }
}
