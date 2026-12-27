/**
 * One origin policy for both CORS (plugins/security.ts) and the CSRF Origin check (plugins/csrf.ts),
 * so the two can never drift apart.
 *
 * - Explicit `APP_ORIGINS` entries match exactly (string equality, as before).
 * - `allowPrivateNetwork` (development only — see `devLanOriginsEnabled` in config/env.ts) also
 *   accepts any http/https origin whose host is loopback or RFC 1918 private: localhost, 127.0.0.0/8,
 *   [::1], 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, on any port. This keeps LAN testing working
 *   when the dev machine's Wi-Fi IP changes.
 *
 * Matching is done on the WHATWG-parsed hostname, never on the raw string, and the header must be a
 * bare canonical origin (`scheme://host[:port]`) — so `http://192.168.1.9.evil.com`,
 * `http://192.168.1.9@evil.com`, `http://evil.com/?192.168.` and `null` are all rejected.
 */
export type OriginMatcher = (origin: string | undefined) => boolean;

export interface OriginPolicyOptions {
  /** Dev-only LAN allowance. Never true in production or test (env.ts enforces this). */
  allowPrivateNetwork?: boolean;
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** True for loopback / RFC 1918 hostnames as produced by `new URL().hostname`. */
export function isPrivateNetworkHostname(hostname: string): boolean {
  if (hostname === 'localhost' || hostname === '[::1]') return true;
  const m = IPV4.exec(hostname);
  if (!m) return false;
  const octets = m.slice(1).map(Number);
  if (octets.some((o) => o > 255)) return false;
  const [a, b] = octets as [number, number, number, number];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** True when `origin` is a bare http(s) origin on a loopback / private-network host. */
export function isPrivateNetworkOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false; // malformed, or the literal `null` origin
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  // Must be exactly scheme://host[:port] — no userinfo, path, query, fragment or non-canonical host.
  if (url.origin !== origin) return false;
  return isPrivateNetworkHostname(url.hostname);
}

export function createOriginMatcher(origins: readonly string[], opts: OriginPolicyOptions = {}): OriginMatcher {
  const allowed = new Set(origins);
  const allowPrivateNetwork = opts.allowPrivateNetwork === true;
  return (origin) => {
    if (!origin) return false;
    if (allowed.has(origin)) return true;
    return allowPrivateNetwork && isPrivateNetworkOrigin(origin);
  };
}
