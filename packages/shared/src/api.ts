import { z } from "zod";

/** Shared HTTP contract (see specs/001-chat-with-docs/contracts/api.md). */

export const ErrorBody = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});
export type ErrorBody = z.infer<typeof ErrorBody>;

// ---------- auth ----------

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

export const Credentials = z.object({
  email: z.string().trim().toLowerCase().max(254).email(),
  password: z.string().min(PASSWORD_MIN).max(PASSWORD_MAX),
});
export type Credentials = z.infer<typeof Credentials>;

export const DeleteAccountBody = z.object({ password: z.string().min(1).max(PASSWORD_MAX) });

export const User = z.object({ id: z.string().uuid(), email: z.string() });
export type User = z.infer<typeof User>;

// ---------- documents ----------

export const DOCUMENT_STATUSES = [
  "processing",
  "failed",
  "ready",
  "ready_new_version_processing",
  "ready_new_version_failed",
] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const VERSION_STATUSES = ["queued", "processing", "ready", "failed"] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];

/** Errors stored on a version when background processing fails. */
export const PROCESSING_ERROR_CODES = ["encrypted", "unreadable_file", "no_text", "internal"] as const;
export type ProcessingErrorCode = (typeof PROCESSING_ERROR_CODES)[number];

/** Errors returned at upload time (never stored). */
export const UPLOAD_ERROR_CODES = [
  "unsupported_type",
  "too_large",
  "too_many_pages",
  "empty_file",
  "name_exists",
  "version_pending",
] as const;

export interface VersionWarnings {
  unreadable_pages?: number[];
  vision_cap_reached?: boolean;
  vision_failed_pages?: number[];
}

export interface DocumentSummary {
  id: string;
  name: string;
  status: DocumentStatus;
  currentVersion: {
    number: number;
    pageCount: number | null;
    processedAt: string | null;
    warnings: VersionWarnings;
  } | null;
  pendingVersion: {
    number: number;
    status: VersionStatus;
    errorCode: string | null;
  } | null;
  updatedAt: string;
}

export interface DocumentOverview {
  summary: string;
  topics: string[];
  suggestedQuestions: string[];
}

export interface DocumentDetail {
  document: DocumentSummary;
  overview: DocumentOverview | null;
  versions: { number: number; status: VersionStatus; errorCode: string | null; createdAt: string }[];
}

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const MAX_PDF_PAGES = 500;
export const ACCEPTED_EXTENSIONS = [".pdf", ".docx", ".txt", ".md", ".markdown"] as const;

// ---------- passages ----------

export interface Passage {
  id: string;
  documentId: string;
  documentName: string;
  versionNumber: number;
  pageStart: number | null;
  pageEnd: number | null;
  sectionPath: string;
  kind: "text" | "table";
  source: "text_layer" | "vision" | "docx" | "plain";
  content: string;
}

// ---------- conversations ----------

export const NewConversationBody = z.object({
  documentScope: z.array(z.string().uuid()).max(100).optional(),
});

export const QUESTION_MAX = 2000;
export const AskBody = z.object({ question: z.string().trim().min(1).max(QUESTION_MAX) });

export interface Conversation {
  id: string;
  title: string;
  documentScope: string[] | null;
  createdAt: string;
  updatedAt: string;
}

export type CitationState = "live" | "superseded" | "deleted";

export interface Citation {
  ordinal: number;
  answerStart: number;
  answerEnd: number;
  state: CitationState;
  passageId: string | null;
  documentId: string | null;
  documentName: string | null;
  versionNumber: number | null;
  pageStart: number | null;
  pageEnd: number | null;
  sectionPath: string | null;
  quoteStart: number | null;
  quoteEnd: number | null;
}

export type MessageStatus = "complete" | "not_found" | "error" | "redacted";

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: MessageStatus | null;
  createdAt: string;
  citations: Citation[];
}

// ---------- answer stream (SSE) ----------

export interface SseMeta {
  userMessageId: string;
  assistantMessageId: string;
  searchedDocuments: number;
  notReady: { id: string; name: string }[];
}
export interface SseDelta {
  text: string;
}
export interface SseDone {
  message: Message;
}
export interface SseError {
  code: string;
  message: string;
}

export type SseEvent =
  | { event: "meta"; data: SseMeta }
  | { event: "delta"; data: SseDelta }
  | { event: "done"; data: SseDone }
  | { event: "error"; data: SseError };

export const NOT_FOUND_TEXT =
  "I couldn't find an answer to this in your documents. Try rephrasing, or check that the right documents are uploaded and ready.";
export const REDACTED_TEXT = "This answer was removed because a document it was based on was deleted.";
