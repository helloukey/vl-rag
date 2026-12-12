import type { DocumentSummary, VersionWarnings } from "@vl/shared";

const ERROR_TEXT: Record<string, string> = {
  encrypted: "This PDF is password-protected. Remove the password and upload it again.",
  unreadable_file: "This file could not be read. It may be damaged.",
  no_text: "No readable text was found in this file.",
  internal: "Processing failed. Try uploading it again.",
};

export const errorText = (code: string | null | undefined) =>
  (code && ERROR_TEXT[code]) || "Processing failed. Try uploading it again.";

const ranges = (pages: number[]) => {
  const out: string[] = [];
  let start = pages[0]!;
  let prev = start;
  for (const p of [...pages.slice(1), Infinity]) {
    if (p === prev + 1) {
      prev = p;
      continue;
    }
    out.push(start === prev ? `${start}` : `${start}–${prev}`);
    start = prev = p;
  }
  return out.join(", ");
};

export function warningTexts(w: VersionWarnings | undefined): string[] {
  if (!w) return [];
  const out: string[] = [];
  if (w.unreadable_pages?.length) {
    out.push(
      `${w.unreadable_pages.length === 1 ? "Page" : "Pages"} ${ranges(w.unreadable_pages)} could not be read and ${
        w.unreadable_pages.length === 1 ? "is" : "are"
      } not searchable.`,
    );
  }
  if (w.vision_failed_pages?.length) {
    out.push(`Tables on page(s) ${ranges(w.vision_failed_pages)} were read as plain text.`);
  }
  if (w.vision_cap_reached) {
    out.push("This file has many tables or scanned pages; some were read as plain text, so table layout may be lost.");
  }
  return out;
}

export function StatusBadge({ doc }: { doc: DocumentSummary }) {
  const styles: Record<DocumentSummary["status"], [string, string]> = {
    processing: ["Processing…", "bg-amber-100 text-amber-800"],
    failed: ["Failed", "bg-red-100 text-red-800"],
    ready: ["Ready", "bg-emerald-100 text-emerald-800"],
    ready_new_version_processing: ["New version processing…", "bg-amber-100 text-amber-800"],
    ready_new_version_failed: ["New version failed", "bg-red-100 text-red-800"],
  };
  const [label, cls] = styles[doc.status];
  return <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${cls}`}>{label}</span>;
}

export function StatusDetails({ doc }: { doc: DocumentSummary }) {
  const failed = doc.pendingVersion?.status === "failed";
  const warnings = warningTexts(doc.currentVersion?.warnings);
  if (!failed && warnings.length === 0) return null;
  return (
    <div className="mt-1 space-y-0.5 text-xs">
      {failed && (
        <p className="text-red-700">
          {doc.currentVersion
            ? `Version ${doc.pendingVersion!.number} failed: ${errorText(doc.pendingVersion!.errorCode)} Answers still use version ${doc.currentVersion.number}.`
            : errorText(doc.pendingVersion!.errorCode)}
        </p>
      )}
      {warnings.map((w) => (
        <p key={w} className="text-amber-700">
          {w}
        </p>
      ))}
    </div>
  );
}
