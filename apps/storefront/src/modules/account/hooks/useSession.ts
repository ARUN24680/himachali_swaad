'use client';

import type { MeResponse } from '@pk/shared';
import { useQuery } from '@tanstack/react-query';
import { isApiError } from '@/lib/api-client';
import { maskEmail } from '@/lib/email';
import { authApi } from '../api/authApi';

export const sessionKeys = { me: ['auth', 'me'] as const };

/** `null` = signed out (guest). Guest checkout never needs a session (Phase 2 §2.2). */
export type Session = MeResponse | null;

async function fetchSession(signal: AbortSignal): Promise<Session> {
  try {
    return await authApi.me(signal);
  } catch (err) {
    if (!isApiError(err, 'UNAUTHENTICATED')) throw err;
  }
  // The 15-min access cookie may simply have expired: one silent refresh, then give up.
  // Exactly one attempt per fetch — anonymous visitors never loop (refresh 401 → signed out).
  try {
    await authApi.refresh();
    return await authApi.me(signal);
  } catch (err) {
    if (isApiError(err, 'UNAUTHENTICATED') || isApiError(err, 'FORBIDDEN')) return null;
    throw err;
  }
}

export function useSession() {
  return useQuery({
    queryKey: sessionKeys.me,
    queryFn: ({ signal }) => fetchSession(signal),
    staleTime: 5 * 60_000,
    retry: (count, err) => !isApiError(err) || (err.code === 'NETWORK_ERROR' && count < 2),
  });
}

/**
 * What to show as "signed in as": the masked e-mail (customers sign in by e-mail since 2026-11-23;
 * the header can be seen by others), else the masked phone (dormant phone sign-in, dev bypass).
 */
export function signedInLabel(user: NonNullable<Session>['user']): string | null {
  return maskEmail(user.email) ?? user.phoneMasked?.replace(/^\+91/, '+91 ') ?? null;
}

/**
 * The signed-in person's own full identity for the account menu (only they see it open):
 * the unmasked e-mail, else the masked phone (phone-only / dev-bypass sessions).
 */
export function accountIdentity(user: NonNullable<Session>['user']): string | null {
  return user.email ?? user.phoneMasked?.replace(/^\+91/, '+91 ') ?? null;
}

/** Avatar letter: e-mail initial → first letter of the name → null (caller shows the user icon). */
export function accountInitial(user: NonNullable<Session>['user']): string | null {
  const source = user.email?.trim() || user.fullName?.trim();
  return source ? source.charAt(0).toLocaleUpperCase('en-IN') : null;
}
