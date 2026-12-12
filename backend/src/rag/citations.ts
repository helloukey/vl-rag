import type { Citation, CitationState, Message, MessageStatus } from "@vl/shared";
import type { Tx } from "../db/index.js";

interface Row {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: MessageStatus | null;
  created_at: Date;
  citations: {
    ordinal: number;
    answer_start: number;
    answer_end: number;
    passage_id: string | null;
    document_id: string | null;
    document_name: string | null;
    version_number: number;
    page_start: number | null;
    page_end: number | null;
    section_path: string | null;
    quote_start: number | null;
    quote_end: number | null;
  }[];
}

/**
 * Citation display state (data-model.md): passage present → live; passage gone but
 * document present → superseded; both gone → deleted. Non-live citations carry no text
 * or document name (FR-026).
 */
export function citationState(passageId: string | null, documentId: string | null): CitationState {
  if (passageId) return "live";
  if (documentId) return "superseded";
  return "deleted";
}

function toCitation(c: Row["citations"][number]): Citation {
  const state = citationState(c.passage_id, c.document_id);
  const live = state === "live";
  return {
    ordinal: c.ordinal,
    answerStart: c.answer_start,
    answerEnd: c.answer_end,
    state,
    passageId: live ? c.passage_id : null,
    documentId: live ? c.document_id : null,
    documentName: live ? c.document_name : null,
    versionNumber: state === "deleted" ? null : c.version_number,
    pageStart: live ? c.page_start : null,
    pageEnd: live ? c.page_end : null,
    sectionPath: live ? c.section_path : null,
    quoteStart: live ? c.quote_start : null,
    quoteEnd: live ? c.quote_end : null,
  };
}

export async function loadMessages(tx: Tx, conversationId: string, messageIds?: string[]): Promise<Message[]> {
  const { rows } = await tx.query<Row>(
    `SELECT m.id, m.role, m.content, m.status, m.created_at,
            COALESCE(json_agg(json_build_object(
              'ordinal', c.ordinal, 'answer_start', c.answer_start, 'answer_end', c.answer_end,
              'passage_id', c.passage_id, 'document_id', c.document_id, 'document_name', d.name,
              'version_number', c.version_number, 'page_start', c.page_start, 'page_end', c.page_end,
              'section_path', p.section_path, 'quote_start', c.quote_start, 'quote_end', c.quote_end
            ) ORDER BY c.ordinal) FILTER (WHERE c.id IS NOT NULL), '[]') AS citations
       FROM messages m
       LEFT JOIN citations c ON c.message_id = m.id
       LEFT JOIN passages p ON p.id = c.passage_id
       LEFT JOIN documents d ON d.id = c.document_id
      WHERE m.conversation_id = $1 AND ($2::uuid[] IS NULL OR m.id = ANY($2::uuid[]))
      GROUP BY m.id
      ORDER BY m.created_at, m.role`,
    [conversationId, messageIds ?? null],
  );
  return rows.map((r) => ({
    id: r.id,
    role: r.role,
    content: r.status === "redacted" ? "" : r.content,
    status: r.status,
    createdAt: new Date(r.created_at).toISOString(),
    citations: r.status === "redacted" ? [] : r.citations.map(toCitation),
  }));
}
