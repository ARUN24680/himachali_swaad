import type {
  EmailOtpSendRequest,
  EmailOtpVerifyRequest,
  MeResponse,
  OtpSendRequest,
  OtpSendResponse,
  OtpVerifyRequest,
  SessionUser,
} from '@pk/shared';
import { apiRequest } from '@/lib/api-client';

/** Customer auth calls (architecture/02 §1). Cookies only — nothing here touches a token. */
export const authApi = {
  /** Phone OTP — dormant (SMS needs MSG91 + TRAI DLT); kept so the phone flow can return. */
  sendOtp: (body: OtpSendRequest) => apiRequest<OtpSendResponse>('/auth/otp/send', { method: 'POST', body }),
  verifyOtp: (body: OtpVerifyRequest) =>
    apiRequest<{ user: SessionUser }>('/auth/otp/verify', { method: 'POST', body }),
  /** E-mail OTP (D-66) — the live customer sign-in; same responses and cookies as phone OTP. */
  sendEmailOtp: (body: EmailOtpSendRequest) =>
    apiRequest<OtpSendResponse>('/auth/email-otp/send', { method: 'POST', body }),
  verifyEmailOtp: (body: EmailOtpVerifyRequest) =>
    apiRequest<{ user: SessionUser }>('/auth/email-otp/verify', { method: 'POST', body }),
  me: (signal?: AbortSignal) => apiRequest<MeResponse>('/auth/me', { signal }),
  refresh: () => apiRequest<{ user: SessionUser }>('/auth/refresh', { method: 'POST', body: {} }),
  logout: () => apiRequest<{ loggedOut: true }>('/auth/logout', { method: 'POST', body: {} }),
};
