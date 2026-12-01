import { BASE_PATH } from "./format";

/**
 * The upload API (server/app.py) normally sits on the same origin under /api.
 * NEXT_PUBLIC_API_URL points elsewhere, e.g. http://localhost:8100 during local development.
 */
const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? BASE_PATH;

export interface BuildResult {
  ok: boolean;
  startedAt?: string;
  finishedAt: string;
  seconds?: number;
  error?: string;
  stats?: Record<string, unknown>;
}

export interface ServerStatus {
  uploadsEnabled: boolean;
  year: number;
  building: boolean;
  queued: boolean;
  /** Files were stored but no rebuild has been asked for yet. */
  pending: boolean;
  lastBuild: BuildResult | null;
  current: {
    generatedAt: string;
    days: string[];
    stats: Record<string, unknown>;
    /** Matches in the live data per ISO day. */
    matchesPerDay: Record<string, number>;
  } | null;
  /** Stored .nakama-0 files per ISO day. */
  storedFiles: Record<string, number>;
}

export interface UploadResult {
  name: string;
  day: string | null;
  status: "added" | "replaced" | "skipped";
  reason: string | null;
}

export interface UploadResponse extends ServerStatus {
  results: UploadResult[];
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function url(path: string): string {
  return `${API_BASE}${path}`;
}

async function errorFrom(res: Response): Promise<ApiError> {
  let message = `HTTP ${res.status}`;
  try {
    const body = await res.json();
    if (typeof body?.detail === "string") message = body.detail;
  } catch {
    // not JSON: keep the status text
  }
  return new ApiError(message, res.status);
}

export async function getStatus(): Promise<ServerStatus> {
  const res = await fetch(url("/api/status"), { cache: "no-store" });
  if (!res.ok) throw await errorFrom(res);
  const body = await res.json();
  // A static host answers /api/status with the site's HTML or a 404; only trust real API JSON.
  if (typeof body?.uploadsEnabled !== "boolean") throw new ApiError("No upload server here", res.status);
  return body as ServerStatus;
}

export interface RemoveResponse extends ServerStatus {
  removedFiles: number;
  remainingFiles: number;
}

/** Delete every stored file of one day; the server rebuilds without it (or goes empty if it was the last day). */
export async function deleteDay(day: string): Promise<RemoveResponse> {
  const res = await fetch(url(`/api/days/${encodeURIComponent(day)}`), { method: "DELETE" });
  if (!res.ok) throw await errorFrom(res);
  return res.json();
}

/** Delete all stored match files and the built data. */
export async function clearAll(): Promise<RemoveResponse> {
  const res = await fetch(url("/api/clear"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirm: "DELETE" }),
  });
  if (!res.ok) throw await errorFrom(res);
  return res.json();
}

/** Poll until no build is running or queued; returns the final status. */
export async function waitForBuild(intervalMs = 1500): Promise<ServerStatus> {
  for (;;) {
    await new Promise((r) => setTimeout(r, intervalMs));
    const s = await getStatus();
    if (!s.building && !s.queued) return s;
  }
}

export interface UploadItem {
  file: File;
  /** Relative path as picked, e.g. "player_data/February_10/x.nakama-0"; the server reads the day folder from it. */
  path: string;
}

/** One multipart request. XHR rather than fetch so upload progress can be reported. */
export function uploadBatch(
  items: UploadItem[],
  opts: { day: string | null; build: boolean; onProgress: (loaded: number, total: number) => void },
): Promise<UploadResponse> {
  const form = new FormData();
  for (const it of items) {
    form.append("files", it.file);
    form.append("paths", it.path);
  }
  if (opts.day) form.append("day", opts.day);
  form.append("build", opts.build ? "1" : "0");

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url("/api/upload"));
    xhr.upload.onprogress = (e) => e.lengthComputable && opts.onProgress(e.loaded, e.total);
    xhr.onerror = () => reject(new ApiError("Network error while uploading", 0));
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // handled below
      }
      if (xhr.status >= 200 && xhr.status < 300 && body) resolve(body as UploadResponse);
      else {
        const detail = (body as { detail?: unknown } | null)?.detail;
        const tooLarge = xhr.status === 413 ? "Upload too large for the server (raise client_max_body_size in nginx)" : null;
        reject(new ApiError(typeof detail === "string" ? detail : (tooLarge ?? `HTTP ${xhr.status}`), xhr.status));
      }
    };
    xhr.send(form);
  });
}
