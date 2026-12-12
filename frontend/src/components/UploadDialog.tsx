"use client";

import { useState } from "react";
import { ACCEPTED_EXTENSIONS, MAX_UPLOAD_BYTES } from "@vl/shared";
import { ApiError, api } from "@/lib/api";
import { Modal } from "./ConfirmDialog";

type Target = { kind: "new" } | { kind: "version"; documentId: string; name: string };

export function UploadDialog({
  open,
  target,
  onClose,
  onUploaded,
}: {
  open: boolean;
  target: Target;
  onClose: () => void;
  onUploaded: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<{ documentId: string; message: string } | null>(null);

  const reset = () => {
    setFile(null);
    setError(null);
    setConflict(null);
    setBusy(false);
  };
  const close = () => {
    reset();
    onClose();
  };

  function pick(f: File | null) {
    setError(null);
    setConflict(null);
    if (!f) return setFile(null);
    const ext = f.name.slice(f.name.lastIndexOf(".")).toLowerCase();
    if (!(ACCEPTED_EXTENSIONS as readonly string[]).includes(ext)) {
      setFile(null);
      return setError("Supported files are PDF, Word (.docx), plain text (.txt) and Markdown (.md).");
    }
    if (f.size > MAX_UPLOAD_BYTES) {
      setFile(null);
      return setError("Files must be 25 MB or smaller.");
    }
    if (f.size === 0) {
      setFile(null);
      return setError("This file is empty.");
    }
    setFile(f);
  }

  async function send(how: "default" | "asNew" | { versionOf: string }) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      if (target.kind === "version") {
        await api.upload(`/documents/${target.documentId}/versions`, file);
      } else if (typeof how === "object") {
        await api.upload(`/documents/${how.versionOf}/versions`, file);
      } else {
        await api.upload("/documents", file, how === "asNew" ? { asNewDocument: "true" } : {});
      }
      reset();
      onUploaded();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === "name_exists") {
        setConflict({ documentId: String(err.body?.documentId), message: err.message });
      } else {
        setError(err instanceof ApiError ? err.message : "Upload failed.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={close}>
      <h2 className="mb-1 text-lg font-semibold">
        {target.kind === "version" ? `Upload a new version of “${target.name}”` : "Upload a document"}
      </h2>
      <p className="mb-4 text-sm text-stone-600">
        {target.kind === "version"
          ? "The current version keeps answering until the new one is ready. Then the old version is removed."
          : "PDF, Word (.docx), plain text or Markdown, up to 25 MB (PDFs up to 500 pages)."}
      </p>
      <label
        className="flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-stone-300 px-4 py-8 text-center text-sm hover:border-stone-400"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          pick(e.dataTransfer.files[0] ?? null);
        }}
      >
        <input
          type="file"
          className="sr-only"
          accept={ACCEPTED_EXTENSIONS.join(",")}
          onChange={(e) => pick(e.target.files?.[0] ?? null)}
        />
        {file ? (
          <span className="font-medium">{file.name}</span>
        ) : (
          <span className="text-stone-500">Drop a file here or click to choose</span>
        )}
      </label>
      {error && (
        <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}
      {conflict ? (
        <div className="mt-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm">
          <p className="mb-3">{conflict.message} Is this a new version of it, or a separate document?</p>
          <div className="flex flex-wrap gap-2">
            <button
              disabled={busy}
              onClick={() => send({ versionOf: conflict.documentId })}
              className="rounded-md bg-stone-900 px-3 py-1.5 font-medium text-white disabled:opacity-60"
            >
              New version (replace old answers)
            </button>
            <button
              disabled={busy}
              onClick={() => send("asNew")}
              className="rounded-md border border-stone-300 bg-white px-3 py-1.5 disabled:opacity-60"
            >
              Separate document
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-5 flex justify-end gap-2">
          <button onClick={close} className="rounded-md px-3 py-2 text-sm hover:bg-stone-100">
            Cancel
          </button>
          <button
            disabled={!file || busy}
            onClick={() => send("default")}
            className="rounded-md bg-stone-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {busy ? "Uploading…" : "Upload"}
          </button>
        </div>
      )}
    </Modal>
  );
}
