import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { ArrowLeft, Check, LoaderCircle, X } from "lucide-react";
import {
  getGetDiscoverProfilesQueryKey,
  getGetMatchesQueryKey,
  getGetMyProfileQueryKey,
  getGetProfileMediaQueryKey,
  getProfileMedia,
  useGetMyProfile,
  useGetProfileMedia,
} from "@workspace/api-client-react";
import {
  FACE_MISMATCH_MESSAGE,
  facesMatch,
  formatLockoutCountdown,
  normalizeLandmarks,
  type FaceLandmark,
} from "@/lib/face-mesh-geometry";
import {
  bindFaceMesh,
  createFaceMesh,
  FaceCheckError,
  loadFaceMesh,
  type FaceCheckKind,
  type FaceMeshHandle,
  type FaceMeshReader,
} from "@/lib/face-mesh-loader";
import { fetchFaceMeshStatus, submitFaceMeshOutcome, type FaceMeshVerificationStatus } from "@/lib/face-mesh-api";
import { openFrontCamera, runLiveness, stopStream, type LiveProgress } from "@/lib/face-mesh-session";
import { settingsBackTarget } from "@/lib/settings-navigation";

type Phase = "intro" | "opening" | "live" | "comparing" | "passed" | "failed" | "locked";
type Issue = { kind: FaceCheckKind; text: string };
const STEPS = [
  { id: "blink", label: "Blink" },
  { id: "left", label: "Turn left" },
  { id: "right", label: "Turn right" },
] as const;

function describeIssue(error: unknown): Issue {
  if (error instanceof FaceCheckError) {
    if (error.kind === "noface") return { kind: "noface", text: "No face found. Look straight at the camera in good light, then try again." };
    if (error.kind === "camera") return { kind: "camera", text: "The camera couldn’t start. Please try again." };
    return { kind: "cdn", text: "Face checking couldn’t load. Check your connection, then try again." };
  }
  const name = error && typeof error === "object" && "name" in error ? String((error as { name: unknown }).name) : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return { kind: "camera", text: "Camera access was blocked. Allow the camera for this site, then try again." };
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return { kind: "camera", text: "No front camera was found on this device." };
  }
  if (name === "NotReadableError") return { kind: "camera", text: "Your camera is busy in another app. Close it there, then try again." };
  return { kind: "cdn", text: "Face checking couldn’t load. Check your connection, then try again." };
}

function pageHidden(): boolean {
  return document.visibilityState === "hidden";
}

function stepReached(phase: LiveProgress["phase"], step: (typeof STEPS)[number]["id"]): boolean {
  const order = ["blink", "left", "right", "hold", "done"];
  return order.indexOf(phase) > order.indexOf(step);
}

async function waitForVideo(ref: { current: HTMLVideoElement | null }, signal: AbortSignal): Promise<HTMLVideoElement> {
  for (let attempt = 0; attempt < 40; attempt++) {
    if (signal.aborted) throw new DOMException("aborted", "AbortError");
    if (ref.current) return ref.current;
    await new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()); });
  }
  throw new FaceCheckError("camera");
}

function captureStill(video: HTMLVideoElement): string {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) return "";
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return "";
  context.translate(width, 0);
  context.scale(-1, 1);
  context.drawImage(video, 0, 0);
  return canvas.toDataURL("image/jpeg", 0.82);
}

async function withProfileImage(reference: string, use: (image: HTMLImageElement) => Promise<FaceLandmark[] | null>): Promise<FaceLandmark[] | null> {
  const blob = reference.startsWith("media:")
    ? await getProfileMedia(reference.slice(6), { responseType: "blob" })
    : await fetch(reference.startsWith("http") ? reference : `/api/storage${reference.startsWith("/") ? reference : `/${reference}`}`).then((response) => {
      if (!response.ok) throw new FaceCheckError("noface");
      return response.blob();
    });
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new FaceCheckError("noface"));
      image.src = objectUrl;
    });
    return await use(image);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function ChosenPhoto({ reference, name }: { reference?: string; name: string }) {
  const id = reference?.startsWith("media:") ? reference.slice(6) : "";
  const media = useGetProfileMedia(id, { query: { enabled: Boolean(id), queryKey: getGetProfileMediaQueryKey(id) } });
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!media.data) return;
    const next = URL.createObjectURL(media.data);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [media.data]);
  if (!url) return <span className="text-4xl font-bold text-[#5c3b78]">{name.slice(0, 1).toUpperCase() || "?"}</span>;
  return <img src={url} alt="" className="h-full w-full object-cover" />;
}

export default function FaceVerificationPage() {
  const backTo = settingsBackTarget(new URLSearchParams(window.location.search).get("returnTo"), "/verify-profile", window.location.origin);
  const qc = useQueryClient();
  const profile = useGetMyProfile();
  const [choice, setChoice] = useState<{ reference: string; source: "gallery" | "upload" } | null>(null);
  const mainPhoto = profile.data?.photos?.[0];
  const selectedChoice = choice ?? (mainPhoto ? { reference: mainPhoto, source: 'gallery' as const } : null);
  const photoReference = selectedChoice?.reference ?? "";
  const [consent, setConsent] = useState(false);
  const [status, setStatus] = useState<FaceMeshVerificationStatus | null>(null);
  const [statusError, setStatusError] = useState(false);
  const [statusToken, setStatusToken] = useState(0);
  const [phase, setPhase] = useState<Phase>("intro");
  const [live, setLive] = useState<LiveProgress>({ phase: "blink", prompt: "Blink naturally", progress: 0.06 });
  const [issue, setIssue] = useState<Issue | null>(null);
  const [outcome, setOutcome] = useState<"pass" | "fail" | null>(null);
  const [still, setStill] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const meshRef = useRef<FaceMeshHandle | null>(null);
  const readerRef = useRef<FaceMeshReader | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const busy = useRef(false);

  useEffect(() => {
    let cancelled = false;
    setStatusError(false);
    fetchFaceMeshStatus()
      .then((next) => { if (!cancelled) setStatus(next); })
      .catch(() => { if (!cancelled) setStatusError(true); });
    return () => { cancelled = true; };
  }, [statusToken]);

  useEffect(() => {
    if (!status || busy.current) return;
    if (status.verified) setPhase("passed");
    else if (status.locked) setPhase("locked");
    else setPhase((current) => (current === "locked" ? "intro" : current));
  }, [status]);

  useEffect(() => {
    if (!status?.locked || !status.lockedUntil) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [status?.locked, status?.lockedUntil]);

  useEffect(() => {
    if (!status?.locked || !status.lockedUntil) return;
    const remaining = Date.parse(status.lockedUntil) - Date.now();
    const id = window.setTimeout(() => setStatusToken((token) => token + 1), Math.max(0, remaining) + 250);
    return () => window.clearTimeout(id);
  }, [status?.locked, status?.lockedUntil]);

  useEffect(() => {
    const releaseCamera = () => {
      abortRef.current?.abort();
      stopStream(streamRef.current);
      streamRef.current = null;
      if (videoRef.current) videoRef.current.srcObject = null;
      busy.current = false;
      setPhase((current) => (current === "live" || current === "opening" || current === "comparing" ? "intro" : current));
    };
    const onVisibility = () => {
      if (pageHidden()) releaseCamera();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", releaseCamera);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", releaseCamera);
      abortRef.current?.abort();
      stopStream(streamRef.current);
      meshRef.current?.close();
    };
  }, []);

  async function ensureReader(): Promise<FaceMeshReader> {
    await loadFaceMesh();
    if (!readerRef.current) {
      const mesh = createFaceMesh();
      meshRef.current = mesh;
      readerRef.current = bindFaceMesh(mesh);
    }
    return readerRef.current;
  }

  async function startVerification() {
    if (busy.current || !consent || !photoReference) return;
    if (status?.locked && status.lockedUntil && Date.parse(status.lockedUntil) > Date.now()) {
      setPhase("locked");
      return;
    }
    busy.current = true;
    setIssue(null);
    setOutcome(null);
    setStill("");
    abortRef.current?.abort();
    const abort = new AbortController();
    abortRef.current = abort;
    const ownsAttempt = () => abortRef.current === abort;
    if (pageHidden()) {
      abort.abort();
      if (ownsAttempt()) busy.current = false;
      return;
    }
    let ownedStream: MediaStream | null = null;
    const cameraPromise = openFrontCamera().then((stream) => {
      if (abort.signal.aborted || !ownsAttempt()) stopStream(stream);
      else {
        ownedStream = stream;
        streamRef.current = stream;
      }
      return stream;
    });
    try {
      setPhase("opening");
      setLive({ phase: "blink", prompt: "Blink naturally", progress: 0.06 });
      const reader = await ensureReader();
      if (!ownsAttempt() || abort.signal.aborted) return;
      const stream = await cameraPromise;
      if (!ownsAttempt() || abort.signal.aborted || pageHidden()) {
        stopStream(stream);
        return;
      }
      ownedStream = stream;
      streamRef.current = stream;
      setPhase("live");
      const video = await waitForVideo(videoRef, abort.signal);
      if (!ownsAttempt() || abort.signal.aborted) return;
      video.srcObject = stream;
      await video.play().catch(() => undefined);
      const liveLandmarks = await runLiveness(video, reader, (progress) => {
        if (ownsAttempt()) setLive(progress);
      }, abort.signal);
      if (!ownsAttempt() || abort.signal.aborted) return;
      setStill(captureStill(video));
      setPhase("comparing");
      const photoLandmarks = await withProfileImage(photoReference, (image) => reader.detect(image, abort.signal));
      if (!ownsAttempt() || abort.signal.aborted) return;
      if (!photoLandmarks) throw new FaceCheckError("noface");
      const liveEmbedding = normalizeLandmarks(liveLandmarks);
      const photoEmbedding = normalizeLandmarks(photoLandmarks);
      if (!liveEmbedding || !photoEmbedding) throw new FaceCheckError("noface");
      const matched = facesMatch(liveEmbedding, photoEmbedding);
      const next = await submitFaceMeshOutcome(matched ? "pass" : "fail");
      if (!ownsAttempt()) return;
      setStatus(next);
      if (next.locked && !next.verified) {
        setOutcome(matched ? null : "fail");
        setPhase("locked");
        return;
      }
      if (matched && next.verified) {
        setOutcome("pass");
        setPhase("passed");
        await qc.invalidateQueries({ queryKey: getGetMyProfileQueryKey() });
        await qc.invalidateQueries({ queryKey: getGetDiscoverProfilesQueryKey() });
        await qc.invalidateQueries({ queryKey: getGetMatchesQueryKey() });
        return;
      }
      setOutcome("fail");
      setPhase("failed");
    } catch (error) {
      if (!ownsAttempt() || abort.signal.aborted) return;
      setIssue(describeIssue(error));
      setPhase("failed");
    } finally {
      abort.abort();
      stopStream(ownedStream);
      if (streamRef.current === ownedStream) streamRef.current = null;
      if (ownsAttempt()) {
        if (videoRef.current?.srcObject === ownedStream) videoRef.current.srcObject = null;
        busy.current = false;
      }
    }
  }

  const lockedRemaining = status?.lockedUntil ? Math.max(0, Date.parse(status.lockedUntil) - now) : 0;
  const showCamera = phase === "opening" || phase === "live" || phase === "comparing";
  const showPass = phase === "passed" || outcome === "pass";
  const showFailMark = outcome === "fail";
  const attemptsLeft = status ? Math.max(0, status.maxAttempts - status.attempts) : null;
  const name = profile.data?.name ?? "";

  return <div className="min-h-[100dvh] bg-[#f4eef8] px-4 pb-10 pt-4 text-[#241433]">
    <div className="mx-auto flex w-full max-w-md flex-col">
      <header className="mb-4 grid grid-cols-[44px_1fr_44px] items-center">
        <Link href={backTo} replace aria-label="Back" data-testid="link-verify-back" className="flex h-11 w-11 items-center justify-center rounded-full bg-white text-[#5c3b78] shadow-sm ring-1 ring-[#5c3b78]/15"><ArrowLeft size={18} /></Link>
        <h1 className="text-center text-lg font-extrabold tracking-tight">Face verification</h1>
        <span />
      </header>

      <motion.article
        initial={{ opacity: 0, y: 18 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: [0.22, 0.8, 0.2, 1] }}
        className="rounded-[32px] bg-white px-5 py-6 text-[#241433] shadow-[0_24px_60px_rgba(92,59,120,0.18)]"
        data-testid="card-face-verification"
      >
        <div className="mx-auto relative h-[min(72vw,280px)] w-[min(72vw,280px)]">
          <div className={`h-full w-full overflow-hidden rounded-full bg-[#f6f1fb] ring-4 ${showPass ? "ring-emerald-500" : showFailMark ? "ring-rose-500" : "ring-[#765493]/30"}`}>
            {still ? <img src={still} alt="" className="h-full w-full object-cover" /> : showCamera ? (
              <video ref={videoRef} playsInline muted autoPlay className="h-full w-full -scale-x-100 object-cover" aria-label="Live front camera preview" data-testid="video-camera" />
            ) : (
              <div className="flex h-full w-full items-center justify-center"><ChosenPhoto reference={photoReference} name={name} /></div>
            )}
            {phase === "opening" || phase === "comparing" ? <div className="absolute inset-0 flex items-center justify-center bg-[#241433]/35 text-sm font-semibold text-white"><LoaderCircle className="mr-2 animate-spin" size={18} />{phase === "opening" ? "Opening camera" : "Comparing"}</div> : null}
          </div>
          {showPass ? <motion.div initial={{ scale: 0.4, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: "spring", stiffness: 420, damping: 22 }} className="absolute bottom-1 right-1 flex h-16 w-16 items-center justify-center rounded-full bg-emerald-500 text-white shadow-lg ring-4 ring-white" data-testid="mark-verified-pass" aria-label="Face matched"><Check size={34} strokeWidth={3} /></motion.div> : null}
          {showFailMark ? <motion.div initial={{ scale: 0.5, rotate: -12, opacity: 0 }} animate={{ scale: 1, rotate: 0, opacity: 1 }} transition={{ type: "spring", stiffness: 380, damping: 18 }} className="absolute bottom-1 right-1 flex h-16 w-16 items-center justify-center rounded-full bg-rose-500 text-white shadow-lg ring-4 ring-white" data-testid="mark-verified-fail" aria-label="Face did not match"><X size={34} strokeWidth={3} /></motion.div> : null}
        </div>

        {phase === "live" || phase === "comparing" ? <div className="mt-5" aria-live="polite">
          <motion.p key={live.prompt} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="text-center text-base font-bold" data-testid="text-verify-prompt">{live.prompt}</motion.p>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-[#f3eaf8]" aria-hidden="true">
            <motion.div className="h-full rounded-full bg-[#765493]" animate={{ width: `${Math.round(live.progress * 100)}%` }} transition={{ duration: 0.25 }} />
          </div>
          <ol className="mt-3 grid grid-cols-3 gap-2 text-center text-[11px] font-bold uppercase tracking-wide text-[#765493]">
            {STEPS.map((step) => {
              const done = stepReached(live.phase, step.id) || live.phase === step.id;
              return <li key={step.id} className={done ? "text-[#5c3b78]" : "text-[#b7a8c4]"}>{step.label}</li>;
            })}
          </ol>
        </div> : null}

        {showPass ? <div className="mt-5 text-center" data-testid="state-verified">
          <h2 className="text-2xl font-extrabold">You’re verified</h2>
          <p className="mt-2 text-sm leading-6 text-[#5c5360]">Your profile photo matched. The badge shows on your profile. This is not legal identity verification.</p>
          <Link href={backTo} replace data-testid="link-verify-done" className="mt-5 flex w-full items-center justify-center rounded-full bg-[#5c3b78] py-3.5 font-bold text-white">Done</Link>
        </div> : null}

        {phase === "locked" ? <div className="mt-5 text-center" data-testid="state-locked">
          {showFailMark ? <p role="alert" className="text-sm font-semibold leading-6 text-rose-600" data-testid="text-verify-mismatch">{FACE_MISMATCH_MESSAGE}</p> : null}
          <h2 className="mt-2 text-xl font-extrabold">Verification is locked</h2>
          <p className="mt-2 text-sm text-[#5c5360]">You can try again in</p>
          <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-[#5c3b78]" data-testid="text-verify-countdown">{formatLockoutCountdown(lockedRemaining)}</p>
        </div> : null}

        {!showPass && phase !== "locked" && phase !== "live" && phase !== "comparing" && phase !== "opening" ? <div className="mt-5 space-y-4">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[.16em] text-[#765493]">Profile photo</p>
            <p className="mt-1 text-sm leading-5 text-[#5c5360]">Your main profile photo is selected automatically. The live check compares face shape with that photo.</p>
            {photoReference ? <button type="button" onClick={() => setChoice({ reference: photoReference, source: "gallery" })} className="mt-2 text-xs font-semibold text-[#5c3b78]">Use this profile photo</button> : <p className="mt-2 text-sm font-semibold text-rose-600">Add a profile photo before verifying.</p>}
          </div>
          {outcome === "fail" && !issue ? <p role="alert" className="rounded-2xl bg-rose-50 px-4 py-3 text-sm font-semibold leading-6 text-rose-700" data-testid="text-verify-mismatch">{FACE_MISMATCH_MESSAGE}</p> : null}
          {issue ? <p role="alert" className="rounded-2xl bg-rose-50 px-4 py-3 text-sm leading-6 text-rose-700" data-testid={`error-verify-${issue.kind}`}>{issue.text}</p> : null}
          {attemptsLeft != null && status && status.attempts > 0 ? <p className="text-center text-xs font-semibold text-[#5c5360]" data-testid="text-verify-attempts">{status.attempts} of {status.maxAttempts} attempts used. {attemptsLeft} left before a 24-hour lock.</p> : null}
          <label className="flex gap-3 rounded-2xl bg-[#f7f2fb] p-3 text-[13px] leading-5 text-[#4d4456]">
            <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} data-testid="checkbox-consent" aria-label="I consent to face verification" className="mt-0.5 h-5 w-5 shrink-0 accent-[#5c3b78]" />
            <span>I agree to have my photo and live selfie checked to confirm this is me.</span>
          </label>
          <button
            type="button"
            onClick={() => void startVerification()}
            disabled={!consent || !photoReference || !status || status.verified}
            data-testid={issue || outcome === "fail" ? "button-retry-verification" : "button-verify-face"}
            className="flex w-full items-center justify-center rounded-full bg-[#5c3b78] py-3.5 font-bold text-white transition-transform active:scale-[.98] disabled:opacity-40"
          >{issue || outcome === "fail" ? "Retry" : "Verify"}</button>
          <p className="text-center text-[11px] leading-5 text-[#8a8094]">This check runs on your device. It measures face shape, not legal identity.</p>
        </div> : null}

        {statusError ? <div role="alert" className="mt-4 text-center">
          <p className="text-sm text-rose-700">Verification status couldn’t load.</p>
          <button type="button" onClick={() => setStatusToken((token) => token + 1)} data-testid="button-retry-status" className="mt-3 rounded-full bg-[#5c3b78] px-5 py-2.5 text-sm font-bold text-white">Retry</button>
        </div> : null}
        {!status && !statusError ? <p className="mt-4 text-center text-sm text-[#8a8094]" role="status">Loading verification</p> : null}
      </motion.article>
    </div>
  </div>;
}
