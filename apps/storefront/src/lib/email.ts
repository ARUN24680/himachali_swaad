import { maskEmail, normaliseEmail } from '@pk/shared/patterns';

/**
 * Zod-free e-mail check for forms (keeps zod out of the client bundle, D-51 b). Deliberately loose:
 * it only catches typos before a round trip — the server's EmailSchema (D-66) is the real check.
 * Normalising + masking come from @pk/shared so client and server agree.
 */
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const EMAIL_MAX_LENGTH = 254;

export { maskEmail, normaliseEmail };

export const isValidEmail = (email: string) => email.length <= EMAIL_MAX_LENGTH && EMAIL_REGEX.test(email);
