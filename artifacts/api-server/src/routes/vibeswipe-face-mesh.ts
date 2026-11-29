import { getAuth } from "@clerk/express";
import { db, profilesTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { Router, type IRouter } from "express";
import { requireAuth } from "../middlewares/auth";
import {
  applyVerificationOutcome,
  verificationView,
  type LockoutProfile,
} from "../lib/face-mesh-lockout";

const router: IRouter = Router();
router.use(requireAuth);
router.use("/vibeswipe/face-mesh-verification", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

function toLockout(profile: {
  isVerified: boolean;
  verificationAttempts: number;
  verificationLockedUntil: Date | null;
  deactivated: boolean;
  adminSuspended: boolean;
  isDemo: boolean;
}): LockoutProfile {
  return {
    isVerified: profile.isVerified,
    verificationAttempts: profile.verificationAttempts,
    verificationLockedUntil: profile.verificationLockedUntil,
    deactivated: profile.deactivated,
    adminSuspended: profile.adminSuspended,
    isDemo: profile.isDemo,
  };
}

router.get("/vibeswipe/face-mesh-verification", async (req, res): Promise<void> => {
  const [profile] = await db.select().from(profilesTable).where(eq(profilesTable.id, getAuth(req).userId!)).limit(1);
  if (!profile) {
    res.status(404).json({ error: "Complete your profile first." });
    return;
  }
  res.json({
    ...verificationView(toLockout(profile), new Date()),
    hasProfilePhoto: Boolean(profile.photos[0]),
  });
});

router.post("/vibeswipe/face-mesh-verification", async (req, res): Promise<void> => {
  const outcome = req.body && typeof req.body === "object" ? (req.body as { outcome?: unknown }).outcome : undefined;
  if (outcome !== "pass" && outcome !== "fail") {
    res.status(400).json({ error: "Verification result was not understood." });
    return;
  }
  const userId = getAuth(req).userId!;
  const now = new Date();
  const result = await db.transaction(async (tx) => {
    const [profile] = await tx.select().from(profilesTable).where(eq(profilesTable.id, userId)).for("update").limit(1);
    if (!profile) return { missing: true as const };
    if (outcome === "pass" && !profile.photos[0]) {
      return { missingPhoto: true as const };
    }
    const decision = applyVerificationOutcome(toLockout(profile), outcome, now);
    if (decision.patch) {
      await tx.update(profilesTable).set({
        isVerified: decision.patch.isVerified,
        verificationAttempts: decision.patch.verificationAttempts,
        verificationLockedUntil: decision.patch.verificationLockedUntil,
        updatedAt: now,
      }).where(eq(profilesTable.id, userId));
    }
    return { decision, hasProfilePhoto: Boolean(profile.photos[0]) };
  });
  if ("missing" in result) {
    res.status(404).json({ error: "Complete your profile first." });
    return;
  }
  if ("missingPhoto" in result) {
    res.status(400).json({ error: "Add a profile photo before verifying." });
    return;
  }
  const { decision, hasProfilePhoto } = result;
  if (decision.httpStatus === 423 && decision.view.lockedUntil) {
    const seconds = Math.max(1, Math.ceil((Date.parse(decision.view.lockedUntil) - now.getTime()) / 1000));
    res.setHeader("Retry-After", String(seconds));
  }
  res.status(decision.httpStatus).json({
    ...decision.view,
    hasProfilePhoto,
    ...(decision.error ? { error: decision.error } : {}),
  });
});

export default router;
