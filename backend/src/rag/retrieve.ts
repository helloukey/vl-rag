import { config } from "../config.js";
import { toVectorSql, type Tx } from "../db/index.js";

export interface RetrievedPassage {
  id: string;
  documentId: string;
  documentName: string;
  versionNumber: number;
  pageStart: number | null;
  pageEnd: number | null;
  sectionPath: string;
  kind: "text" | "table";
  content: string;
  similarity: number | null;
  keywordHit: boolean;
}

const CANDIDATES = 30;
export const TOP_K = 8;
const RRF_K = 60;

/** Reciprocal Rank Fusion over several ranked id lists. */
export function rrf(lists: string[][], k = RRF_K): string[] {
  const score = new Map<string, number>();
  for (const list of lists) {
    list.forEach((id, rank) => score.set(id, (score.get(id) ?? 0) + 1 / (k + rank + 1)));
  }
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

/** Follow-ups like "and the second one?" carry little signal alone; borrow the previous question. */
export function retrievalQuery(question: string, previousQuestion: string | null): string {
  const words = question.trim().split(/\s+/).length;
  return previousQuestion && words < 12 ? `${previousQuestion}\n${question}` : question;
}

/**
 * Hybrid retrieval (research R2). Both searches join on documents.current_version_id,
 * so superseded or still-processing versions are never searchable (Principle III), and
 * run inside the caller's RLS scope with an explicit owner filter (Principle II).
 * Returns [] when nothing clears the relevance gate (Principle I).
 */
export async function retrieve(
  tx: Tx,
  opts: { userId: string; query: string; queryVector: number[]; documentScope: string[] | null },
): Promise<RetrievedPassage[]> {
  await tx.query("SET LOCAL hnsw.iterative_scan = relaxed_order");
  await tx.query("SET LOCAL hnsw.ef_search = 100");
  const scope = opts.documentScope && opts.documentScope.length ? opts.documentScope : null;
  const base = `FROM passages p
     JOIN documents d ON d.current_version_id = p.version_id
    WHERE p.owner_id = $1 AND d.owner_id = $1
      AND ($2::uuid[] IS NULL OR p.document_id = ANY($2::uuid[]))`;

  const vec = await tx.query<{ id: string; similarity: number }>(
    `SELECT p.id, 1 - (p.embedding <=> $3::vector) AS similarity ${base}
      ORDER BY p.embedding <=> $3::vector LIMIT ${CANDIDATES}`,
    [opts.userId, scope, toVectorSql(opts.queryVector)],
  );
  const kw = await tx.query<{ id: string }>(
    `SELECT p.id ${base}
        AND p.tsv @@ websearch_to_tsquery('english', $3)
      ORDER BY ts_rank_cd(p.tsv, websearch_to_tsquery('english', $3)) DESC LIMIT ${CANDIDATES}`,
    [opts.userId, scope, opts.query],
  );
  // OR-style keyword query as a second lexical signal (websearch_to_tsquery is AND-only).
  const orQuery = opts.query
    .toLowerCase()
    .match(/[\p{L}\p{N}]{3,}/gu)
    ?.slice(0, 30)
    .join(" | ");
  const kwOr = orQuery
    ? await tx.query<{ id: string }>(
        `SELECT p.id ${base}
            AND p.tsv @@ to_tsquery('english', $3)
          ORDER BY ts_rank_cd(p.tsv, to_tsquery('english', $3), 1) DESC LIMIT ${CANDIDATES}`,
        [opts.userId, scope, orQuery],
      )
    : { rows: [] as { id: string }[] };

  const similarity = new Map(vec.rows.map((r) => [r.id, Number(r.similarity)]));
  const keywordAll = new Set(kw.rows.map((r) => r.id));
  const best = Math.max(0, ...similarity.values());
  if (best < config.RELEVANCE_MIN_SIMILARITY && keywordAll.size === 0) return [];

  const fused = rrf([vec.rows.map((r) => r.id), kw.rows.map((r) => r.id), kwOr.rows.map((r) => r.id)]);
  // Drop weak matches: keep a passage only if it matched every query term (keyword) or is
  // semantically close. OR-keyword hits only influence ranking, never qualify on their own.
  const floor = config.RELEVANCE_MIN_SIMILARITY * 0.8;
  const kept = fused.filter((id) => keywordAll.has(id) || (similarity.get(id) ?? 0) >= floor).slice(0, TOP_K);
  if (kept.length === 0) return [];

  const { rows } = await tx.query<{
    id: string;
    document_id: string;
    name: string;
    version_number: number;
    page_start: number | null;
    page_end: number | null;
    section_path: string;
    kind: "text" | "table";
    content: string;
  }>(
    `SELECT p.id, p.document_id, d.name, v.version_number, p.page_start, p.page_end, p.section_path, p.kind, p.content
       FROM passages p
       JOIN documents d ON d.id = p.document_id AND d.current_version_id = p.version_id
       JOIN document_versions v ON v.id = p.version_id
      WHERE p.id = ANY($1::uuid[]) AND p.owner_id = $2`,
    [kept, opts.userId],
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return kept
    .map((id) => byId.get(id))
    .filter((r): r is NonNullable<typeof r> => !!r)
    .map((r) => ({
      id: r.id,
      documentId: r.document_id,
      documentName: r.name,
      versionNumber: r.version_number,
      pageStart: r.page_start,
      pageEnd: r.page_end,
      sectionPath: r.section_path,
      kind: r.kind,
      content: r.content,
      similarity: similarity.get(r.id) ?? null,
      keywordHit: keywordAll.has(r.id),
    }));
}

export function formatLocation(p: { pageStart: number | null; pageEnd: number | null; sectionPath: string }): string {
  if (p.pageStart !== null) {
    return p.pageEnd !== null && p.pageEnd !== p.pageStart ? `pp. ${p.pageStart}–${p.pageEnd}` : `p. ${p.pageStart}`;
  }
  return p.sectionPath ? `§ ${p.sectionPath}` : "";
}

export function passageTitle(p: RetrievedPassage): string {
  const loc = formatLocation(p);
  return `${p.documentName} (v${p.versionNumber}${loc ? `, ${loc}` : ""})`;
}
