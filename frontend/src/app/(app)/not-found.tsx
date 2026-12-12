import Link from "next/link";

/** Same view for documents that don't exist and documents that belong to someone else. */
export default function NotFound() {
  return (
    <main className="mx-auto max-w-md px-4 py-24 text-center">
      <h1 className="mb-2 text-xl font-semibold">Not found</h1>
      <p className="mb-6 text-sm text-stone-600">This page doesn&apos;t exist or isn&apos;t available to you.</p>
      <Link href="/documents" className="rounded-md bg-stone-900 px-3 py-2 text-sm font-medium text-white">
        Back to your documents
      </Link>
    </main>
  );
}
