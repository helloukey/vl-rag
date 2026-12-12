import { readFile, readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";
import { systemQuery, toVectorSql, withUser } from "../db/index.js";
import { embeddingText } from "../ingest/chunker.js";
import { ProcessingError, extract } from "../ingest/process.js";
import { logger } from "../logger.js";
import type { Services } from "../services.js";
import { activateVersion, generateOverview } from "./activate.js";

const LEASE = "15 minutes";

interface Claimed {
  version_id: string;
  owner_id: string;
  document_id: string;
  temp_path: string | null;
  mime_type: string;
  original_filename: string;
  attempts: number;
}

async function removeFile(p: string | null | undefined) {
  if (p) await unlink(p).catch(() => undefined);
}

/** Marks a version failed (if it still exists) and removes its upload. */
async function failVersion(job: Claimed, code: string) {
  await withUser(job.owner_id, (tx) =>
    tx.query(
      `UPDATE document_versions
          SET status = 'failed', error_code = $2, temp_path = NULL, lease_expires_at = NULL, processed_at = now()
        WHERE id = $1`,
      [job.version_id, code],
    ),
  );
  await removeFile(job.temp_path);
}

/**
 * Claims and processes one queued version. Returns false when there is no work.
 * Claiming goes through a SECURITY DEFINER function; everything after it runs inside
 * the owner's RLS scope (Principle II).
 */
export async function processNextVersion(services: Services): Promise<boolean> {
  const exhausted = await systemQuery<{ temp_path: string | null }>("SELECT * FROM fail_exhausted_versions()");
  for (const row of exhausted.rows) await removeFile(row.temp_path);

  const { rows } = await systemQuery<Claimed>("SELECT * FROM claim_next_version($1::interval)", [LEASE]);
  const job = rows[0];
  if (!job) return false;
  const log = logger.child({ versionId: job.version_id });

  try {
    if (!job.temp_path) throw new ProcessingError("internal", "Upload file missing");
    const file = await readFile(job.temp_path).catch(() => {
      throw new ProcessingError("internal", "Upload file missing");
    });
    const docName = await withUser(job.owner_id, async (tx) => {
      const r = await tx.query<{ name: string }>("SELECT name FROM documents WHERE id = $1", [job.document_id]);
      return r.rows[0]?.name ?? null;
    });
    if (docName === null) {
      // Deleted while queued: nothing to keep (Principle VI).
      await removeFile(job.temp_path);
      return true;
    }

    const started = Date.now();
    const result = await extract(file, job.mime_type, services.transcriber);
    const vectors = await services.embedder.embedPassages(result.chunks.map((c) => embeddingText(docName, c)));
    const activated = await activateVersion(job, result, vectors.map(toVectorSql));
    await removeFile(job.temp_path);
    log.info(
      { chunks: result.chunks.length, pages: result.pageCount, ms: Date.now() - started, activated },
      "version processed",
    );
    if (activated) await generateOverview(services, job.owner_id, job.version_id, docName);
  } catch (err) {
    const code = err instanceof ProcessingError ? err.code : "internal";
    log.warn({ code, err: { name: (err as Error)?.name } }, "version failed");
    await failVersion(job, code).catch((e) => log.error({ err: { name: (e as Error)?.name } }, "could not mark failed"));
  }
  return true;
}

/** Principle VI: delete upload files that no version row references (crashes, races, deleted accounts). */
export async function sweepOrphanUploads(minAgeMs = 60 * 60 * 1000): Promise<number> {
  const live = new Set(
    (await systemQuery<{ list_live_temp_paths: string }>("SELECT list_live_temp_paths()")).rows.map(
      (r) => r.list_live_temp_paths,
    ),
  );
  let removed = 0;
  const names = await readdir(config.UPLOAD_TMP_DIR).catch(() => [] as string[]);
  for (const name of names) {
    const p = path.join(config.UPLOAD_TMP_DIR, name);
    if (live.has(p)) continue;
    const s = await stat(p).catch(() => null);
    if (!s?.isFile() || Date.now() - s.mtimeMs < minAgeMs) continue;
    await removeFile(p);
    removed++;
  }
  return removed;
}

export async function runWorker(services: Services, signal: AbortSignal): Promise<void> {
  let lastSweep = 0;
  while (!signal.aborted) {
    try {
      if (Date.now() - lastSweep > 10 * 60 * 1000) {
        lastSweep = Date.now();
        const n = await sweepOrphanUploads();
        if (n) logger.info({ removed: n }, "orphan uploads removed");
      }
      const didWork = await processNextVersion(services);
      if (didWork) continue;
    } catch (err) {
      // No message: Postgres errors can quote row values (e.g. a document name in a key violation).
      logger.error({ err: { name: (err as Error)?.name, code: (err as { code?: string })?.code } }, "worker loop error");
    }
    await new Promise((r) => setTimeout(r, config.WORKER_POLL_MS));
  }
}
