export type FaceMeshVerificationStatus = {
  verified: boolean;
  attempts: number;
  maxAttempts: number;
  locked: boolean;
  lockedUntil: string | null;
  hasProfilePhoto: boolean;
  error?: string;
};

function asStatus(data: unknown): FaceMeshVerificationStatus {
  if (!data || typeof data !== "object") throw new Error("status");
  const row = data as Record<string, unknown>;
  if (typeof row.verified !== "boolean" || typeof row.attempts !== "number") throw new Error("status");
  return {
    verified: row.verified,
    attempts: row.attempts,
    maxAttempts: typeof row.maxAttempts === "number" ? row.maxAttempts : 3,
    locked: row.locked === true,
    lockedUntil: typeof row.lockedUntil === "string" ? row.lockedUntil : null,
    hasProfilePhoto: row.hasProfilePhoto !== false,
    error: typeof row.error === "string" ? row.error : undefined,
  };
}

async function readStatus(response: Response, allowLocked: boolean): Promise<FaceMeshVerificationStatus> {
  const data: unknown = await response.json().catch(() => null);
  if (response.ok || (allowLocked && response.status === 423)) return asStatus(data);
  const error = new Error("verification") as Error & { status?: number; data?: unknown };
  error.status = response.status;
  error.data = data;
  throw error;
}

export function fetchFaceMeshStatus(): Promise<FaceMeshVerificationStatus> {
  return fetch("/api/vibeswipe/face-mesh-verification", {
    headers: { accept: "application/json" },
    cache: "no-store",
  }).then((response) => readStatus(response, false));
}

export function submitFaceMeshOutcome(outcome: "pass" | "fail"): Promise<FaceMeshVerificationStatus> {
  return fetch("/api/vibeswipe/face-mesh-verification", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ outcome }),
  }).then((response) => readStatus(response, true));
}
