/**
 * HTTP client for the capture API.
 *
 * Default (`VITE_API_BASE_URL` unset or empty): same-origin `/api/*`. nginx forwards it in production and the
 * Vite proxy forwards it to 127.0.0.1:8099 in development.
 * Only set `VITE_API_BASE_URL` when the API lives on another host (needs SameSite=none cookies and CORS).
 */

/** Backend origin with no trailing slash; empty means same-origin / Vite proxy. */
export const API_BASE = String(import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/$/, "");

/** Absolute or same-origin URL for an `/api/...` path. */
export function apiUrl(path: string): string {
  const p = path.startsWith("/") ? path : `/${path}`;
  return `${API_BASE}${p}`;
}

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export function errorMessage(status: number, body: unknown): string {
  const detail = (body as { detail?: unknown } | null)?.detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) return detail.map((d) => (typeof d?.msg === "string" ? d.msg : String(d))).join("; ");
  return `Request failed (${status})`;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
  // Cross-origin tunnel needs include; same-origin still sends cookies either way.
  const res = await fetch(apiUrl(`/api${path}`), { credentials: "include", ...init, headers });
  if (res.status === 204) return undefined as T;
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, errorMessage(res.status, body));
  return body as T;
}

export const json = (data: unknown): string => JSON.stringify(data);
