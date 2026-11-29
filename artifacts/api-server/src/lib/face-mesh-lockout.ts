/** Server-side attempt counter and 24-hour lockout for the client-side face-shape check. */

export const MAX_VERIFICATION_ATTEMPTS = 3;
export const VERIFICATION_LOCKOUT_MS = 24 * 60 * 60 * 1000;

export type LockoutProfile = {
  isVerified: boolean;
  verificationAttempts: number;
  verificationLockedUntil: Date | null;
  deactivated: boolean;
  adminSuspended: boolean;
  isDemo: boolean;
};

export type LockoutView = {
  verified: boolean;
  attempts: number;
  maxAttempts: number;
  locked: boolean;
  lockedUntil: string | null;
};

export type LockoutPatch = {
  isVerified: boolean;
  verificationAttempts: number;
  verificationLockedUntil: Date | null;
};

export type LockoutDecision = {
  httpStatus: 200 | 403 | 423;
  error?: string;
  view: LockoutView;
  patch: LockoutPatch | null;
};

function viewFrom(profile: LockoutProfile, now: Date): LockoutView {
  const until = profile.verificationLockedUntil;
  const locked = until != null && until.getTime() > now.getTime();
  const expired = until != null && until.getTime() <= now.getTime();
  return {
    verified: profile.isVerified,
    attempts: locked ? profile.verificationAttempts : expired ? 0 : profile.verificationAttempts,
    maxAttempts: MAX_VERIFICATION_ATTEMPTS,
    locked,
    lockedUntil: locked && until ? until.toISOString() : null,
  };
}

export function verificationView(profile: LockoutProfile, now: Date): LockoutView {
  return viewFrom(profile, now);
}

export function applyVerificationOutcome(
  profile: LockoutProfile,
  outcome: "pass" | "fail",
  now: Date,
): LockoutDecision {
  const view = viewFrom(profile, now);
  if (profile.deactivated || profile.adminSuspended || profile.isDemo) {
    return { httpStatus: 403, error: "This account cannot verify.", view, patch: null };
  }
  if (view.locked) {
    return {
      httpStatus: 423,
      error: "Face verification is locked. Try again when the timer ends.",
      view,
      patch: null,
    };
  }
  if (outcome === "pass" || profile.isVerified) {
    const patch: LockoutPatch = { isVerified: true, verificationAttempts: 0, verificationLockedUntil: null };
    return {
      httpStatus: 200,
      view: { verified: true, attempts: 0, maxAttempts: MAX_VERIFICATION_ATTEMPTS, locked: false, lockedUntil: null },
      patch,
    };
  }
  const attempts = view.attempts + 1;
  const locked = attempts >= MAX_VERIFICATION_ATTEMPTS;
  const lockedUntil = locked ? new Date(now.getTime() + VERIFICATION_LOCKOUT_MS) : null;
  const patch: LockoutPatch = { isVerified: false, verificationAttempts: attempts, verificationLockedUntil: lockedUntil };
  return {
    httpStatus: 200,
    view: {
      verified: false,
      attempts,
      maxAttempts: MAX_VERIFICATION_ATTEMPTS,
      locked,
      lockedUntil: lockedUntil ? lockedUntil.toISOString() : null,
    },
    patch,
  };
}
