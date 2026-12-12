import { unlink } from "node:fs/promises";
import { Router } from "express";
import { DeleteAccountBody } from "@vl/shared";
import { authLimiter, currentUser, requireUser } from "../../auth/middleware.js";
import { verifyPassword } from "../../auth/password.js";
import { clearSessionCookie } from "../../auth/sessions.js";
import { withAuthTx, withUser } from "../../db/index.js";
import { HttpError } from "../errors.js";

export const accountRouter = Router();

/**
 * FR-025 / Principle VI: delete the account and everything derived from it. Pending
 * upload files are collected first and removed after the cascade commits.
 */
accountRouter.delete("/account", authLimiter, requireUser, async (req, res) => {
  const user = currentUser(req);
  const parsed = DeleteAccountBody.safeParse(req.body);
  const invalid = new HttpError(401, "invalid_credentials", "Password is incorrect.");
  if (!parsed.success) throw invalid;
  const hash = await withAuthTx(async (tx) => {
    const r = await tx.query<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = $1", [user.id]);
    return r.rows[0]?.password_hash ?? null;
  });
  if (!hash || !(await verifyPassword(hash, parsed.data.password))) throw invalid;

  const tempPaths = await withUser(user.id, async (tx) => {
    const r = await tx.query<{ temp_path: string }>(
      "SELECT temp_path FROM document_versions WHERE owner_id = $1 AND temp_path IS NOT NULL",
      [user.id],
    );
    // Cascades to sessions, documents, versions, passages, conversations, messages, citations.
    await tx.query("DELETE FROM users WHERE id = $1", [user.id]);
    return r.rows.map((x) => x.temp_path);
  });
  await Promise.all(tempPaths.map((p) => unlink(p).catch(() => undefined)));
  clearSessionCookie(res);
  res.status(204).end();
});
