import cookieParser from "cookie-parser";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import { MulterError } from "multer";
import { logger } from "../logger.js";
import type { Services } from "../services.js";
import { HttpError } from "./errors.js";
import { authRouter } from "./routes/auth.js";
import { accountRouter } from "./routes/account.js";
import { documentsRouter } from "./routes/documents.js";
import { passagesRouter } from "./routes/passages.js";
import { conversationsRouter } from "./routes/conversations.js";

/** CSRF defence alongside SameSite=Lax: state-changing requests must come from our fetch client. */
function requireFetchHeader(req: Request, _res: Response, next: NextFunction) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  if (req.get("x-requested-with") !== "fetch") {
    return next(new HttpError(403, "csrf", "Missing request header."));
  }
  next();
}

export function createApp(services: Services) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(
    pinoHttp({
      logger,
      // Never log bodies or query strings that could carry user content.
      serializers: {
        req: (req: { method: string; url: string }) => ({ method: req.method, path: req.url.split("?")[0] }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
      autoLogging: { ignore: (req) => req.url === "/health" },
    }),
  );
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.use(requireFetchHeader);
  app.use(authRouter);
  app.use(accountRouter);
  app.use(documentsRouter(services));
  app.use(passagesRouter);
  app.use(conversationsRouter(services));

  app.use((_req, _res, next) => next(new HttpError(404, "not_found", "Not found")));

  // Errors never include document text or questions.
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message, ...err.extra } });
      return;
    }
    if (err instanceof MulterError && err.code === "LIMIT_FILE_SIZE") {
      res.status(413).json({ error: { code: "too_large", message: "Files must be 25 MB or smaller." } });
      return;
    }
    if (err instanceof SyntaxError && "status" in err && err.status === 400) {
      res.status(400).json({ error: { code: "invalid_input", message: "Malformed JSON body." } });
      return;
    }
    req.log?.error({ err: { name: (err as Error)?.name, code: (err as { code?: string })?.code } }, "unhandled");
    res.status(500).json({ error: { code: "internal", message: "Something went wrong." } });
  });

  return app;
}
