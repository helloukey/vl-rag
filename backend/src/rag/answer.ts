import { randomUUID } from "node:crypto";
import { NOT_FOUND_TEXT, type Message, type SseMeta } from "@vl/shared";
import { HttpError, NotFoundError } from "../api/errors.js";
import { withUser } from "../db/index.js";
import { logger } from "../logger.js";
import { ModelUnavailableError, type HistoryTurn, type RawCitation } from "../llm/types.js";
import type { Services } from "../services.js";
import { loadMessages } from "./citations.js";
import { NOT_FOUND_SENTINEL } from "./prompt.js";
import { passageTitle, retrievalQuery, retrieve, type RetrievedPassage } from "./retrieve.js";

export interface PreparedQuestion {
  userId: string;
  conversationId: string;
  question: string;
  userMessageId: string;
  assistantMessageId: string;
  scope: string[] | null;
  previousQuestion: string | null;
  history: HistoryTurn[];
  meta: SseMeta;
}

const HISTORY_PAIRS = 3;

/**
 * Validates the conversation and stores the user's question. Throws HttpError before any
 * streaming starts (404 for foreign/missing conversations, 409 when nothing is ready).
 */
export async function prepareQuestion(userId: string, conversationId: string, question: string): Promise<PreparedQuestion> {
  return withUser(userId, async (tx) => {
    const conv = await tx.query<{ document_scope: string[] | null }>(
      "SELECT document_scope FROM conversations WHERE id = $1 AND owner_id = $2 FOR UPDATE",
      [conversationId, userId],
    );
    if (conv.rowCount === 0) throw new NotFoundError("Conversation not found");
    const scope = conv.rows[0]!.document_scope;

    const docs = await tx.query<{ id: string; name: string; ready: boolean; pending: boolean }>(
      `SELECT d.id, d.name, d.current_version_id IS NOT NULL AS ready,
              EXISTS (SELECT 1 FROM document_versions v
                       WHERE v.document_id = d.id AND v.status IN ('queued','processing')) AS pending
         FROM documents d
        WHERE d.owner_id = $1 AND ($2::uuid[] IS NULL OR d.id = ANY($2::uuid[]))`,
      [userId, scope],
    );
    const ready = docs.rows.filter((d) => d.ready);
    if (ready.length === 0) {
      throw new HttpError(
        409,
        "no_ready_documents",
        docs.rows.length
          ? "Your documents are still being processed. Try again when they show as ready."
          : "Upload a document first, then ask questions about it.",
      );
    }
    const notReady = docs.rows.filter((d) => !d.ready || d.pending).map((d) => ({ id: d.id, name: d.name }));

    const past = await tx.query<{ role: "user" | "assistant"; content: string; status: string | null }>(
      `SELECT role, content, status FROM messages WHERE conversation_id = $1
        ORDER BY created_at DESC, role DESC LIMIT ${HISTORY_PAIRS * 2}`,
      [conversationId],
    );
    const chronological = past.rows.reverse();
    const previousQuestion = [...chronological].reverse().find((m) => m.role === "user")?.content ?? null;
    // Only completed Q/A pairs go into history; not-found, error and redacted turns are dropped.
    const history: HistoryTurn[] = [];
    for (let i = 0; i + 1 < chronological.length; i++) {
      const q = chronological[i]!;
      const a = chronological[i + 1]!;
      if (q.role === "user" && a.role === "assistant" && a.status === "complete") {
        history.push({ role: "user", content: q.content }, { role: "assistant", content: a.content });
        i++;
      }
    }

    const userMessageId = randomUUID();
    await tx.query(
      "INSERT INTO messages (id, owner_id, conversation_id, role, content) VALUES ($1, $2, $3, 'user', $4)",
      [userMessageId, userId, conversationId, question],
    );
    await tx.query(
      `UPDATE conversations SET updated_at = now(),
              title = CASE WHEN title = 'New conversation' THEN left($2, 80) ELSE title END
        WHERE id = $1`,
      [conversationId, question],
    );
    const assistantMessageId = randomUUID();
    return {
      userId,
      conversationId,
      question,
      userMessageId,
      assistantMessageId,
      scope,
      previousQuestion,
      history,
      meta: { userMessageId, assistantMessageId, searchedDocuments: ready.length, notReady },
    };
  });
}

interface StoredCitation {
  passage: RetrievedPassage;
  raw: RawCitation;
}

async function saveAnswer(
  p: PreparedQuestion,
  content: string,
  status: "complete" | "not_found" | "error",
  cites: StoredCitation[],
): Promise<Message> {
  const insert = async (redact: boolean) =>
    withUser(p.userId, async (tx) => {
      await tx.query(
        `INSERT INTO messages (id, owner_id, conversation_id, role, content, status)
         VALUES ($1, $2, $3, 'assistant', $4, $5)`,
        [p.assistantMessageId, p.userId, p.conversationId, redact ? "" : content, redact ? "redacted" : status],
      );
      if (!redact) {
        let ordinal = 0;
        for (const c of cites) {
          const idx = c.passage.content.indexOf(c.raw.citedText);
          await tx.query(
            `INSERT INTO citations (owner_id, message_id, ordinal, answer_start, answer_end, passage_id, document_id,
                                    version_number, page_start, page_end, quote_start, quote_end)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
            [
              p.userId,
              p.assistantMessageId,
              ordinal++,
              c.raw.answerStart,
              c.raw.answerEnd,
              c.passage.id,
              c.passage.documentId,
              c.passage.versionNumber,
              c.passage.pageStart,
              c.passage.pageEnd,
              idx >= 0 ? idx : null,
              idx >= 0 ? idx + c.raw.citedText.length : null,
            ],
          );
        }
      }
      return (await loadMessages(tx, p.conversationId, [p.assistantMessageId]))[0]!;
    });

  if (cites.length > 0) {
    // A cited document may have been deleted or replaced while the answer streamed.
    // Its content must not survive in the stored answer (Principle VI).
    const ids = [...new Set(cites.map((c) => c.passage.id))];
    const live = await withUser(p.userId, async (tx) => {
      const r = await tx.query("SELECT id FROM passages WHERE id = ANY($1::uuid[])", [ids]);
      return r.rowCount ?? 0;
    });
    if (live < ids.length) return insert(true);
  }
  try {
    return await insert(false);
  } catch (err) {
    if ((err as { code?: string }).code === "23503") return insert(true); // FK: passage vanished mid-save
    throw err;
  }
}

export type Emit = (event: "delta" | "done" | "error", data: unknown) => void;

/**
 * Retrieval → relevance gate → model → grounding checks → store (Principle I).
 * An answer is accepted only if the model did not signal NOT_FOUND and at least one
 * citation points at a passage we supplied.
 */
export async function answerQuestion(services: Services, p: PreparedQuestion, emit: Emit, signal?: AbortSignal) {
  try {
    const query = retrievalQuery(p.question, p.previousQuestion);
    const vector = await services.embedder.embedQuery(query);
    const passages = await withUser(p.userId, (tx) =>
      retrieve(tx, { userId: p.userId, query, queryVector: vector, documentScope: p.scope }),
    );

    if (passages.length === 0) {
      const message = await saveAnswer(p, NOT_FOUND_TEXT, "not_found", []);
      emit("done", { message });
      return;
    }

    const result = await services.answerModel.answer({
      question: p.question,
      passages: passages.map((x) => ({ id: x.id, title: passageTitle(x), content: x.content })),
      history: p.history,
      onText: (text) => emit("delta", { text }),
      signal,
    });

    const text = result.text.trim();
    const cites: StoredCitation[] = result.citations
      .filter((c) => c.passageIndex >= 0 && c.passageIndex < passages.length)
      .map((raw) => ({ raw, passage: passages[raw.passageIndex]! }));
    const notFound = text.startsWith(NOT_FOUND_SENTINEL) || cites.length === 0;
    const message = notFound
      ? await saveAnswer(p, NOT_FOUND_TEXT, "not_found", [])
      : await saveAnswer(p, result.text, "complete", cites);
    emit("done", { message });
  } catch (err) {
    const unavailable = err instanceof ModelUnavailableError;
    if (!unavailable) logger.error({ err: { name: (err as Error)?.name } }, "answer failed");
    const msg = unavailable ? (err as Error).message : "Something went wrong while answering. Please try again.";
    await saveAnswer(p, msg, "error", []).catch(() => undefined);
    emit("error", { code: unavailable ? "model_unavailable" : "internal", message: msg });
  }
}
