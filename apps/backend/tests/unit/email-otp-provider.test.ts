import { describe, expect, it, vi } from 'vitest';
import {
  MockEmailOtpProvider,
  otpEmailContent,
  SmtpEmailOtpProvider,
  type MailTransport,
} from '../../src/integrations/email/email-otp-provider';
import { loadEmailLogo } from '../../src/integrations/email/templates/assets';

/** D-66: e-mail OTP delivery — message content + SMTP provider wiring (no network). */
describe('e-mail OTP provider', () => {
  it('builds the branded HTML + plain-text login message', () => {
    const m = otpEmailContent('123456', 5, { storefrontUrl: 'https://pahadikhatki.in/some/path' });
    expect(m.subject).toBe('123456 is your Pahadi Khatki sign-in code');
    // Plain-text alternative
    expect(m.text).toContain('123456');
    expect(m.text).toContain('Valid for 5 minutes.');
    expect(m.text).toContain("Don't share this code — Pahadi Khatki will never ask for it.");
    expect(m.text).toContain("Didn't try to sign in? You can ignore this email.");
    expect(m.text).toContain('https://pahadikhatki.in');
    // HTML: inline logo, code, preheader, dark-mode meta, footer link (origin only)
    expect(m.html).toContain('src="cid:pk-logo"');
    expect(m.html).toContain('alt="Pahadi Khatki"');
    expect(m.html).toContain('>123456</td>');
    expect(m.html).toContain('Your code is 123456 — valid for 5 minutes.');
    expect(m.html).toContain('<meta name="color-scheme" content="light dark">');
    expect(m.html).toContain('<meta name="supported-color-schemes" content="light dark">');
    expect(m.html).toContain('href="https://pahadikhatki.in"');
    expect(m.html).not.toContain('/some/path');
    // No tracking pixels / remote images: the only image is the inline logo
    expect(m.html.match(/<img\b/g)).toHaveLength(1);
    expect(m.html).not.toMatch(/src="https?:/);
    expect(() => otpEmailContent('<b>1</b>', 5)).toThrow();
  });

  it('falls back to a text wordmark without the logo and drops a non-http storefront URL', () => {
    const m = otpEmailContent('123456', 5, { withLogo: false, storefrontUrl: 'javascript:alert(1)' });
    expect(m.html).not.toContain('cid:pk-logo');
    expect(m.html).toContain('PAHADI KHATKI');
    expect(m.html).not.toContain('javascript:');
    expect(m.text).not.toContain('javascript:');
  });

  it('ships the logo asset (resolved from source; build copies it to dist/assets)', () => {
    const logo = loadEmailLogo();
    expect(logo).not.toBeNull();
    expect(logo!.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(logo!.length).toBeLessThan(20_000);
  });

  it('SMTP provider sends From/To/subject/text/html + the inline logo through the transport', async () => {
    const sendMail = vi.fn<MailTransport['sendMail']>(async () => ({}));
    const logo = Buffer.from('fake-png');
    const p = new SmtpEmailOtpProvider(
      {
        host: 'smtp.gmail.com',
        port: 465,
        user: 'u',
        pass: 'p',
        from: 'Pahadi Khatki <s@gmail.com>',
        validMinutes: 5,
        storefrontUrl: 'https://pahadikhatki.in',
      },
      { sendMail },
      logo,
    );
    await p.send('asha@example.com', '654321');
    expect(sendMail).toHaveBeenCalledOnce();
    const msg = sendMail.mock.calls[0]![0];
    expect(msg).toMatchObject({
      from: 'Pahadi Khatki <s@gmail.com>',
      to: 'asha@example.com',
      subject: '654321 is your Pahadi Khatki sign-in code',
      text: expect.stringContaining('654321'),
      html: expect.stringContaining('cid:pk-logo'),
    });
    expect(msg.html).toContain('654321');
    expect(msg.attachments).toEqual([
      { filename: 'pahadi-khatki-logo.png', content: logo, cid: 'pk-logo', contentType: 'image/png' },
    ]);
  });

  it('SMTP provider without a logo sends no attachment and a text wordmark', async () => {
    const sendMail = vi.fn<MailTransport['sendMail']>(async () => ({}));
    const p = new SmtpEmailOtpProvider(
      { host: 'h', port: 465, user: 'u', pass: 'p', from: 'f@x.in', validMinutes: 5 },
      { sendMail },
      null,
    );
    await p.send('a@b.in', '111222');
    const msg = sendMail.mock.calls[0]![0];
    expect(msg.attachments).toEqual([]);
    expect(msg.html).not.toContain('cid:pk-logo');
  });

  it('SMTP transport errors propagate (the service maps them to 503)', async () => {
    const p = new SmtpEmailOtpProvider(
      { host: 'h', port: 587, user: 'u', pass: 'p', from: 'f@x.in', validMinutes: 5 },
      { sendMail: async () => Promise.reject(new Error('535 auth failed')) },
    );
    await expect(p.send('a@b.in', '111111')).rejects.toThrow('535');
  });

  it('mock provider keeps the last code per address and only echoes a masked address', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const p = new MockEmailOtpProvider({ echoToConsole: true });
    await p.send('asha.thakur@gmail.com', '222333');
    expect(p.lastCodeFor('asha.thakur@gmail.com')).toBe('222333');
    const line = String(write.mock.calls[0]![0]);
    write.mockRestore();
    expect(line).toContain('222333');
    expect(line).toContain('a***@gmail.com');
    expect(line).not.toContain('asha.thakur');
  });
});
