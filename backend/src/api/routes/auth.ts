import { Router } from "express";
import { Credentials } from "@vl/shared";
import { withAuthTx } from "../../db/index.js";
import { dummyVerify, hashPassword, verifyPassword } from "../../auth/password.js";
import {
  SESSION_COOKIE,
  clearSessionCookie,
  createSession,
  deleteSession,
  setSessionCookie,
} from "../../auth/sessions.js";
import { authLimiter, currentUser, requireUser } from "../../auth/middleware.js";
import { HttpError, badRequest } from "../errors.js";

export const authRouter = Router();

authRouter.post("/auth/signup", authLimiter, async (req, res) => {
  const parsed = Credentials.safeParse(req.body);
  if (!parsed.success) {
    throw badRequest(
      "invalid_input",
      "Enter a valid email and a password of 10–128 characters.",
    );
  }
  const { email, password } = parsed.data;
  const passwordHash = await hashPassword(password);
  const user = await withAuthTx(async (tx) => {
    const { rows } = await tx.query<{ id: string; email: string }>(
      `INSERT INTO users (email, password_hash) VALUES ($1, $2)
       ON CONFLICT (email) DO NOTHING RETURNING id, email`,
      [email, passwordHash],
    );
    return rows[0] ?? null;
  });
  // Generic error: does not confirm whether the email already has an account.
  if (!user) throw badRequest("signup_failed", "Could not create an account with these details.");
  const session = await createSession(user.id);
  setSessionCookie(res, session.token, session.expiresAt);
  res.status(201).json({ user });
});

authRouter.post("/auth/login", authLimiter, async (req, res) => {
  const parsed = Credentials.safeParse(req.body);
  const invalid = new HttpError(401, "invalid_credentials", "Email or password is incorrect.");
  if (!parsed.success) throw invalid;
  const { email, password } = parsed.data;
  const row = await withAuthTx(async (tx) => {
    const { rows } = await tx.query<{ id: string; email: string; password_hash: string }>(
      "SELECT id, email, password_hash FROM users WHERE email = $1",
      [email],
    );
    return rows[0] ?? null;
  });
  const ok = row ? await verifyPassword(row.password_hash, password) : await dummyVerify(password);
  if (!row || !ok) throw invalid;
  const session = await createSession(row.id);
  setSessionCookie(res, session.token, session.expiresAt);
  res.json({ user: { id: row.id, email: row.email } });
});

authRouter.post("/auth/logout", async (req, res) => {
  const token: unknown = req.cookies?.[SESSION_COOKIE];
  if (typeof token === "string" && token) await deleteSession(token);
  clearSessionCookie(res);
  res.status(204).end();
});

authRouter.get("/auth/me", requireUser, (req, res) => {
  res.json({ user: currentUser(req) });
});
