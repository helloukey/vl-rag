import { withUser } from "../db/index.js";
import type { ExtractResult } from "../ingest/process.js";
import { logger } from "../logger.js";
import type { Services } from "../services.js";

/**
 * Stores passages and makes the version current in ONE transaction (Principle III):
 * lock the document; abort if it was deleted; insert passages; point current_version_id
 * at the new version; delete the previous version (cascade removes its passages and
 * embeddings; citations to it become "superseded"). Returns false if the document or
 * version disappeared (deleted mid-processing, Principle VI).
 */
export async function activateVersion(
  job: { version_id: string; owner_id: string; document_id: string },
  result: ExtractResult,
  vectors: string[],
): Promise<boolean> {
  return withUser(job.owner_id, async (tx) => {
    const doc = await tx.query<{ current_version_id: string | null }>(
      "SELECT current_version_id FROM documents WHERE id = $1 FOR UPDATE",
      [job.document_id],
    );
    if (doc.rowCount === 0) return false;
    const version = await tx.query("SELECT 1 FROM document_versions WHERE id = $1 FOR UPDATE", [job.version_id]);
    if (version.rowCount === 0) return false;

    const c = result.chunks;
    await tx.query(
      `INSERT INTO passages (owner_id, version_id, document_id, ordinal, kind, section_path,
                             page_start, page_end, source, content, embedding)
       SELECT $1, $2, $3, t.ordinal, t.kind::passage_kind, t.section_path, t.page_start, t.page_end,
              t.source::passage_source, t.content, t.embedding::vector
         FROM unnest($4::int[], $5::text[], $6::text[], $7::int[], $8::int[], $9::text[], $10::text[], $11::text[])
           AS t(ordinal, kind, section_path, page_start, page_end, source, content, embedding)`,
      [
        job.owner_id,
        job.version_id,
        job.document_id,
        c.map((_, i) => i),
        c.map((x) => x.kind),
        c.map((x) => x.sectionPath),
        c.map((x) => x.pageStart),
        c.map((x) => x.pageEnd),
        c.map((x) => x.source),
        c.map((x) => x.content),
        vectors,
      ],
    );
    await tx.query(
      `UPDATE document_versions
          SET status = 'ready', processed_at = now(), page_count = COALESCE($2, page_count),
              warnings = $3::jsonb, temp_path = NULL, lease_expires_at = NULL, error_code = NULL
        WHERE id = $1`,
      [job.version_id, result.pageCount, JSON.stringify(result.warnings)],
    );
    const previous = doc.rows[0]!.current_version_id;
    await tx.query("UPDATE documents SET current_version_id = $2, updated_at = now() WHERE id = $1", [
      job.document_id,
      job.version_id,
    ]);
    if (previous && previous !== job.version_id) {
      await tx.query("DELETE FROM document_versions WHERE id = $1", [previous]);
    }
    return true;
  });
}

/** Story 6: overview and suggested questions. Non-blocking: failure leaves overview null. */
export async function generateOverview(services: Services, ownerId: string, versionId: string, documentName: string) {
  try {
    const { headings, excerpts } = await withUser(ownerId, async (tx) => {
      const r = await tx.query<{ section_path: string; content: string }>(
        "SELECT section_path, content FROM passages WHERE version_id = $1 ORDER BY ordinal",
        [versionId],
      );
      const headings = [...new Set(r.rows.map((x) => x.section_path).filter(Boolean))];
      return { headings, excerpts: r.rows.slice(0, 12).map((x) => x.content) };
    });
    if (excerpts.length === 0) return;
    const overview = await services.overviewModel.overview({ documentName, headings, excerpts });
    await withUser(ownerId, (tx) =>
      tx.query("UPDATE document_versions SET overview = $2::jsonb WHERE id = $1", [versionId, JSON.stringify(overview)]),
    );
  } catch (err) {
    logger.warn({ versionId, err: { name: (err as Error)?.name } }, "overview generation failed");
  }
}
