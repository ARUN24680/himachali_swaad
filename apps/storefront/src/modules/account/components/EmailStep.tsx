'use client';

import { Alert, Button, Input, Label } from '@pk/ui';
import { AlertCircle, ArrowRight, Loader2 } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { isApiError } from '@/lib/api-client';
import { EMAIL_MAX_LENGTH, isValidEmail, normaliseEmail } from '@/lib/email';
import { formatWait, useCountdown } from '../hooks/useCountdown';
import { useSendCode } from '../hooks/useAuthMutations';

interface EmailStepProps {
  initialEmail: string;
  onSent: (email: string, resendAfterSec: number) => void;
}

/** Step 1 of the customer sign-in: e-mail address → one-time code. */
export function EmailStep({ initialEmail, onSent }: EmailStepProps) {
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();
  const [value, setValue] = useState(initialEmail);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [blockedUntil, setBlockedUntil] = useState<number | null>(null);
  const sendCode = useSendCode();
  const waitSec = useCountdown(blockedUntil);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const email = normaliseEmail(value);
    if (!email) {
      setFieldError('Enter your email address');
      return;
    }
    if (!isValidEmail(email)) {
      setFieldError('Enter a valid email address, like name@example.com');
      return;
    }
    setFieldError(null);
    sendCode.mutate(
      { kind: 'email', email },
      {
        onSuccess: (res) => onSent(email, res.resendAfterSec),
        onError: (err) => {
          if (isApiError(err, 'RATE_LIMITED')) setBlockedUntil(Date.now() + (err.retryAfterSeconds ?? 60) * 1000);
        },
      },
    );
  };

  const err = sendCode.error;
  const rateLimited = isApiError(err, 'RATE_LIMITED') && waitSec > 0;
  let serverError: string | null = null;
  if (rateLimited) serverError = `Too many code requests. Please try again in ${formatWait(waitSec)}.`;
  else if (isApiError(err, 'NETWORK_ERROR'))
    serverError = 'You seem to be offline. Check your connection and try again.';
  else if (isApiError(err, 'UPSTREAM_UNAVAILABLE'))
    serverError = "We couldn't send the code right now. Please try again in a minute.";
  else if (err && !isApiError(err, 'RATE_LIMITED'))
    serverError = isApiError(err) ? err.message : 'Something went wrong. Please try again.';

  return (
    <form onSubmit={submit} noValidate className="grid gap-5">
      <div className="grid gap-2">
        <Label htmlFor={inputId}>Email address</Label>
        <Input
          id={inputId}
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="name@example.com"
          autoFocus
          maxLength={EMAIL_MAX_LENGTH}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            if (fieldError) setFieldError(null);
          }}
          aria-invalid={fieldError ? true : undefined}
          aria-describedby={fieldError ? errorId : hintId}
          className="h-12 text-base md:text-base"
        />
        {fieldError ? (
          <p id={errorId} role="alert" className="text-sm text-destructive">
            {fieldError}
          </p>
        ) : (
          <p id={hintId} className="text-sm text-muted-foreground">
            We&rsquo;ll email you a 6-digit code. No password needed.
          </p>
        )}
      </div>

      {serverError && (
        <Alert tone="destructive">
          <AlertCircle aria-hidden="true" />
          <span>{serverError}</span>
        </Alert>
      )}

      <Button type="submit" size="lg" className="w-full" disabled={sendCode.isPending || rateLimited}>
        {sendCode.isPending ? (
          <>
            <Loader2 className="animate-spin" aria-hidden="true" />
            Sending code…
          </>
        ) : (
          <>
            Send code
            <ArrowRight aria-hidden="true" />
          </>
        )}
      </Button>
    </form>
  );
}
