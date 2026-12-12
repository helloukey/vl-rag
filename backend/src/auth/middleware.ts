import type { NextFunction, Request, Response } from "express";
import { rateLimit } from "express-rate-limit";
import { config } from "../config.js";
import { HttpError } from "../api/errors.js";
import { SESSION_COOKIE, findSessionUser } from "./sessions.js";

declare module "express-serve-static-core" {
  interface Request {
    user?: { id: string; email: string };
  }
}

export async function requireUser(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const token: unknown = req.cookies?.[SESSION_COOKIE];
  if (typeof token !== "string" || token.length === 0) {
    return next(new HttpError(401, "unauthenticated", "Please sign in."));
  }
  const user = await findSessionUser(token);
  if (!user) return next(new HttpError(401, "unauthenticated", "Please sign in."));
  req.user = user;
  next();
}

export function currentUser(req: Request): { id: string; email: string } {
  if (!req.user) throw new HttpError(401, "unauthenticated", "Please sign in.");
  return req.user;
}

const disabledInTests = config.NODE_ENV === "test" && process.env.ENABLE_RATE_LIMIT_IN_TESTS !== "1";

function limiter(opts: { windowMs: number; limit: number; byUser?: boolean }) {
  return rateLimit({
    windowMs: opts.windowMs,
    limit: opts.limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skip: () => disabledInTests,
    ...(opts.byUser ? { keyGenerator: (req: Request) => req.user?.id ?? "anonymous" } : {}),
    handler: (_req, _res, next) =>
      next(new HttpError(429, "rate_limited", "Too many requests. Please wait a moment and try again.")),
  });
}

/** FR-003: slow down credential guessing. */
export const authLimiter = limiter({ windowMs: 60_000, limit: 10 });
export const askLimiter = limiter({ windowMs: 60_000, limit: 30, byUser: true });
export const uploadLimiter = limiter({ windowMs: 60 * 60_000, limit: 20, byUser: true });
