import type { FastifyInstance } from 'fastify';
import { AppError } from '../utils/app-error';
import type { OriginMatcher } from '../utils/origin-policy';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/**
 * Webhooks authenticate by signature/token, not cookies (architecture/02 §4). The Shiprocket
 * sandbox (dev/CI only — not registered in production) is called server-to-server by the worker.
 */
const EXEMPT_PREFIXES = ['/api/v1/webhooks/', '/api/v1/dev/shiprocket/'];

/**
 * CSRF defence (D-20): every cookie-carrying mutation must come from an allowed browser origin.
 * A missing Origin is rejected too — server-side callers (Next.js server actions) must send one.
 */
export function registerOriginCheck(app: FastifyInstance, isAllowedOrigin: OriginMatcher): void {
  app.addHook('onRequest', async (request) => {
    if (!MUTATING.has(request.method)) return;
    if (EXEMPT_PREFIXES.some((p) => request.url.startsWith(p))) return;
    const origin = request.headers.origin;
    if (!isAllowedOrigin(origin)) {
      request.log.warn({ origin: origin ?? null, url: request.routeOptions.url }, 'blocked by origin check');
      throw new AppError('FORBIDDEN', 'Request origin not allowed.');
    }
  });
}
