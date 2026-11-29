import type { FaceLandmark } from "@/lib/face-mesh-geometry";

export const FACE_MESH_CDN = "https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4.1633559619";

export type FaceCheckKind = "cdn" | "noface" | "camera";

export class FaceCheckError extends Error {
  readonly kind: FaceCheckKind;
  constructor(kind: FaceCheckKind) {
    super(kind);
    this.name = "FaceCheckError";
    this.kind = kind;
  }
}

export type FaceMeshResults = {
  multiFaceLandmarks?: FaceLandmark[][];
};

export type FaceMeshHandle = {
  setOptions(options: {
    maxNumFaces: number;
    refineLandmarks: boolean;
    minDetectionConfidence: number;
    minTrackingConfidence: number;
  }): void;
  onResults(listener: (results: FaceMeshResults) => void): void;
  send(input: { image: CanvasImageSource }): Promise<void>;
  close(): void;
};

type FaceMeshConstructor = new (config: { locateFile: (file: string) => string }) => FaceMeshHandle;

declare global {
  interface Window {
    FaceMesh?: FaceMeshConstructor;
  }
}

let loading: Promise<void> | null = null;

/** Loads the Face Mesh script from jsDelivr. Call only after the user taps Verify. */
export function loadFaceMesh(): Promise<void> {
  if (typeof window !== "undefined" && window.FaceMesh) return Promise.resolve();
  if (loading) return loading;
  loading = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `${FACE_MESH_CDN}/face_mesh.js`;
    script.async = true;
    script.crossOrigin = "anonymous";
    const fail = () => {
      script.remove();
      loading = null;
      reject(new FaceCheckError("cdn"));
    };
    script.onload = () => {
      if (window.FaceMesh) resolve();
      else fail();
    };
    script.onerror = fail;
    document.head.appendChild(script);
  });
  return loading;
}

export function createFaceMesh(): FaceMeshHandle {
  const FaceMesh = window.FaceMesh;
  if (!FaceMesh) throw new FaceCheckError("cdn");
  const mesh = new FaceMesh({
    locateFile: (file) => `${FACE_MESH_CDN}/${file}`,
  });
  mesh.setOptions({
    maxNumFaces: 1,
    refineLandmarks: false,
    minDetectionConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  return mesh;
}

export type FaceMeshReader = {
  detect(image: CanvasImageSource, signal?: AbortSignal): Promise<FaceLandmark[] | null>;
};

type DetectionSlot = {
  status: "waiting" | "discard" | "done";
  finish: (landmarks: FaceLandmark[] | null) => void;
};

export function bindFaceMesh(mesh: FaceMeshHandle): FaceMeshReader {
  const queue: DetectionSlot[] = [];
  const dropFinished = () => {
    while (queue[0]?.status === "done") queue.shift();
  };
  mesh.onResults((results) => {
    const slot = queue.find((item) => item.status !== "done");
    if (!slot) return;
    if (slot.status === "discard") {
      slot.status = "done";
      dropFinished();
      return;
    }
    const raw = results.multiFaceLandmarks?.[0];
    const landmarks = raw && raw.length >= 468 ? raw.slice(0, 468) : null;
    slot.status = "done";
    dropFinished();
    slot.finish(landmarks);
  });
  return {
    detect(image, signal) {
      if (signal?.aborted) return Promise.reject(new DOMException("aborted", "AbortError"));
      return new Promise((resolve, reject) => {
        const slot: DetectionSlot = { status: "waiting", finish: () => undefined };
        const settleWithoutResult = () => {
          if (slot.status === "waiting") slot.status = "discard";
        };
        const timer = window.setTimeout(() => {
          if (slot.status !== "waiting") return;
          settleWithoutResult();
          resolve(null);
        }, 5000);
        const onAbort = () => {
          if (slot.status !== "waiting") return;
          window.clearTimeout(timer);
          settleWithoutResult();
          reject(new DOMException("aborted", "AbortError"));
        };
        slot.finish = (landmarks) => {
          window.clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          resolve(landmarks);
        };
        queue.push(slot);
        signal?.addEventListener("abort", onAbort, { once: true });
        mesh.send({ image }).catch((error: unknown) => {
          window.clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          if (slot.status === "done") return;
          const stillWaiting = slot.status === "waiting";
          slot.status = "done";
          dropFinished();
          if (stillWaiting) reject(error instanceof FaceCheckError ? error : new FaceCheckError("cdn"));
        });
      });
    },
  };
}
