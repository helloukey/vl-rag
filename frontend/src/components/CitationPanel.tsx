"use client";

import { useEffect, useState } from "react";
import type { Citation, Passage } from "@vl/shared";
import { ApiError, api } from "@/lib/api";
import { SafeMarkdown } from "./SafeMarkdown";

export function locationLabel(c: { pageStart: number | null; pageEnd: number | null; sectionPath?: string | null }) {
  if (c.pageStart !== null) return c.pageEnd !== null && c.pageEnd !== c.pageStart ? `pp. ${c.pageStart}–${c.pageEnd}` : `p. ${c.pageStart}`;
  return c.sectionPath ? `§ ${c.sectionPath}` : "";
}

/** Shows the exact cited passage with the quoted span highlighted (Principle I). */
export function CitationPanel({ citation, onClose }: { citation: Citation; onClose: () => void }) {
  const [passage, setPassage] = useState<Passage | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setPassage(null);
    setError(null);
    if (!citation.passageId) return;
    api
      .get<{ passage: Passage }>(`/passages/${citation.passageId}`)
      .then((r) => !cancelled && setPassage(r.passage))
      .catch((e) =>
        !cancelled &&
        setError(e instanceof ApiError && e.status === 404 ? "This source is no longer available." : "Could not load the source."),
      );
    return () => {
      cancelled = true;
    };
  }, [citation.passageId]);

  const quote =
    passage && citation.quoteStart !== null && citation.quoteEnd !== null
      ? passage.content.slice(citation.quoteStart, citation.quoteEnd)
      : null;

  return (
    <aside className="flex h-full flex-col border-l border-stone-200 bg-white">
      <div className="flex items-start justify-between gap-2 border-b border-stone-200 px-4 py-3">
        <div className="min-w-0">
          <p className="text-xs uppercase tracking-wide text-stone-500">Source [{citation.ordinal + 1}]</p>
          <p className="truncate font-medium">{passage?.documentName ?? citation.documentName ?? "Source"}</p>
          {passage && (
            <p className="text-xs text-stone-500">
              Version {passage.versionNumber}
              {locationLabel(passage) && ` · ${locationLabel(passage)}`}
              {passage.sectionPath && passage.pageStart !== null && ` · ${passage.sectionPath}`}
              {passage.source === "vision" && " · transcribed from the page image"}
            </p>
          )}
        </div>
        <button onClick={onClose} aria-label="Close source" className="rounded-md px-2 py-1 text-stone-500 hover:bg-stone-100">
          ✕
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-3 text-sm">
        {error && <p className="text-stone-600">{error}</p>}
        {!passage && !error && <p className="text-stone-500">Loading…</p>}
        {passage && (
          <>
            {quote && (
              <figure className="mb-4 rounded-md border-l-4 border-amber-400 bg-amber-50 px-3 py-2">
                <figcaption className="mb-1 text-xs font-medium text-amber-800">Quoted in the answer</figcaption>
                <p className="whitespace-pre-wrap">{quote}</p>
              </figure>
            )}
            <p className="mb-1 text-xs font-medium uppercase tracking-wide text-stone-500">Full passage</p>
            <SafeMarkdown text={passage.content} />
          </>
        )}
      </div>
    </aside>
  );
}
