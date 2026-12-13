import type { Theme } from '@/lib/theme';

/** `UserRead` (backend/app/schemas/user.py). */
export type User = {
  id: string;
  email: string;
  full_name: string;
  /** Same values as the backend `ThemePreference` StrEnum. */
  theme: Theme;
  /** Palette colour name, validated server-side against ^[a-z][a-z-]{0,19}$. */
  accent: string;
  created_at: string;
  /** When the address was confirmed; null until then (verification never blocks the app). */
  email_verified_at: string | null;
  /** A visitor's temporary demo account (POST /auth/demo). */
  is_demo: boolean;
  /** When a demo account stops working and is deleted; null for real accounts. */
  expires_at: string | null;
};

/** `AuthConfig` (GET /auth/config): what this server can offer before anyone signs in. */
export type AuthConfig = {
  /** False when the server sends no email: no resend, no password reset. */
  email_delivery: boolean;
  /** False when "Try the demo" is switched off. */
  demo_accounts: boolean;
};

/** `AuthResponse`: body of POST /auth/register, /auth/login and /auth/refresh. */
export type AuthResponse = {
  access_token: string;
  token_type: 'bearer';
  /** Access-token lifetime in seconds, counted from when the response arrives. */
  expires_in: number;
  user: User;
};
