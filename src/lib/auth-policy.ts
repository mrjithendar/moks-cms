/**
 * How sign-in is protected, as lib/auth.ts configures Better Auth: how long a session lasts, when it must be recent, and
 * how many attempts each sign-in path allows. Fixed in the site's code (there is no setting for them); kept here, pure,
 * so Admin settings → Security & privacy shows the values that are in effect instead of a copy of them (D-169).
 */

/** A session lasts 7 days and is extended once a day while it is used. */
export const SESSION_EXPIRES_SECONDS = 60 * 60 * 24 * 7;
export const SESSION_UPDATE_AGE_SECONDS = 60 * 60 * 24;

/** Changing connected accounts needs a session younger than this (seconds); older sessions sign in again first. */
export const FRESH_SESSION_SECONDS = 60 * 60;

/** Better Auth's rate limit: every auth path, per client IP. */
export const AUTH_RATE_LIMIT = { window: 60, max: 100 } as const;

/** Stricter limits on the paths people sign in, sign up and reset passwords with (window in seconds). */
export const AUTH_RATE_LIMIT_RULES: Readonly<Record<string, { window: number; max: number }>> = {
  "/sign-in/email": { window: 60, max: 5 },
  "/sign-up/email": { window: 3600, max: 5 },
  "/request-password-reset": { window: 3600, max: 3 },
  "/sign-in/social": { window: 60, max: 10 },
  "/callback/*": { window: 60, max: 20 },
  "/link-social": { window: 600, max: 10 },
  "/unlink-account": { window: 600, max: 10 },
};
