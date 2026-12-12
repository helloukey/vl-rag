import { Router } from "express";
import type { Passage } from "@vl/shared";
import { currentUser, requireUser } from "../../auth/middleware.js";
import { withUser } from "../../db/index.js";
import { NotFoundError, idParam } from "../errors.js";

export const passagesRouter = Router();

/** Citation viewer: only passages of a current version are served (superseded → 404). */
passagesRouter.get("/passages/:id", requireUser, async (req, res) => {
  const user = currentUser(req);
  const id = idParam(req.params.id);
  const passage = await withUser(user.id, async (tx): Promise<Passage | null> => {
    const { rows } = await tx.query<{
      id: string;
      document_id: string;
      name: string;
      version_number: number;
      page_start: number | null;
      page_end: number | null;
      section_path: string;
      kind: "text" | "table";
      source: Passage["source"];
      content: string;
    }>(
      `SELECT p.id, p.document_id, d.name, v.version_number, p.page_start, p.page_end,
              p.section_path, p.kind, p.source, p.content
         FROM passages p
         JOIN documents d ON d.id = p.document_id AND d.current_version_id = p.version_id
         JOIN document_versions v ON v.id = p.version_id
        WHERE p.id = $1 AND p.owner_id = $2`,
      [id, user.id],
    );
    const r = rows[0];
    return r
      ? {
          id: r.id,
          documentId: r.document_id,
          documentName: r.name,
          versionNumber: r.version_number,
          pageStart: r.page_start,
          pageEnd: r.page_end,
          sectionPath: r.section_path,
          kind: r.kind,
          source: r.source,
          content: r.content,
        }
      : null;
  });
  if (!passage) throw new NotFoundError("Passage not found");
  res.json({ passage });
});
