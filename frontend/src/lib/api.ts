"use client";

import type { ErrorBody } from "@vl/shared";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public body?: Record<string, unknown>,
  ) {
    super(message);
  }
}

const FETCH_HEADER = { "X-Requested-With": "fetch" };

async function handle<T>(res: Response): Promise<T> {
  if (res.status === 401 && typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
    window.location.href = "/login";
  }
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (body as ErrorBody | null)?.error;
    throw new ApiError(
      res.status,
      err?.code ?? "internal",
      err?.message ?? "Something went wrong.",
      err as Record<string, unknown> | undefined,
    );
  }
  return body as T;
}

export const api = {
  get: <T>(path: string) => fetch(`/api${path}`, { credentials: "same-origin" }).then((r) => handle<T>(r)),
  post: <T>(path: string, body?: unknown) =>
    fetch(`/api${path}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { ...FETCH_HEADER, "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    }).then((r) => handle<T>(r)),
  del: <T>(path: string, body?: unknown) =>
    fetch(`/api${path}`, {
      method: "DELETE",
      credentials: "same-origin",
      headers: { ...FETCH_HEADER, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    }).then((r) => handle<T>(r)),
  upload: <T>(path: string, file: File, fields: Record<string, string> = {}) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    form.append("file", file);
    return fetch(`/api${path}`, { method: "POST", credentials: "same-origin", headers: FETCH_HEADER, body: form }).then(
      (r) => handle<T>(r),
    );
  },
  /** Raw POST for streaming responses. */
  stream: (path: string, body: unknown, signal?: AbortSignal) =>
    fetch(`/api${path}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { ...FETCH_HEADER, "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(body),
      signal,
    }),
};
