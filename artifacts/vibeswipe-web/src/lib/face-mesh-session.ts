import {
  advanceLiveness,
  averageEyeAspectRatio,
  estimateUserYaw,
  initialLiveness,
  livenessProgress,
  livenessPrompt,
  type FaceLandmark,
  type LivenessPhase,
} from "@/lib/face-mesh-geometry";
import { FaceCheckError, type FaceMeshReader } from "@/lib/face-mesh-loader";

export type LivePhase = LivenessPhase | "hold";

export type LiveProgress = {
  phase: LivePhase;
  prompt: string;
  progress: number;
};

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

export async function runLiveness(
  video: HTMLVideoElement,
  reader: FaceMeshReader,
  onProgress: (progress: LiveProgress) => void,
  signal: AbortSignal,
): Promise<FaceLandmark[]> {
  let state = initialLiveness(Date.now());
  let missingSince: number | null = null;
  let holdStarted: number | null = null;
  let best: { landmarks: FaceLandmark[]; yaw: number } | null = null;
  let lastKey = "";
  const started = Date.now();
  const report = (progress: LiveProgress) => {
    const key = `${progress.phase}|${progress.prompt}|${Math.round(progress.progress * 20)}`;
    if (key === lastKey) return;
    lastKey = key;
    onProgress(progress);
  };
  report({ phase: "blink", prompt: livenessPrompt(state), progress: livenessProgress(state) });

  while (!signal.aborted) {
    if (video.readyState < 2 || video.videoWidth === 0) {
      if (Date.now() - started > 8000) throw new FaceCheckError("camera");
      await nextFrame();
      continue;
    }
    let landmarks: FaceLandmark[] | null;
    try {
      landmarks = await reader.detect(video, signal);
    } catch (error) {
      if (signal.aborted || (error instanceof DOMException && error.name === "AbortError")) {
        throw new DOMException("aborted", "AbortError");
      }
      throw error instanceof FaceCheckError ? error : new FaceCheckError("cdn");
    }
    if (signal.aborted) throw new DOMException("aborted", "AbortError");
    const now = Date.now();
    if (!landmarks) {
      if (missingSince == null) missingSince = now;
      else if (now - missingSince > 2800) throw new FaceCheckError("noface");
      await nextFrame();
      continue;
    }
    missingSince = null;
    const ear = averageEyeAspectRatio(landmarks);
    const yaw = estimateUserYaw(landmarks);
    if (state.phase !== "done") {
      state = advanceLiveness(state, ear, yaw, now);
      if (state.phase === "done") {
        holdStarted = now;
        report({ phase: "hold", prompt: "Look straight at the camera", progress: 0.9 });
      } else {
        report({ phase: state.phase, prompt: livenessPrompt(state), progress: livenessProgress(state) });
      }
    } else {
      const absYaw = Math.abs(yaw);
      if (!best || absYaw < best.yaw) best = { landmarks, yaw: absYaw };
      const frontal = absYaw < 0.18 && ear > 0.16;
      report({ phase: "hold", prompt: frontal ? "Hold still" : "Look straight at the camera", progress: frontal ? 1 : 0.9 });
      if (frontal) return landmarks;
      if (holdStarted != null && now - holdStarted > 4000 && best) return best.landmarks;
    }
    await nextFrame();
  }
  throw new DOMException("aborted", "AbortError");
}

export async function openFrontCamera(): Promise<MediaStream> {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    throw Object.assign(new Error("camera"), { name: "SecurityError" });
  }
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: "user", width: { ideal: 720 }, height: { ideal: 720 } },
  });
}

export function stopStream(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop());
}
