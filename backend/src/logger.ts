import { pino } from "pino";
import { config } from "./config.js";

/**
 * Principle II: document text and chat content never reach logs.
 * Request bodies are never logged (pino-http is configured without them) and
 * any field that could carry user content is redacted defensively.
 */
export const logger = pino({
  level: config.NODE_ENV === "test" ? "silent" : config.LOG_LEVEL,
  redact: {
    paths: [
      "req.body",
      "req.headers.cookie",
      "req.headers.authorization",
      "res.headers['set-cookie']",
      "*.content",
      "*.question",
      "*.text",
      "*.password",
      "*.email",
      "err.content",
    ],
    censor: "[redacted]",
  },
  // Tests capture output through process.stdout; production writes straight to fd 1.
}, config.NODE_ENV === "test" ? process.stdout : undefined);
