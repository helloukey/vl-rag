"use client";

import Link from "next/link";
import { notFound, useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import type { DocumentDetail } from "@vl/shared";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { StatusBadge, StatusDetails, errorText } from "@/components/DocumentStatus";
import { UploadDialog } from "@/components/UploadDialog";
import { ApiError, api } from "@/lib/api";

export default function DocumentDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [detail, setDetail] = useState<DocumentDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    try {
      setDetail(await api.get<DocumentDetail>(`/documents/${id}`));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setMissing(true);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const busy =
    detail?.document.status === "processing" ||
    detail?.document.status === "ready_new_version_processing" ||
    (detail?.document.currentVersion !== null && detail?.overview === null && detail?.document.status === "ready");
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void load(), 2500);
    const stop = setTimeout(() => clearInterval(t), 120_000);
    return () => {
      clearInterval(t);
      clearTimeout(stop);
    };
  }, [busy, load]);

  if (missing) notFound();
  if (!detail) return <main className="mx-auto max-w-4xl px-4 py-8 text-sm text-stone-500">Loading…</main>;
  const { document: doc, overview, versions } = detail;
  const canUploadVersion = doc.status !== "processing" && doc.status !== "ready_new_version_processing";

  async function ask(question?: string) {
    const r = await api.post<{ conversation: { id: string } }>("/conversations", { documentScope: [doc.id] });
    router.push(`/chat/${r.conversation.id}${question ? `?q=${encodeURIComponent(question)}` : ""}`);
  }

  async function remove() {
    setDeleting(true);
    try {
      await api.del(`/documents/${doc.id}`);
      router.replace("/documents");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-8">
      <Link href="/documents" className="text-sm text-stone-500 hover:underline">
        ← All documents
      </Link>
      <div className="mt-2 mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold">
            <span className="truncate">{doc.name}</span> <StatusBadge doc={doc} />
          </h1>
          <p className="text-sm text-stone-600">
            {doc.currentVersion
              ? `Answers use version ${doc.currentVersion.number}${doc.currentVersion.pageCount ? ` · ${doc.currentVersion.pageCount} pages` : ""}`
              : "Not searchable yet"}
          </p>
          <StatusDetails doc={doc} />
        </div>
        <div className="flex flex-wrap gap-2">
          {doc.currentVersion && (
            <button onClick={() => ask()} className="rounded-md bg-stone-900 px-3 py-2 text-sm font-medium text-white">
              Ask about this document
            </button>
          )}
          <button
            onClick={() => setUploadOpen(true)}
            disabled={!canUploadVersion}
            title={canUploadVersion ? undefined : "Wait until the current upload finishes"}
            className="rounded-md border border-stone-300 bg-white px-3 py-2 text-sm font-medium disabled:opacity-50"
          >
            Upload new version
          </button>
          <button onClick={() => setDeleteOpen(true)} className="rounded-md px-3 py-2 text-sm text-red-700 hover:bg-red-50">
            Delete
          </button>
        </div>
      </div>

      <section className="mb-8 rounded-xl border border-stone-200 bg-white p-5">
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-stone-500">What&apos;s in this document</h2>
        {overview ? (
          <>
            <p className="mb-3 text-[15px] leading-relaxed">{overview.summary}</p>
            {overview.topics.length > 0 && (
              <div className="mb-4 flex flex-wrap gap-1.5">
                {overview.topics.map((t) => (
                  <span key={t} className="rounded-full bg-stone-100 px-2 py-0.5 text-xs text-stone-700">
                    {t}
                  </span>
                ))}
              </div>
            )}
            {overview.suggestedQuestions.length > 0 && (
              <>
                <p className="mb-2 text-sm font-medium">Questions you could ask</p>
                <ul className="space-y-1.5">
                  {overview.suggestedQuestions.map((q) => (
                    <li key={q}>
                      <button
                        onClick={() => ask(q)}
                        className="w-full rounded-md border border-stone-200 px-3 py-2 text-left text-sm hover:border-stone-400 hover:bg-stone-50"
                      >
                        {q}
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p className="mt-3 text-xs text-stone-400">
              Overview generated automatically from the document. Answers in chat are cited; this summary is not.
            </p>
          </>
        ) : doc.currentVersion ? (
          <p className="text-sm text-stone-500">Preparing an overview…</p>
        ) : (
          <p className="text-sm text-stone-500">Available once the document is ready.</p>
        )}
      </section>

      <section className="rounded-xl border border-stone-200 bg-white p-5">
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-stone-500">Versions</h2>
        <ul className="divide-y divide-stone-100 text-sm">
          {versions.map((v) => (
            <li key={v.number} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                Version {v.number}
                {doc.currentVersion?.number === v.number && (
                  <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800">current</span>
                )}
              </span>
              <span className="text-xs text-stone-500">
                {v.status === "failed"
                  ? errorText(v.errorCode)
                  : v.status === "ready"
                    ? `Processed`
                    : "Processing…"}{" "}
                · uploaded {new Date(v.createdAt).toLocaleString()}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-stone-500">
          When a new version is ready, the previous version and everything extracted from it are deleted, so answers
          can only come from the latest version.
        </p>
      </section>

      <UploadDialog
        open={uploadOpen}
        target={{ kind: "version", documentId: doc.id, name: doc.name }}
        onClose={() => setUploadOpen(false)}
        onUploaded={load}
      />
      <ConfirmDialog
        open={deleteOpen}
        title={`Delete “${doc.name}”?`}
        body="The document, all its versions and everything extracted from it are permanently deleted. Past answers that used it will be removed."
        confirmLabel="Delete permanently"
        danger
        busy={deleting}
        onConfirm={remove}
        onClose={() => setDeleteOpen(false)}
      />
    </main>
  );
}
