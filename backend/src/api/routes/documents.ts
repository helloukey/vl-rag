import { unlink } from "node:fs/promises";
import { Router, type Request } from "express";
import type { DocumentDetail, DocumentOverview, DocumentStatus, DocumentSummary, VersionWarnings } from "@vl/shared";
import { currentUser, requireUser, uploadLimiter } from "../../auth/middleware.js";
import { withUser, type Tx } from "../../db/index.js";
import { addVersion, createDocument, uploadMiddleware, validateUpload } from "../../ingest/intake.js";
import type { Services } from "../../services.js";
import { NotFoundError, idParam } from "../errors.js";

interface SummaryRow {
  id: string;
  name: string;
  updated_at: Date;
  cur_number: number | null;
  cur_pages: number | null;
  cur_processed: Date | null;
  cur_warnings: VersionWarnings | null;
  latest_number: number | null;
  latest_status: "queued" | "processing" | "ready" | "failed" | null;
  latest_error: string | null;
  latest_id: string | null;
  current_version_id: string | null;
}

const SUMMARY_SQL = `
  SELECT d.id, d.name, d.updated_at, d.current_version_id,
         cur.version_number AS cur_number, cur.page_count AS cur_pages,
         cur.processed_at AS cur_processed, cur.warnings AS cur_warnings,
         latest.id AS latest_id, latest.version_number AS latest_number,
         latest.status AS latest_status, latest.error_code AS latest_error
    FROM documents d
    LEFT JOIN document_versions cur ON cur.id = d.current_version_id
    LEFT JOIN LATERAL (
      SELECT id, version_number, status, error_code FROM document_versions v
       WHERE v.document_id = d.id ORDER BY version_number DESC LIMIT 1) latest ON true
   WHERE d.owner_id = $1`;

/** Status values per contracts/api.md (single source of truth). */
function toSummary(r: SummaryRow): DocumentSummary {
  const hasCurrent = r.current_version_id !== null;
  const latestIsCurrent = r.latest_id !== null && r.latest_id === r.current_version_id;
  let status: DocumentStatus;
  if (!hasCurrent) status = r.latest_status === "failed" ? "failed" : "processing";
  else if (latestIsCurrent || !r.latest_status) status = "ready";
  else if (r.latest_status === "failed") status = "ready_new_version_failed";
  else status = "ready_new_version_processing";
  return {
    id: r.id,
    name: r.name,
    status,
    currentVersion: hasCurrent
      ? {
          number: r.cur_number!,
          pageCount: r.cur_pages,
          processedAt: r.cur_processed ? new Date(r.cur_processed).toISOString() : null,
          warnings: r.cur_warnings ?? {},
        }
      : null,
    pendingVersion:
      !latestIsCurrent && r.latest_number !== null
        ? { number: r.latest_number, status: r.latest_status!, errorCode: r.latest_error }
        : null,
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

async function getSummary(tx: Tx, userId: string, id: string): Promise<DocumentSummary> {
  const { rows } = await tx.query<SummaryRow>(`${SUMMARY_SQL} AND d.id = $2`, [userId, id]);
  if (!rows[0]) throw new NotFoundError("Document not found");
  return toSummary(rows[0]);
}

const field = (req: Request, name: string): string | undefined => {
  const v = (req.body as Record<string, unknown> | undefined)?.[name];
  return typeof v === "string" ? v : undefined;
};

export function documentsRouter(_services: Services) {
  const r = Router();
  r.use("/documents", requireUser);

  r.get("/documents", async (req, res) => {
    const user = currentUser(req);
    const documents = await withUser(user.id, async (tx) => {
      const { rows } = await tx.query<SummaryRow>(`${SUMMARY_SQL} ORDER BY d.updated_at DESC`, [user.id]);
      return rows.map(toSummary);
    });
    res.json({ documents });
  });

  r.post("/documents", uploadLimiter, uploadMiddleware, async (req, res) => {
    const user = currentUser(req);
    const upload = await validateUpload(req.file);
    const id = await createDocument(user.id, upload, {
      name: field(req, "name"),
      asNewDocument: field(req, "asNewDocument") === "true",
    });
    const document = await withUser(user.id, (tx) => getSummary(tx, user.id, id));
    res.status(202).json({ document });
  });

  r.post("/documents/:id/versions", uploadLimiter, uploadMiddleware, async (req, res) => {
    const user = currentUser(req);
    const id = idParam(req.params.id);
    const upload = await validateUpload(req.file);
    await addVersion(user.id, id, upload);
    const document = await withUser(user.id, (tx) => getSummary(tx, user.id, id));
    res.status(202).json({ document });
  });

  r.get("/documents/:id", async (req, res) => {
    const user = currentUser(req);
    const id = idParam(req.params.id);
    const detail = await withUser(user.id, async (tx): Promise<DocumentDetail> => {
      const document = await getSummary(tx, user.id, id);
      const versions = await tx.query<{
        version_number: number;
        status: "queued" | "processing" | "ready" | "failed";
        error_code: string | null;
        created_at: Date;
        overview: DocumentOverview | null;
        is_current: boolean;
      }>(
        `SELECT v.version_number, v.status, v.error_code, v.created_at, v.overview,
                v.id = d.current_version_id AS is_current
           FROM document_versions v JOIN documents d ON d.id = v.document_id
          WHERE v.document_id = $1 ORDER BY v.version_number DESC`,
        [id],
      );
      return {
        document,
        overview: versions.rows.find((v) => v.is_current)?.overview ?? null,
        versions: versions.rows.map((v) => ({
          number: v.version_number,
          status: v.status,
          errorCode: v.error_code,
          createdAt: new Date(v.created_at).toISOString(),
        })),
      };
    });
    res.json(detail);
  });

  /**
   * Principle VI, one transaction: redact answers that cited this document, then delete it
   * (cascade: versions, passages, embeddings; citation FKs → NULL = "source deleted").
   */
  r.delete("/documents/:id", async (req, res) => {
    const user = currentUser(req);
    const id = idParam(req.params.id);
    const tempPaths = await withUser(user.id, async (tx) => {
      const doc = await tx.query("SELECT id FROM documents WHERE id = $1 AND owner_id = $2 FOR UPDATE", [id, user.id]);
      if (doc.rowCount === 0) throw new NotFoundError("Document not found");
      const temps = await tx.query<{ temp_path: string }>(
        "SELECT temp_path FROM document_versions WHERE document_id = $1 AND temp_path IS NOT NULL",
        [id],
      );
      await tx.query(
        `UPDATE messages SET content = '', status = 'redacted'
          WHERE id IN (SELECT message_id FROM citations WHERE document_id = $1)`,
        [id],
      );
      await tx.query("DELETE FROM citations WHERE document_id = $1", [id]);
      await tx.query("DELETE FROM documents WHERE id = $1", [id]);
      return temps.rows.map((t) => t.temp_path);
    });
    await Promise.all(tempPaths.map((p) => unlink(p).catch(() => undefined)));
    res.status(204).end();
  });

  return r;
}
