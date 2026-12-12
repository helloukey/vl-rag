"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { DocumentSummary } from "@vl/shared";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { StatusBadge, StatusDetails } from "@/components/DocumentStatus";
import { UploadDialog } from "@/components/UploadDialog";
import { api } from "@/lib/api";
import { useDocuments } from "@/lib/hooks";

export default function DocumentsPage() {
  const router = useRouter();
  const { documents, error, reload } = useDocuments();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [toDelete, setToDelete] = useState<DocumentSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  async function confirmDelete() {
    if (!toDelete) return;
    setDeleting(true);
    try {
      await api.del(`/documents/${toDelete.id}`);
      setToDelete(null);
      await reload();
    } finally {
      setDeleting(false);
    }
  }

  async function askAbout(doc: DocumentSummary) {
    const res = await api.post<{ conversation: { id: string } }>("/conversations", { documentScope: [doc.id] });
    router.push(`/chat/${res.conversation.id}`);
  }

  const readyCount = documents?.filter((d) => d.currentVersion).length ?? 0;

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-8">
      <div className="mb-6 flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Your documents</h1>
          <p className="text-sm text-stone-600">Only you can see these. Answers come only from documents marked Ready.</p>
        </div>
        <div className="flex gap-2">
          {readyCount > 0 && (
            <Link href="/chat" className="rounded-md border border-stone-300 bg-white px-3 py-2 text-sm font-medium hover:bg-stone-50">
              Ask questions
            </Link>
          )}
          <button
            onClick={() => setUploadOpen(true)}
            className="rounded-md bg-stone-900 px-3 py-2 text-sm font-medium text-white hover:bg-stone-800"
          >
            Upload
          </button>
        </div>
      </div>

      {error && <p className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {documents === null ? (
        <p className="text-sm text-stone-500">Loading…</p>
      ) : documents.length === 0 ? (
        <div className="rounded-xl border border-dashed border-stone-300 bg-white px-6 py-16 text-center">
          <p className="mb-1 font-medium">No documents yet</p>
          <p className="mb-4 text-sm text-stone-600">Upload contracts, policies, manuals or reports, then ask questions about them.</p>
          <button onClick={() => setUploadOpen(true)} className="rounded-md bg-stone-900 px-3 py-2 text-sm font-medium text-white">
            Upload your first document
          </button>
        </div>
      ) : (
        <ul className="divide-y divide-stone-200 overflow-hidden rounded-xl border border-stone-200 bg-white">
          {documents.map((d) => (
            <li key={d.id} className="flex items-start gap-4 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`/documents/${d.id}`} className="truncate font-medium hover:underline">
                    {d.name}
                  </Link>
                  <StatusBadge doc={d} />
                </div>
                <p className="text-xs text-stone-500">
                  {d.currentVersion
                    ? `Version ${d.currentVersion.number}${
                        d.currentVersion.pageCount ? ` · ${d.currentVersion.pageCount} pages` : ""
                      }`
                    : "Not searchable yet"}
                </p>
                <StatusDetails doc={d} />
              </div>
              <div className="flex shrink-0 gap-1 text-sm">
                {d.currentVersion && (
                  <button onClick={() => askAbout(d)} className="rounded-md px-2 py-1 hover:bg-stone-100">
                    Ask
                  </button>
                )}
                <Link href={`/documents/${d.id}`} className="rounded-md px-2 py-1 hover:bg-stone-100">
                  Details
                </Link>
                <button onClick={() => setToDelete(d)} className="rounded-md px-2 py-1 text-red-700 hover:bg-red-50">
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <UploadDialog open={uploadOpen} target={{ kind: "new" }} onClose={() => setUploadOpen(false)} onUploaded={reload} />
      <ConfirmDialog
        open={toDelete !== null}
        title={`Delete “${toDelete?.name ?? ""}”?`}
        body={
          <>
            The document, all its versions and everything extracted from it are permanently deleted. Past answers that
            used it will be removed. This cannot be undone.
          </>
        }
        confirmLabel="Delete permanently"
        danger
        busy={deleting}
        onConfirm={confirmDelete}
        onClose={() => setToDelete(null)}
      />
    </main>
  );
}
