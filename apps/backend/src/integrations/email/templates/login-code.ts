/**
 * Login-code e-mail (D-66) — pure template: (code, opts) → { subject, html, text }. No I/O.
 *
 * E-mail clients can't use CSS variables or Tailwind, so this is the one place the storefront's
 * light-theme tokens are copied as hex (Rules §1.4 exception for e-mail). Table layout + inline
 * styles for Gmail / Apple Mail / Outlook; a <style> block adds a dark variant where supported.
 */

/** Mirrors packages/ui/src/styles/globals.css light (`:root`) and dark (`.dark`) tokens — keep in sync. */
const COLORS = {
  background: '#e5e8ce', // --background (Pale Sage Ivory)
  card: '#f2f4e7', // --card
  foreground: '#2a3429', // --foreground (Deep Forest), 10.3:1 on background
  mutedForeground: '#4a5c49', // --muted-foreground, AA on card/background
  accentForeground: '#425240', // --accent-foreground (links)
  primary: '#364335', // --primary / --cta (deep forest)
  secondary: '#9eb294', // --secondary (sage band) — the logo PNG is flattened onto this colour
  border: '#c4cfb3', // --border
  codeBox: '#e5e8ce', // --background, as a soft ivory well on the card
  // dark (.dark) tokens, used only by the prefers-color-scheme block
  darkBackground: '#131813',
  darkCard: '#191f19',
  darkForeground: '#e5e8ce',
  darkMuted: '#c4cfb3',
  darkCodeBox: '#1f271e',
  darkBorder: '#2e392c',
  darkAccent: '#afbfa2',
} as const;

const SERIF = "'Playfair Display', Georgia, 'Times New Roman', Times, serif";
const SANS = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO = "'SFMono-Regular', Menlo, Consolas, 'Liberation Mono', 'Courier New', monospace";

export const LOGIN_LOGO_CID = 'pk-logo';
/** Display size of the logo (the asset is 2x: 320×154). */
const LOGO_WIDTH = 160;
const LOGO_HEIGHT = 77;

export interface LoginCodeEmailOptions {
  validMinutes: number;
  /** Storefront URL for the footer link (STOREFRONT_PUBLIC_URL); omitted when not set. */
  storefrontUrl?: string;
  /** Show the inline logo (cid:pk-logo). False → a text wordmark, e.g. when the asset is missing. */
  withLogo?: boolean;
}

export interface LoginCodeEmail {
  subject: string;
  html: string;
  text: string;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** http(s) only, shown without the scheme ("pahadikhatki.in"). Anything else is dropped. */
function footerLink(url: string | undefined): { href: string; label: string } | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const href = u.origin;
    return { href, label: u.host };
  } catch {
    return null;
  }
}

export function loginCodeEmail(code: string, opts: LoginCodeEmailOptions): LoginCodeEmail {
  if (!/^\d{6}$/.test(code)) throw new Error('loginCodeEmail: code must be 6 digits');
  const minutes = Math.max(1, Math.round(opts.validMinutes));
  const minutesLabel = `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const link = footerLink(opts.storefrontUrl);
  const withLogo = opts.withLogo ?? true;
  const C = COLORS;

  const subject = `${code} is your Pahadi Khatki sign-in code`;
  const preheader = `Your code is ${code} — valid for ${minutesLabel}.`;

  const text = [
    'Pahadi Khatki',
    '',
    'Your sign-in code:',
    '',
    `    ${code}`,
    '',
    `Valid for ${minutesLabel}.`,
    "Don't share this code — Pahadi Khatki will never ask for it.",
    '',
    "Didn't try to sign in? You can ignore this email.",
    '',
    '—',
    'Small-batch Himalayan pickles · Himachal Pradesh',
    ...(link ? [link.href] : []),
  ].join('\n');

  const brand = withLogo
    ? `<img src="cid:${LOGIN_LOGO_CID}" width="${LOGO_WIDTH}" height="${LOGO_HEIGHT}" alt="Pahadi Khatki" style="display:block;margin:0 auto;width:${LOGO_WIDTH}px;height:auto;max-width:100%;border:0;outline:none;text-decoration:none;color:${C.foreground};font-family:${SERIF};font-size:22px;">`
    : `<span style="font-family:${SERIF};font-size:24px;letter-spacing:2px;color:${C.foreground};">PAHADI KHATKI</span>`;

  const footerUrl = link
    ? `<br><a href="${escapeHtml(link.href)}" class="pk-link" style="color:${C.accentForeground};text-decoration:underline;">${escapeHtml(link.label)}</a>`
    : '';

  // Hidden preheader + filler so clients don't pull body text into the inbox preview
  const filler = '&#8199;&#65279;&#847; '.repeat(40);

  const html = `<!doctype html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(subject)}</title>
<style>
  :root { color-scheme: light dark; supported-color-schemes: light dark; }
  @media (prefers-color-scheme: dark) {
    .pk-body, .pk-outer { background-color: ${C.darkBackground} !important; }
    .pk-card { background-color: ${C.darkCard} !important; border-color: ${C.darkBorder} !important; }
    .pk-text { color: ${C.darkForeground} !important; }
    .pk-muted { color: ${C.darkMuted} !important; }
    .pk-code { background-color: ${C.darkCodeBox} !important; border-color: ${C.darkBorder} !important; color: ${C.darkForeground} !important; }
    .pk-link { color: ${C.darkAccent} !important; }
    .pk-rule { border-color: ${C.darkBorder} !important; }
  }
  [data-ogsc] .pk-text { color: ${C.darkForeground} !important; }
  [data-ogsc] .pk-muted { color: ${C.darkMuted} !important; }
  [data-ogsc] .pk-code { color: ${C.darkForeground} !important; }
  [data-ogsc] .pk-link { color: ${C.darkAccent} !important; }
  @media (max-width: 480px) {
    .pk-pad { padding-left: 22px !important; padding-right: 22px !important; }
    .pk-code { font-size: 30px !important; letter-spacing: 8px !important; }
  }
</style>
</head>
<body class="pk-body" style="margin:0;padding:0;background-color:${C.background};-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:${C.background};">${escapeHtml(preheader)} ${filler}</div>
<table role="presentation" class="pk-outer" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${C.background};">
  <tr>
    <td align="center" style="padding:32px 12px;">
      <table role="presentation" class="pk-card" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;width:100%;background-color:${C.card};border:1px solid ${C.border};border-radius:16px;border-collapse:separate;overflow:hidden;">
        <tr>
          <td align="center" bgcolor="${C.secondary}" style="background-color:${C.secondary};padding:28px 24px 24px;border-radius:15px 15px 0 0;">
            ${brand}
          </td>
        </tr>
        <tr>
          <td class="pk-pad" style="padding:36px 40px 8px;font-family:${SANS};">
            <h1 class="pk-text" style="margin:0 0 10px;font-family:${SERIF};font-size:28px;line-height:1.2;font-weight:500;color:${C.foreground};">Your sign-in code</h1>
            <p class="pk-muted" style="margin:0 0 24px;font-size:15px;line-height:1.6;color:${C.mutedForeground};">Enter this code on Pahadi Khatki to sign in.</p>
          </td>
        </tr>
        <tr>
          <td class="pk-pad" style="padding:0 40px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td align="center" class="pk-code" style="background-color:${C.codeBox};border:1px solid ${C.border};border-radius:12px;padding:20px 12px;font-family:${MONO};font-size:34px;line-height:1.2;font-weight:700;letter-spacing:10px;color:${C.primary};white-space:nowrap;">${code}</td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td class="pk-pad" style="padding:16px 40px 0;font-family:${SANS};">
            <p class="pk-muted" style="margin:0;text-align:center;font-size:14px;line-height:1.6;color:${C.mutedForeground};">Valid for <strong class="pk-text" style="color:${C.foreground};">${minutesLabel}</strong>.</p>
          </td>
        </tr>
        <tr>
          <td class="pk-pad" style="padding:28px 40px 36px;font-family:${SANS};">
            <p class="pk-text" style="margin:0 0 12px;font-size:15px;line-height:1.6;color:${C.foreground};"><strong>Don&rsquo;t share this code</strong> &mdash; Pahadi Khatki will never ask for it.</p>
            <p class="pk-muted" style="margin:0;font-size:14px;line-height:1.6;color:${C.mutedForeground};">Didn&rsquo;t try to sign in? You can ignore this email.</p>
          </td>
        </tr>
        <tr>
          <td class="pk-pad pk-rule" style="padding:20px 40px 24px;border-top:1px solid ${C.border};font-family:${SANS};">
            <p class="pk-muted" style="margin:0;text-align:center;font-size:12px;line-height:1.7;color:${C.mutedForeground};">Small-batch Himalayan pickles &middot; Himachal Pradesh${footerUrl}</p>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;

  return { subject, html, text };
}
