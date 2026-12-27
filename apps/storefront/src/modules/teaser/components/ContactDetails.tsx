import { Camera, Clock, Mail, MapPin, MessageCircle, Phone, PlaySquare, ShieldCheck, ThumbsUp } from 'lucide-react';
import type { ReactNode } from 'react';
import { publishedSocialLinks, seller, social, type SocialNetwork } from '@/config/site';
import { whatsappChatHref } from '@/lib/whatsapp';
import { TEASER_WHATSAPP_MESSAGE } from './StayInTouch';

/** Networks shown as icons; Instagram gets its own row with the handle spelled out. */
const SOCIAL: Record<Exclude<SocialNetwork, 'instagram'>, { label: string; icon: ReactNode }> = {
  facebook: { label: 'Facebook', icon: <ThumbsUp /> },
  youtube: { label: 'YouTube', icon: <PlaySquare /> },
};

const linkCls =
  'inline-flex min-h-11 min-w-0 items-center rounded-sm underline-offset-4 outline-none transition-colors hover:text-primary hover:underline focus-visible:ring-2 focus-visible:ring-primary';

/** "@handle" from a profile URL, or "Instagram" when the URL is not a plain profile link. */
function instagramLabel(url: string): string {
  const handle = /^https:\/\/[^/]+\/@?([\w.]+)\/?(?:[?#].*)?$/.exec(url)?.[1];
  return handle ? `@${handle}` : 'Instagram';
}

/**
 * Who is behind the teaser and how to reach them (owner's request, 2026-12-28). Every fact comes from
 * `config/site.ts`; an unset one is left out — no "Pending" marker on this page. No links into the
 * store: those routes are 404 while the launch lock is on (D-61).
 */
export function ContactDetails() {
  const { address, phone, email, supportHours, fssaiLicenseNo } = seller;
  const whatsapp = whatsappChatHref(TEASER_WHATSAPP_MESSAGE);
  const { instagram } = social;
  const socials = publishedSocialLinks().flatMap(([network, url]) =>
    network === 'instagram' ? [] : [{ url, ...SOCIAL[network] }],
  );
  const hasContact = Boolean(phone || whatsapp || email || instagram || supportHours);
  if (!address && !hasContact && !fssaiLicenseNo && socials.length === 0) return null;

  return (
    <section aria-labelledby="contact-title" className="px-4 pt-8 pb-16 md:px-8 md:pt-12 md:pb-24">
      <div
        className="mx-auto max-w-3xl divide-y divide-secondary-foreground/10 border-y border-secondary-foreground/10"
        data-testid="teaser-contact"
      >
        <div className="grid gap-8 py-8 md:grid-cols-2 md:gap-12 md:py-10">
          <div className="grid content-start gap-4">
            <h2 id="contact-title" className="font-serif text-3xl leading-tight font-medium text-balance md:text-4xl">
              Where to <span className="text-primary italic">find us.</span>
            </h2>
            {address && (
              <address className="flex max-w-xs items-start gap-3 text-base leading-relaxed text-pretty text-secondary-foreground/85 not-italic">
                <MapPin aria-hidden="true" className="mt-1 size-4 shrink-0 text-primary" />
                <span data-testid="teaser-contact-address">{address}</span>
              </address>
            )}
          </div>

          {hasContact && (
            <dl className="grid content-start gap-1">
              {phone && (
                <Row icon={<Phone />} label="Phone">
                  <a href={`tel:${phone.replace(/\s/g, '')}`} className={linkCls}>
                    {phone}
                  </a>
                </Row>
              )}
              {whatsapp && (
                <Row icon={<MessageCircle />} label="WhatsApp">
                  <a href={whatsapp} target="_blank" rel="noopener noreferrer" className={linkCls}>
                    Message us on WhatsApp
                  </a>
                </Row>
              )}
              {email && (
                <Row icon={<Mail />} label="E-mail">
                  <a href={`mailto:${email}`} className={linkCls}>
                    {/* One flex child, so a narrow column breaks after the "@" and never mid-word */}
                    <span className="min-w-0 wrap-break-word">
                      {email.split('@')[0]}@<wbr />
                      {email.split('@').slice(1).join('@')}
                    </span>
                  </a>
                </Row>
              )}
              {instagram && (
                <Row icon={<Camera />} label="Instagram">
                  <a href={instagram} target="_blank" rel="noopener noreferrer" className={linkCls}>
                    <span className="min-w-0 wrap-break-word">{instagramLabel(instagram)}</span>
                  </a>
                </Row>
              )}
              {supportHours && (
                <Row icon={<Clock />} label="Support hours">
                  {supportHours}
                </Row>
              )}
            </dl>
          )}
        </div>

        {(fssaiLicenseNo || socials.length > 0) && (
          <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 py-5">
            {fssaiLicenseNo && (
              <p
                className="flex items-center gap-3 text-sm text-secondary-foreground/85"
                data-testid="teaser-contact-fssai"
              >
                <ShieldCheck aria-hidden="true" className="size-4 shrink-0 text-primary" />
                <span>
                  FSSAI Lic. No. <span className="font-semibold tabular-nums">{fssaiLicenseNo}</span>
                </span>
              </p>
            )}
            {socials.length > 0 && (
              <ul className="flex flex-wrap gap-2">
                {socials.map(({ url, label, icon }) => (
                  <li key={url}>
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Follow us on ${label}`}
                      className="inline-flex size-11 items-center justify-center rounded-full border border-secondary-foreground/25 transition-colors outline-none hover:border-primary hover:text-primary focus-visible:ring-2 focus-visible:ring-primary [&_svg]:size-5"
                    >
                      {icon}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function Row({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center gap-3 text-base">
      <dt className="shrink-0 text-primary [&_svg]:size-4">
        <span aria-hidden="true">{icon}</span>
        <span className="sr-only">{label}</span>
      </dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}
