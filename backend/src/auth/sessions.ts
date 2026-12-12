import { createHash, randomBytes } from "node:crypto";
import type { Response } from "express";
import { config } from "../config.js";
import { withAuthTx } from "../db/index.js";

export const SESSION_COOKIE = "sid";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const hashToken = (token: string) => createHash("sha256").update(token).digest();

/** Creates a session; only the SHA-256 of the token is stored. */
export async function createSession(userId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await withAuthTx(async (tx) => {
    await tx.query("DELETE FROM sessions WHERE user_id = $1 AND expires_at < now()", [userId]);
    await tx.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)", [
      hashToken(token),
      userId,
      expiresAt,
    ]);
  });
  return { token, expiresAt };
}

export async function findSessionUser(token: string): Promise<{ id: string; email: string } | null> {
  return withAuthTx(async (tx) => {
    const { rows } = await tx.query<{ id: string; email: string }>(
      `SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [hashToken(token)],
    );
    return rows[0] ?? null;
  });
}

export async function deleteSession(token: string): Promise<void> {
  await withAuthTx((tx) => tx.query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]));
}

export function setSessionCookie(res: Response, token: string, expiresAt: Date): void {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.SESSION_COOKIE_SECURE,
    expires: expiresAt,
    path: "/",
  });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.SESSION_COOKIE_SECURE,
    path: "/",
  });
}
