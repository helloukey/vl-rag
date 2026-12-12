"use client";

import { useCallback, useEffect, useState } from "react";
import type { DocumentSummary } from "@vl/shared";
import { api } from "./api";

const isBusy = (d: DocumentSummary) => d.status === "processing" || d.status === "ready_new_version_processing";

/** Document list, polled every 2 s while anything is processing. */
export function useDocuments() {
  const [documents, setDocuments] = useState<DocumentSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      const res = await api.get<{ documents: DocumentSummary[] }>("/documents");
      setDocuments(res.documents);
      setError(null);
    } catch {
      setError("Could not load your documents.");
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  const busy = documents?.some(isBusy) ?? false;
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void reload(), 2000);
    return () => clearInterval(t);
  }, [busy, reload]);
  return { documents, error, reload };
}
