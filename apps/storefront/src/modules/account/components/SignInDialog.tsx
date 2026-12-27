'use client';

import type { SessionUser } from '@pk/shared';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@pk/ui';
import { useState } from 'react';
import type { SignInIdentity } from '../hooks/useAuthMutations';
import { useAccountUiStore } from '../store/account-ui.store';
import { EmailStep } from './EmailStep';
import { OtpStep } from './OtpStep';
import { PhoneStep } from './PhoneStep';

/**
 * Owner decision 2026-11-23: customers sign in with an e-mail code. Phone OTP needs paid MSG91 +
 * TRAI DLT, so the phone step stays in the code base but is not shown. Flip to 'phone' once SMS is live.
 */
const SIGN_IN_METHOD: SignInIdentity['kind'] = 'email';

type Step = { name: 'identify' } | { name: 'code'; identity: SignInIdentity; resendAfterSec: number };

interface SignInDialogProps {
  onSignedIn?: (user: SessionUser) => void;
}

/**
 * Customer sign-in (Phase 2 §2.7): bottom sheet on phones, centered dialog from 640px.
 * Signing in is optional; guest checkout stays available without it (D-18).
 */
export function SignInDialog({ onSignedIn }: SignInDialogProps) {
  const open = useAccountUiStore((s) => s.signInOpen);
  const setOpen = useAccountUiStore((s) => s.setSignInOpen);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent layout="sheet">
        {/* Radix unmounts content on close, so every opening starts fresh at the first step */}
        <SignInFlow
          onDone={(user) => {
            setOpen(false);
            onSignedIn?.(user);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

const COPY = {
  email: {
    title: 'Sign in with your email',
    description: 'Track your orders and check out faster next time.',
    codeDescription: 'We emailed you a 6-digit code. It usually arrives within a minute.',
  },
  phone: {
    title: 'Sign in with your mobile number',
    description: 'Track your orders and check out faster next time.',
    codeDescription: 'We sent a 6-digit code by SMS. It may take a few seconds to arrive.',
  },
} as const;

function SignInFlow({ onDone }: { onDone: (user: SessionUser) => void }) {
  const [step, setStep] = useState<Step>({ name: 'identify' });
  const [lastValue, setLastValue] = useState('');
  const copy = COPY[SIGN_IN_METHOD];

  const toCode = (identity: SignInIdentity, value: string, resendAfterSec: number) => {
    setLastValue(value);
    setStep({ name: 'code', identity, resendAfterSec });
  };

  return (
    <div className="grid gap-6">
      <DialogHeader>
        <p className="text-xs font-semibold tracking-[0.08em] text-accent-foreground uppercase">Pahadi Khatki</p>
        <DialogTitle>{step.name === 'identify' ? copy.title : 'Enter your code'}</DialogTitle>
        <DialogDescription>{step.name === 'identify' ? copy.description : copy.codeDescription}</DialogDescription>
      </DialogHeader>

      {step.name === 'identify' ? (
        SIGN_IN_METHOD === 'email' ? (
          <EmailStep initialEmail={lastValue} onSent={(email, sec) => toCode({ kind: 'email', email }, email, sec)} />
        ) : (
          <PhoneStep initialPhone={lastValue} onSent={(phone, sec) => toCode({ kind: 'phone', phone }, phone, sec)} />
        )
      ) : (
        <OtpStep
          key={step.identity.kind === 'email' ? step.identity.email : step.identity.phone}
          identity={step.identity}
          resendAfterSec={step.resendAfterSec}
          onChangeIdentity={() => setStep({ name: 'identify' })}
          onVerified={onDone}
        />
      )}

      <p className="border-t border-border pt-4 text-center text-sm text-muted-foreground">
        No account needed to order — you can also check out as a guest.
      </p>
    </div>
  );
}
