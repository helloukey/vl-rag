import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { open, readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { fileTypeFromFile } from "file-type";
import multer from "multer";
import { MAX_PDF_PAGES, MAX_UPLOAD_BYTES } from "@vl/shared";
import { config } from "../config.js";
import { withUser, type Tx } from "../db/index.js";
import { HttpError, NotFoundError, badRequest } from "../api/errors.js";
import { MIME } from "./process.js";
import { PdfEncryptedError, countPdfPages } from "./parse-pdf.js";

mkdirSync(config.UPLOAD_TMP_DIR, { recursive: true });

/** Uploads go to a private temp dir (never served) under random names. */
export const uploadMiddleware = multer({
  storage: multer.diskStorage({
    destination: config.UPLOAD_TMP_DIR,
    filename: (_req, _file, cb) => cb(null, `${randomUUID()}.upload`),
  }),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5 },
}).single("file");

export interface ValidatedUpload {
  tempPath: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  pageCount: number | null;
}

const TEXT_EXTS = new Set([".txt", ".md", ".markdown"]);

async function looksLikeUtf8Text(file: string): Promise<boolean> {
  const fh = await open(file, "r");
  try {
    const buf = Buffer.alloc(64 * 1024);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const sample = buf.subarray(0, bytesRead);
    if (sample.includes(0)) return false;
    try {
      // Allow a multi-byte character to be cut at the sample boundary.
      new TextDecoder("utf-8", { fatal: true }).decode(bytesRead === buf.length ? sample.subarray(0, -4) : sample);
      return true;
    } catch {
      return false;
    }
  } finally {
    await fh.close();
  }
}

/** Content-based type check (not just the extension), size and page limits. Deletes the file on rejection. */
export async function validateUpload(file: Express.Multer.File | undefined): Promise<ValidatedUpload> {
  if (!file) throw badRequest("invalid_input", "Choose a file to upload.");
  const tempPath = file.path;
  try {
    // Browsers send names as latin1 bytes in multipart; recover UTF-8 names.
    const originalName = Buffer.from(file.originalname, "latin1").toString("utf8").slice(0, 255);
    if (file.size === 0) throw badRequest("empty_file", "This file is empty.");
    const ext = path.extname(originalName).toLowerCase();
    const detected = await fileTypeFromFile(tempPath);
    let mimeType: string;
    if (detected?.ext === "pdf" && ext === ".pdf") mimeType = MIME.pdf;
    else if (detected?.ext === "docx" && ext === ".docx") mimeType = MIME.docx;
    else if (!detected && TEXT_EXTS.has(ext) && (await looksLikeUtf8Text(tempPath))) {
      mimeType = ext === ".txt" ? MIME.text : MIME.markdown;
    } else {
      throw badRequest("unsupported_type", "Supported files are PDF, Word (.docx), plain text and Markdown.");
    }
    let pageCount: number | null = null;
    if (mimeType === MIME.pdf) {
      try {
        pageCount = await countPdfPages(new Uint8Array(await readFile(tempPath)));
      } catch (err) {
        // Encrypted or damaged PDFs are accepted and reported by processing with a clear reason.
        if (!(err instanceof PdfEncryptedError)) pageCount = null;
      }
      if (pageCount !== null && pageCount > MAX_PDF_PAGES) {
        throw badRequest("too_many_pages", `PDFs can have at most ${MAX_PDF_PAGES} pages (this one has ${pageCount}).`);
      }
    }
    return { tempPath, originalName, mimeType, sizeBytes: file.size, pageCount };
  } catch (err) {
    await unlink(tempPath).catch(() => undefined);
    throw err;
  }
}

export function defaultName(originalName: string): string {
  const base = path.basename(originalName, path.extname(originalName)).trim();
  return (base || "Untitled document").slice(0, 200);
}

async function insertVersion(tx: Tx, userId: string, documentId: string, versionNumber: number, up: ValidatedUpload) {
  await tx.query(
    `INSERT INTO document_versions
       (owner_id, document_id, version_number, original_filename, mime_type, size_bytes, page_count, temp_path)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [userId, documentId, versionNumber, up.originalName, up.mimeType, up.sizeBytes, up.pageCount, up.tempPath],
  );
  await tx.query("UPDATE documents SET updated_at = now() WHERE id = $1", [documentId]);
}

/** New document. FR-023: same name as an existing document → ask (409) unless asNewDocument. */
export async function createDocument(
  userId: string,
  up: ValidatedUpload,
  opts: { name?: string; asNewDocument?: boolean },
): Promise<string> {
  const name = (opts.name?.trim() || defaultName(up.originalName)).slice(0, 200);
  try {
    return await withUser(userId, async (tx) => {
      if (!opts.asNewDocument) {
        const { rows } = await tx.query<{ id: string }>(
          "SELECT id FROM documents WHERE owner_id = $1 AND lower(name) = lower($2) ORDER BY created_at LIMIT 1",
          [userId, name],
        );
        if (rows[0]) {
          throw new HttpError(409, "name_exists", `You already have a document named “${name}”.`, {
            documentId: rows[0].id,
          });
        }
      }
      const { rows } = await tx.query<{ id: string }>(
        "INSERT INTO documents (owner_id, name) VALUES ($1, $2) RETURNING id",
        [userId, name],
      );
      const id = rows[0]!.id;
      await insertVersion(tx, userId, id, 1, up);
      return id;
    });
  } catch (err) {
    await unlink(up.tempPath).catch(() => undefined);
    throw err;
  }
}

/** FR-020: new version of an existing document; only one pending version at a time. */
export async function addVersion(userId: string, documentId: string, up: ValidatedUpload): Promise<void> {
  try {
    await withUser(userId, async (tx) => {
      const doc = await tx.query("SELECT id FROM documents WHERE id = $1 AND owner_id = $2 FOR UPDATE", [
        documentId,
        userId,
      ]);
      if (doc.rowCount === 0) throw new NotFoundError("Document not found");
      const { rows } = await tx.query<{ max: number | null; pending: number }>(
        `SELECT max(version_number) AS max,
                count(*) FILTER (WHERE status IN ('queued','processing'))::int AS pending
           FROM document_versions WHERE document_id = $1`,
        [documentId],
      );
      if ((rows[0]?.pending ?? 0) > 0) {
        throw new HttpError(409, "version_pending", "A new version of this document is still being processed.");
      }
      await insertVersion(tx, userId, documentId, (rows[0]?.max ?? 0) + 1, up);
    });
  } catch (err) {
    await unlink(up.tempPath).catch(() => undefined);
    throw err;
  }
}
