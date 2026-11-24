// SMS provider contract for the Supabase Send SMS Auth Hook. A provider only DELIVERS the OTP that Supabase Auth
// generated; it never creates, stores or verifies codes. Swap providers without touching Supabase authentication.
export interface SmsSendResult {
  ok: boolean;
  /** Short, non-sensitive reason for logs/errors (never the OTP, phone number or credentials). */
  reason?: string;
  /** True when retrying later may succeed (timeouts, 5xx, rate limits). */
  retryable?: boolean;
}

export interface SmsProvider {
  readonly name: string;
  /** @param mobile digits only, with country code (e.g. 91XXXXXXXXXX); @param otp the Supabase-generated code */
  sendOtp(mobile: string, otp: string): Promise<SmsSendResult>;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
