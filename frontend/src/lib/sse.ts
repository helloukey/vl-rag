"use client";

import type { SseEvent } from "@vl/shared";
import { ApiError } from "./api";

/** Reads a Server-Sent Events stream from a POST response. */
export async function readSse(res: Response, onEvent: (e: SseEvent) => void): Promise<void> {
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    if (res.status === 401) window.location.href = "/login";
    throw new ApiError(res.status, body?.error?.code ?? "internal", body?.error?.message ?? "Something went wrong.");
  }
  if (!res.body) throw new ApiError(500, "internal", "No response stream.");
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let idx: number;
    while ((idx = buffer.indexOf("\n\n")) >= 0) {
      const chunk = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const event = /^event: (.+)$/m.exec(chunk)?.[1];
      const data = /^data: (.+)$/m.exec(chunk)?.[1];
      if (event && data) onEvent({ event, data: JSON.parse(data) } as SseEvent);
    }
  }
}
