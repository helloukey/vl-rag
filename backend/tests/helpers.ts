import { mkdir } from "node:fs/promises";
import pg from "pg";
import request from "supertest";
import type { Message, SseEvent } from "@vl/shared";
import { createApp } from "../src/api/app.js";
import { config } from "../src/config.js";
import { migrate } from "../src/db/migrate.js";
import { processNextVersion } from "../src/worker/loop.js";
import { fakeServices } from "./fakes.js";

export const services = fakeServices();
export const app = createApp(services);

const migratorUrl = process.env.DATABASE_URL_MIGRATOR!;
export const admin = new pg.Pool({ connectionString: migratorUrl, max: 2 });

let migrated = false;
/** Migrates once per file and wipes all data (as the table owner). */
export async function resetDb(): Promise<void> {
  if (!migrated) {
    await migrate({ migratorUrl, appPassword: process.env.APP_DB_PASSWORD! });
    migrated = true;
  }
  await admin.query("TRUNCATE users, sessions CASCADE");
  await mkdir(config.UPLOAD_TMP_DIR, { recursive: true });
  services.answerModel.calls = 0;
  services.answerModel.mode = "normal";
  services.answerModel.gate = null;
  services.transcriber.pages = [];
  services.overviewModel.fail = false;
}

export type Client = ReturnType<typeof makeClient>;

function makeClient(agent: ReturnType<typeof request.agent>) {
  const h = { "X-Requested-With": "fetch" };
  return {
    agent,
    get: (url: string) => agent.get(url),
    post: (url: string, body?: object) => agent.post(url).set(h).send(body ?? {}),
    del: (url: string, body?: object) => agent.delete(url).set(h).send(body ?? {}),
    upload: (url: string, filename: string, content: Buffer | string, fields: Record<string, string> = {}) => {
      let r = agent.post(url).set(h);
      for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
      return r.attach("file", typeof content === "string" ? Buffer.from(content) : content, filename);
    },
  };
}

let counter = 0;
export async function createUser(email?: string, password = "correct-horse-battery") {
  const agent = request.agent(app);
  const client = makeClient(agent);
  const addr = email ?? `user${Date.now()}${counter++}@example.com`;
  const res = await client.post("/auth/signup", { email: addr, password });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { ...client, user: res.body.user as { id: string; email: string }, password };
}

/** Runs the worker until no queued work remains. */
export async function drainWorker(max = 20): Promise<void> {
  for (let i = 0; i < max; i++) {
    if (!(await processNextVersion(services))) return;
  }
}

/** Uploads a document and processes it; returns the document id. */
export async function uploadReady(c: Client, filename: string, content: Buffer | string, fields = {}) {
  const res = await c.upload("/documents", filename, content, fields);
  if (res.status !== 202) throw new Error(`upload failed: ${res.status} ${JSON.stringify(res.body)}`);
  await drainWorker();
  return res.body.document.id as string;
}

export function parseSse(text: string): SseEvent[] {
  return text
    .split("\n\n")
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const event = /^event: (.+)$/m.exec(chunk)?.[1];
      const data = /^data: (.+)$/m.exec(chunk)?.[1];
      return { event, data: data ? JSON.parse(data) : null } as SseEvent;
    });
}

/** Creates a conversation (optionally scoped), asks, and returns parsed events + final message. */
export async function ask(c: Client, question: string, conversationId?: string) {
  let id = conversationId;
  if (!id) {
    const conv = await c.post("/conversations", {});
    id = conv.body.conversation.id as string;
  }
  const res = await c.post(`/conversations/${id}/messages`, { question });
  const events = res.status === 200 ? parseSse(res.text) : [];
  const done = events.find((e) => e.event === "done");
  return {
    res,
    conversationId: id,
    events,
    message: done ? (done.data as { message: Message }).message : null,
  };
}
