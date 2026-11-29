import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  FACE_MATCH_THRESHOLD,
  FACE_MISMATCH_MESSAGE,
  LANDMARK_COUNT,
  SLOW_TURN_MS,
  TURN_HOLD_MS,
  YAW_JUMP_LIMIT,
  YAW_TURN,
  advanceLiveness,
  averageEyeAspectRatio,
  cosineSimilarity,
  estimateUserYaw,
  facesMatch,
  formatLockoutCountdown,
  initialLiveness,
  normalizeLandmarks,
} from "../src/lib/face-mesh-geometry.ts";

function syntheticFace() {
  const points = Array.from({ length: LANDMARK_COUNT }, (_, index) => ({
    x: (index % 26) * 0.008 + 0.1,
    y: Math.floor(index / 26) * 0.01 + 0.1,
    z: 0,
  }));
  points[33] = { x: 0.32, y: 0.4, z: 0 };
  points[133] = { x: 0.42, y: 0.4, z: 0 };
  points[160] = { x: 0.35, y: 0.34, z: 0 };
  points[158] = { x: 0.39, y: 0.34, z: 0 };
  points[153] = { x: 0.39, y: 0.46, z: 0 };
  points[144] = { x: 0.35, y: 0.46, z: 0 };
  points[362] = { x: 0.58, y: 0.4, z: 0 };
  points[263] = { x: 0.68, y: 0.4, z: 0 };
  points[385] = { x: 0.6, y: 0.34, z: 0 };
  points[387] = { x: 0.64, y: 0.34, z: 0 };
  points[373] = { x: 0.64, y: 0.46, z: 0 };
  points[380] = { x: 0.6, y: 0.46, z: 0 };
  points[234] = { x: 0.2, y: 0.5, z: 0 };
  points[454] = { x: 0.8, y: 0.5, z: 0 };
  points[1] = { x: 0.5, y: 0.52, z: 0 };
  return points;
}

function transform(points, { dx, dy, scale, roll }) {
  const cos = Math.cos(roll);
  const sin = Math.sin(roll);
  return points.map((point) => ({
    x: scale * (point.x * cos - point.y * sin) + dx,
    y: scale * (point.x * sin + point.y * cos) + dy,
    z: point.z,
  }));
}

test("the pass threshold is the named constant 0.8", () => {
  assert.equal(FACE_MATCH_THRESHOLD, 0.8);
  assert.equal(facesMatch([1, 0], [1, 0]), true);
  assert.equal(facesMatch([1, 0], [0, 1]), false);
  assert.equal(FACE_MISMATCH_MESSAGE, "Face doesn't match your profile photo — try again with better lighting");
});

test("normalization is unchanged by translation, scale, and roll", () => {
  const face = syntheticFace();
  const original = normalizeLandmarks(face);
  const moved = normalizeLandmarks(transform(face, { dx: 3.2, dy: -1.4, scale: 2.6, roll: 0.45 }));
  assert.ok(original);
  assert.ok(moved);
  assert.equal(original.length, LANDMARK_COUNT * 2);
  assert.ok(cosineSimilarity(original, moved) > 0.999);
});

test("eye aspect ratio drops when the eyelids close and yaw follows the nose", () => {
  const open = syntheticFace();
  const closed = syntheticFace();
  for (const index of [160, 158, 153, 144, 385, 387, 373, 380]) closed[index] = { ...closed[index], y: 0.4 };
  assert.ok(averageEyeAspectRatio(open) > averageEyeAspectRatio(closed));
  assert.ok(Math.abs(estimateUserYaw(open)) < 0.05);
  const turnedLeft = syntheticFace();
  turnedLeft[1] = { x: 0.72, y: 0.52, z: 0 };
  assert.ok(estimateUserYaw(turnedLeft) > YAW_TURN);
});

test("liveness requires a blink, then a slow turn left, then right", () => {
  let state = initialLiveness(0);
  for (let frame = 0; frame < 6; frame++) state = advanceLiveness(state, 0.3, 0, frame * 40);
  assert.equal(state.phase, "blink");
  state = advanceLiveness(state, 0.1, 0, 300);
  assert.equal(state.dipped, true);
  state = advanceLiveness(state, 0.3, 0, 480);
  assert.equal(state.phase, "left");
  const leftStart = state.phaseStartedAt;
  state = advanceLiveness(state, 0.28, 0.05, leftStart + 600);
  assert.equal(state.phase, "left");
  state = advanceLiveness(state, 0.28, 0.12, leftStart + 700);
  state = advanceLiveness(state, 0.28, 0.18, leftStart + 900);
  state = advanceLiveness(state, 0.28, YAW_TURN + 0.02, leftStart + 700 + SLOW_TURN_MS);
  assert.equal(state.phase, "left");
  state = advanceLiveness(state, 0.28, YAW_TURN + 0.04, leftStart + 700 + SLOW_TURN_MS + TURN_HOLD_MS);
  assert.equal(state.phase, "right");
  const rightStart = state.phaseStartedAt;
  state = advanceLiveness(state, 0.28, 0.24, rightStart + 600);
  assert.equal(state.phase, "right");
  state = advanceLiveness(state, 0.28, 0.12, rightStart + 700);
  state = advanceLiveness(state, 0.28, -0.05, rightStart + 900);
  state = advanceLiveness(state, 0.28, -YAW_TURN - 0.02, rightStart + 700 + SLOW_TURN_MS);
  assert.equal(state.phase, "right");
  state = advanceLiveness(state, 0.28, -YAW_TURN - 0.04, rightStart + 700 + SLOW_TURN_MS + TURN_HOLD_MS);
  assert.equal(state.phase, "done");
});

test("idle time and a quick head flick do not count as a slow turn", () => {
  let state = initialLiveness(0);
  for (let frame = 0; frame < 6; frame++) state = advanceLiveness(state, 0.3, 0, frame * 40);
  state = advanceLiveness(state, 0.1, 0, 300);
  state = advanceLiveness(state, 0.3, 0, 480);
  const started = state.phaseStartedAt;
  state = advanceLiveness(state, 0.28, 0.02, started + 600);
  state = advanceLiveness(state, 0.28, YAW_TURN + 0.02, started + 700);
  state = advanceLiveness(state, 0.28, YAW_TURN + 0.04, started + 800 + TURN_HOLD_MS);
  assert.equal(state.phase, "left");
  assert.equal(state.turnRejected, true);
});

test("a snapped head turn does not satisfy the slow-turn step", () => {
  let state = initialLiveness(0);
  for (let frame = 0; frame < 6; frame++) state = advanceLiveness(state, 0.3, 0, frame * 40);
  state = advanceLiveness(state, 0.1, 0, 300);
  state = advanceLiveness(state, 0.3, 0, 480);
  assert.equal(state.phase, "left");
  const started = state.phaseStartedAt;
  state = advanceLiveness(state, 0.28, YAW_JUMP_LIMIT + 0.1, started + 30);
  assert.equal(state.phase, "left");
  assert.equal(state.leftSeenAt, null);
});

test("the lockout countdown stays readable", () => {
  assert.equal(formatLockoutCountdown((2 * 3600 + 3 * 60 + 4) * 1000), "2h 03m 04s");
  assert.equal(formatLockoutCountdown(0), "0h 00m 00s");
});

test("Face Mesh is loaded from jsDelivr only when verification starts", () => {
  const page = readFileSync(new URL("../src/pages/face-verification.tsx", import.meta.url), "utf8");
  const loader = readFileSync(new URL("../src/lib/face-mesh-loader.ts", import.meta.url), "utf8");
  assert.match(loader, /https:\/\/cdn\.jsdelivr\.net\/npm\/@mediapipe\/face_mesh@0\.4\.1633559619/);
  assert.match(page, /async function startVerification/);
  assert.match(page, /await ensureReader\(\)/);
  assert.match(page, /await loadFaceMesh\(\)/);
  assert.match(page, /onClick=\{\(\) => void startVerification\(\)\}/);
  assert.match(page, /rounded-full/);
  assert.match(page, /framer-motion/);
  assert.equal((page.match(/ensureReader\(/g) ?? []).length, 2);
  assert.doesNotMatch(page.slice(0, page.indexOf("export default function")), /loadFaceMesh\(/);
  assert.doesNotMatch(page, /Luxand/i);
});
