import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  applyVerificationOutcome,
  MAX_VERIFICATION_ATTEMPTS,
  VERIFICATION_LOCKOUT_MS,
  type LockoutProfile,
} from "../src/lib/face-mesh-lockout.ts";

const now = new Date("2026-11-29T12:00:00.000Z");

function profile(overrides: Partial<LockoutProfile> = {}): LockoutProfile {
  return {
    isVerified: false,
    verificationAttempts: 0,
    verificationLockedUntil: null,
    deactivated: false,
    adminSuspended: false,
    isDemo: false,
    ...overrides,
  };
}

test("three failed checks lock verification for 24 hours and a pass during the lock is refused", () => {
  assert.equal(MAX_VERIFICATION_ATTEMPTS, 3);
  assert.equal(VERIFICATION_LOCKOUT_MS, 24 * 60 * 60 * 1000);
  let current = profile();
  for (let attempt = 1; attempt <= 2; attempt++) {
    const decision = applyVerificationOutcome(current, "fail", now);
    assert.equal(decision.httpStatus, 200);
    assert.equal(decision.view.locked, false);
    assert.equal(decision.view.attempts, attempt);
    assert.equal(decision.view.verified, false);
    current = { ...current, ...decision.patch! };
  }
  const third = applyVerificationOutcome(current, "fail", now);
  assert.equal(third.view.locked, true);
  assert.equal(third.view.attempts, 3);
  assert.equal(Date.parse(third.view.lockedUntil!) - now.getTime(), VERIFICATION_LOCKOUT_MS);
  current = { ...current, ...third.patch! };

  const blockedPass = applyVerificationOutcome(current, "pass", new Date(now.getTime() + 60_000));
  assert.equal(blockedPass.httpStatus, 423);
  assert.equal(blockedPass.patch, null);
  assert.equal(blockedPass.view.verified, false);

  const blockedFail = applyVerificationOutcome(current, "fail", new Date(now.getTime() + 60_000));
  assert.equal(blockedFail.httpStatus, 423);
  assert.equal(blockedFail.patch, null);
  assert.equal(blockedFail.view.attempts, 3);
});

test("a pass marks the account verified and clears attempts, including after earlier failures", () => {
  const decision = applyVerificationOutcome(profile({ verificationAttempts: 2 }), "pass", now);
  assert.equal(decision.httpStatus, 200);
  assert.equal(decision.patch?.isVerified, true);
  assert.equal(decision.patch?.verificationAttempts, 0);
  assert.equal(decision.patch?.verificationLockedUntil, null);
  assert.equal(decision.view.verified, true);
});

test("an expired lockout starts the attempt count over", () => {
  const locked = profile({
    verificationAttempts: 3,
    verificationLockedUntil: new Date(now.getTime() - 1000),
  });
  const decision = applyVerificationOutcome(locked, "fail", now);
  assert.equal(decision.httpStatus, 200);
  assert.equal(decision.view.attempts, 1);
  assert.equal(decision.view.locked, false);
  assert.equal(decision.patch?.verificationLockedUntil, null);
});

test("suspended, deactivated, and demo accounts cannot be verified", () => {
  for (const overrides of [{ adminSuspended: true }, { deactivated: true }, { isDemo: true }]) {
    const decision = applyVerificationOutcome(profile(overrides), "pass", now);
    assert.equal(decision.httpStatus, 403);
    assert.equal(decision.patch, null);
    assert.equal(decision.view.verified, false);
  }
});

test("lockout columns live on the profile row and the route enforces them inside a transaction", () => {
  const schema = readFileSync(new URL("../../../lib/db/src/schema/vibeswipe.ts", import.meta.url), "utf8");
  const migration = readFileSync(new URL("../src/lib/face-verification-schema.ts", import.meta.url), "utf8");
  const route = readFileSync(new URL("../src/routes/vibeswipe-face-mesh.ts", import.meta.url), "utf8");
  assert.match(schema, /verificationAttempts: integer\("verification_attempts"\)/);
  assert.match(schema, /verificationLockedUntil: timestamp\("verification_locked_until"/);
  assert.match(migration, /verification_attempts integer NOT NULL DEFAULT 0/);
  assert.match(migration, /verification_locked_until timestamptz/);
  assert.match(route, /\.for\("update"\)/);
  assert.match(route, /applyVerificationOutcome/);
  assert.match(route, /isVerified: decision\.patch\.isVerified/);
  assert.doesNotMatch(route, /supabase/i);
});
