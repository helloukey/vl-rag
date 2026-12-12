"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiError, api } from "@/lib/api";

export default function SettingsPage() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function deleteAccount(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.del("/account", { password });
      router.replace("/signup");
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not delete the account.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-8">
      <h1 className="mb-6 text-2xl font-semibold">Settings</h1>

      <section className="mb-6 rounded-xl border border-stone-200 bg-white p-5 text-sm text-stone-700">
        <h2 className="mb-2 font-semibold text-stone-900">Your data</h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>Your documents, the text extracted from them and your conversations are visible only to you.</li>
          <li>Original files are deleted as soon as they have been processed; only the extracted text is kept.</li>
          <li>Deleting a document removes it and everything taken from it, and removes answers that used it.</li>
          <li>
            Document excerpts are sent to Anthropic&apos;s API to write answers and overviews, and to read tables and
            scanned pages. Anthropic&apos;s own data retention applies to those requests (see the README).
          </li>
        </ul>
      </section>

      <section className="rounded-xl border border-red-200 bg-white p-5">
        <h2 className="mb-1 font-semibold text-red-800">Delete account</h2>
        <p className="mb-4 text-sm text-stone-600">
          Permanently deletes your account, all documents, everything extracted from them and all conversations.
        </p>
        <form onSubmit={deleteAccount} className="space-y-3">
          <label className="block text-sm">
            <span className="mb-1 block text-stone-700">Confirm with your password</span>
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full max-w-sm rounded-md border border-stone-300 px-3 py-2 outline-none focus:border-stone-500"
            />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />I understand this
            cannot be undone.
          </label>
          {error && <p className="text-sm text-red-700">{error}</p>}
          <button
            type="submit"
            disabled={!confirm || !password || busy}
            className="rounded-md bg-red-600 px-3 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
          >
            {busy ? "Deleting…" : "Delete my account"}
          </button>
        </form>
      </section>
    </main>
  );
}
