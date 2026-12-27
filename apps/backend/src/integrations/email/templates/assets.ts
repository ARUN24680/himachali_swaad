import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * E-mail image assets live in apps/backend/assets/email and are copied to dist/assets by
 * scripts/build.mjs. Candidates cover both layouts:
 *  - bundled (dist/server.js, dist/worker.js): ./assets/... next to the bundle
 *  - source (tsx dev, vitest): src/integrations/email/templates → ../../../../assets/...
 */
const LOGO_CANDIDATES = [
  new URL('./assets/email/logo.png', import.meta.url),
  new URL('../../../../assets/email/logo.png', import.meta.url),
];

/** The login-e-mail logo (320×154 PNG, ~10 KB), read once; null if the file isn't shipped. */
export function loadEmailLogo(): Buffer | null {
  for (const url of LOGO_CANDIDATES) {
    const path = fileURLToPath(url);
    if (existsSync(path)) return readFileSync(path);
  }
  return null;
}
