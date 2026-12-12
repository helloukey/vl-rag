import path from "node:path";
import { z } from "zod";

const isTest = process.env.NODE_ENV === "test";

const Schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().min(1),
  DATABASE_URL_MIGRATOR: z.string().min(1).optional(),
  APP_DB_PASSWORD: z.string().min(1).optional(),
  ANTHROPIC_API_KEY: isTest ? z.string().optional() : z.string().min(1, "ANTHROPIC_API_KEY is required"),
  SESSION_COOKIE_SECURE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  UPLOAD_TMP_DIR: z.string().default(path.resolve("tmp/uploads")),
  MODEL_CACHE_DIR: z.string().default(path.resolve(".model-cache")),
  ANSWER_MODEL: z.string().default("claude-opus-5-5"),
  ANSWER_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("low"),
  VISION_PAGE_CAP: z.coerce.number().int().min(0).default(40),
  VISION_CONCURRENCY: z.coerce.number().int().min(1).default(4),
  RELEVANCE_MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.55),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  WORKER_POLL_MS: z.coerce.number().int().default(1000),
});

export type Config = z.infer<typeof Schema>;

function load(): Config {
  const parsed = Schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${issues}`);
  }
  return parsed.data;
}

export const config: Config = load();
