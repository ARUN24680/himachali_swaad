'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { isApiError } from '@/lib/api-client';
import { authApi } from '../api/authApi';
import { sessionKeys, type Session } from './useSession';

/** Who the one-time code goes to. E-mail is live; phone stays dormant until SMS is set up. */
export type SignInIdentity = { kind: 'email'; email: string } | { kind: 'phone'; phone: string };

export function useSendCode() {
  return useMutation({
    mutationFn: (identity: SignInIdentity) =>
      identity.kind === 'email'
        ? authApi.sendEmailOtp({ email: identity.email })
        : authApi.sendOtp({ phone: identity.phone }),
  });
}

export function useVerifyCode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ identity, code }: { identity: SignInIdentity; code: string }) =>
      identity.kind === 'email'
        ? authApi.verifyEmailOtp({ email: identity.email, code })
        : authApi.verifyOtp({ phone: identity.phone, otp: code }),
    onSuccess: ({ user }) => {
      const session: Session = { user, pickupLocationIds: [] };
      qc.setQueryData(sessionKeys.me, session);
      void qc.invalidateQueries({ queryKey: sessionKeys.me });
    },
  });
}

export function useSignOut() {
  const qc = useQueryClient();
  const signedOut = () => {
    const session: Session = null;
    qc.setQueryData(sessionKeys.me, session);
  };
  return useMutation({
    mutationFn: () => authApi.logout(),
    onSuccess: signedOut,
    onError: (err) => {
      // Session already gone server-side → the UI should agree
      if (isApiError(err, 'UNAUTHENTICATED')) signedOut();
    },
  });
}
