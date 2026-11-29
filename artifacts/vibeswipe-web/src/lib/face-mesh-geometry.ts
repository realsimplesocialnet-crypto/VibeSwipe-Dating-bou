/**
 * Face-shape embedding from MediaPipe Face Mesh.
 * Landmark geometry measures face shape, not identity. It is a soft check.
 */

export const FACE_MATCH_THRESHOLD = 0.8;
export const LANDMARK_COUNT = 468;
export const FACE_MISMATCH_MESSAGE = "Face doesn't match your profile photo — try again with better lighting";

export const YAW_TURN = 0.22;
export const SLOW_TURN_MS = 500;
export const YAW_JUMP_LIMIT = 0.28;
export const TURN_HOLD_MS = 80;

/** Person's right eye, image-left on an unmirrored front camera: outer, upper, upper, inner, lower, lower. */
export const RIGHT_EYE = [33, 160, 158, 133, 153, 144] as const;
/** Person's left eye: inner, upper, upper, outer, lower, lower. */
export const LEFT_EYE = [362, 385, 387, 263, 373, 380] as const;

const RIGHT_EYE_OUTER = 33;
const RIGHT_EYE_INNER = 133;
const LEFT_EYE_OUTER = 263;
const LEFT_EYE_INNER = 362;
const FACE_LEFT_EDGE = 234;
const FACE_RIGHT_EDGE = 454;
const NOSE_TIP = 1;

export type FaceLandmark = { x: number; y: number; z?: number };

export type LivenessPhase = "blink" | "left" | "right" | "done";

export type LivenessState = {
  phase: LivenessPhase;
  baselineEar: number | null;
  samples: number;
  open: boolean;
  dipped: boolean;
  dipAt: number | null;
  phaseStartedAt: number;
  lastYaw: number | null;
  sawCenter: boolean;
  leftSeenAt: number | null;
  rightSeenAt: number | null;
  /** When yaw left the neutral pose toward the current target. */
  turnStartedAt: number | null;
  /** The target was reached quicker than a slow turn, so holding there does not count. */
  turnRejected: boolean;
};

function landmark(landmarks: readonly FaceLandmark[], index: number): FaceLandmark | null {
  const point = landmarks[index];
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  return point;
}

function distance(a: FaceLandmark, b: FaceLandmark): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function eyeAspectRatio(landmarks: readonly FaceLandmark[], indices: readonly number[]): number {
  const points = indices.map((index) => landmark(landmarks, index));
  if (points.some((point) => point == null)) return 0;
  const [p1, p2, p3, p4, p5, p6] = points as FaceLandmark[];
  const horizontal = distance(p1, p4);
  if (horizontal < 1e-6) return 0;
  return (distance(p2, p6) + distance(p3, p5)) / (2 * horizontal);
}

export function averageEyeAspectRatio(landmarks: readonly FaceLandmark[]): number {
  return (eyeAspectRatio(landmarks, RIGHT_EYE) + eyeAspectRatio(landmarks, LEFT_EYE)) / 2;
}

/**
 * Positive yaw means the user's left when the preview is mirrored
 * (nose moves toward the image-right of an unmirrored front-camera frame).
 */
export function estimateUserYaw(landmarks: readonly FaceLandmark[]): number {
  const left = landmark(landmarks, FACE_LEFT_EDGE);
  const right = landmark(landmarks, FACE_RIGHT_EDGE);
  const nose = landmark(landmarks, NOSE_TIP);
  if (!left || !right || !nose) return 0;
  const span = right.x - left.x;
  if (Math.abs(span) < 1e-6) return 0;
  const mid = (left.x + right.x) / 2;
  return (nose.x - mid) / (span / 2);
}

function midpoint(a: FaceLandmark, b: FaceLandmark): FaceLandmark {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** Center, remove roll, and scale by inter-ocular distance. Returns 468 x/y pairs. */
export function normalizeLandmarks(landmarks: readonly FaceLandmark[]): number[] | null {
  if (landmarks.length < LANDMARK_COUNT) return null;
  const points: FaceLandmark[] = [];
  for (let index = 0; index < LANDMARK_COUNT; index++) {
    const point = landmark(landmarks, index);
    if (!point) return null;
    points.push(point);
  }
  const rightOuter = points[RIGHT_EYE_OUTER];
  const rightInner = points[RIGHT_EYE_INNER];
  const leftOuter = points[LEFT_EYE_OUTER];
  const leftInner = points[LEFT_EYE_INNER];
  if (!rightOuter || !rightInner || !leftOuter || !leftInner) return null;
  const rightEye = midpoint(rightOuter, rightInner);
  const leftEye = midpoint(leftOuter, leftInner);
  const eyeDx = rightEye.x - leftEye.x;
  const eyeDy = rightEye.y - leftEye.y;
  const interOcular = Math.hypot(eyeDx, eyeDy);
  if (interOcular < 1e-6) return null;
  const roll = Math.atan2(eyeDy, eyeDx);
  const cos = Math.cos(-roll);
  const sin = Math.sin(-roll);
  let originX = 0;
  let originY = 0;
  for (const point of points) {
    originX += point.x;
    originY += point.y;
  }
  originX /= LANDMARK_COUNT;
  originY /= LANDMARK_COUNT;
  const embedding = new Array<number>(LANDMARK_COUNT * 2);
  for (let index = 0; index < LANDMARK_COUNT; index++) {
    const point = points[index]!;
    const x = point.x - originX;
    const y = point.y - originY;
    embedding[index * 2] = (x * cos - y * sin) / interOcular;
    embedding[index * 2 + 1] = (x * sin + y * cos) / interOcular;
  }
  return embedding;
}

export function cosineSimilarity(left: readonly number[], right: readonly number[]): number {
  if (left.length === 0 || left.length !== right.length) return 0;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index++) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

export function facesMatch(left: readonly number[], right: readonly number[]): boolean {
  return cosineSimilarity(left, right) >= FACE_MATCH_THRESHOLD;
}

export function initialLiveness(now: number): LivenessState {
  return {
    phase: "blink",
    baselineEar: null,
    samples: 0,
    open: false,
    dipped: false,
    dipAt: null,
    phaseStartedAt: now,
    lastYaw: null,
    sawCenter: false,
    leftSeenAt: null,
    rightSeenAt: null,
    turnStartedAt: null,
    turnRejected: false,
  };
}

export function livenessPrompt(state: LivenessState): string {
  if (state.phase === "blink") return "Blink naturally";
  if (state.phase === "left") return "Slowly turn your head left";
  if (state.phase === "right") return "Slowly turn your head right";
  return "Hold still";
}

export function livenessProgress(state: LivenessState): number {
  if (state.phase === "blink") return state.dipped ? 0.24 : state.open ? 0.12 : 0.06;
  if (state.phase === "left") return 0.48;
  if (state.phase === "right") return 0.74;
  return 1;
}

function jumped(previous: number | null, yaw: number): boolean {
  return previous != null && Math.abs(yaw - previous) > YAW_JUMP_LIMIT;
}

export function advanceLiveness(state: LivenessState, ear: number, yaw: number, now: number): LivenessState {
  if (state.phase === "done") return state;
  const next: LivenessState = { ...state, lastYaw: yaw };
  if (state.phase === "blink") {
    let baseline = state.baselineEar;
    let samples = state.samples;
    if (samples < 8 && ear > 0.15) {
      baseline = baseline == null ? ear : (baseline * samples + ear) / (samples + 1);
      samples += 1;
    }
    const base = baseline ?? ear;
    const openLevel = Math.max(0.2, base * 0.92);
    const dipLevel = Math.min(0.2, base * 0.65);
    const recoverLevel = Math.max(dipLevel + 0.04, base * 0.85);
    const open = state.open || ear >= openLevel;
    let dipped = state.dipped;
    let dipAt = state.dipAt;
    if (open && ear <= dipLevel) {
      dipped = true;
      dipAt = dipAt ?? now;
    }
    if (dipped && dipAt != null && now - dipAt > 900) {
      dipped = false;
      dipAt = null;
    }
    if (dipped && dipAt != null && ear >= recoverLevel) {
      return {
        ...next,
        phase: "left",
        baselineEar: baseline,
        samples,
        open: true,
        dipped: true,
        dipAt,
        phaseStartedAt: now,
        sawCenter: Math.abs(yaw) < 0.12,
        leftSeenAt: null,
        rightSeenAt: null,
        turnStartedAt: null,
        turnRejected: false,
      };
    }
    return { ...next, baselineEar: baseline, samples, open, dipped, dipAt };
  }

  if (jumped(state.lastYaw, yaw)) {
    return {
      ...next,
      phaseStartedAt: now,
      sawCenter: state.phase === "left" ? Math.abs(yaw) < 0.12 : state.sawCenter,
      leftSeenAt: null,
      rightSeenAt: null,
      turnStartedAt: null,
      turnRejected: false,
    };
  }

  if (state.phase === "left") {
    const sawCenter = state.sawCenter || yaw < 0.1;
    if (!sawCenter) return { ...next, sawCenter, leftSeenAt: null };
    if (yaw < 0.1 || (state.turnRejected && yaw < YAW_TURN)) {
      return { ...next, sawCenter: true, turnStartedAt: yaw < 0.1 ? null : now, turnRejected: false, leftSeenAt: null };
    }
    const turnStartedAt = state.turnStartedAt ?? now;
    if (yaw >= YAW_TURN) {
      if (state.turnRejected || now - turnStartedAt < SLOW_TURN_MS) {
        return { ...next, sawCenter, turnStartedAt, turnRejected: true, leftSeenAt: null };
      }
      const seen = state.leftSeenAt ?? now;
      if (now - seen >= TURN_HOLD_MS) {
        return {
          ...next,
          phase: "right",
          phaseStartedAt: now,
          sawCenter: false,
          leftSeenAt: seen,
          rightSeenAt: null,
          turnStartedAt: null,
          turnRejected: false,
        };
      }
      return { ...next, sawCenter, turnStartedAt, turnRejected: false, leftSeenAt: seen };
    }
    return { ...next, sawCenter, turnStartedAt, leftSeenAt: null };
  }

  if (yaw >= YAW_TURN || (state.turnRejected && yaw > -YAW_TURN)) {
    return { ...next, turnStartedAt: yaw >= YAW_TURN ? null : now, turnRejected: false, rightSeenAt: null };
  }
  const turnStartedAt = state.turnStartedAt ?? now;
  if (yaw <= -YAW_TURN) {
    if (state.turnRejected || now - turnStartedAt < SLOW_TURN_MS) {
      return { ...next, turnStartedAt, turnRejected: true, rightSeenAt: null };
    }
    const seen = state.rightSeenAt ?? now;
    if (now - seen >= TURN_HOLD_MS) return { ...next, phase: "done", rightSeenAt: seen, turnRejected: false };
    return { ...next, turnStartedAt, turnRejected: false, rightSeenAt: seen };
  }
  return { ...next, turnStartedAt, rightSeenAt: null };
}

export function formatLockoutCountdown(remainingMs: number): string {
  const total = Math.max(0, Math.ceil(remainingMs / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${hours}h ${String(minutes).padStart(2, "0")}m ${String(seconds).padStart(2, "0")}s`;
}
