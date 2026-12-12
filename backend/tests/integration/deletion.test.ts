import { existsSync } from "node:fs";
import { utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { config } from "../../src/config.js";
import { processNextVersion, sweepOrphanUploads } from "../../src/worker/loop.js";
import { admin, ask, createUser, drainWorker, resetDb, services, uploadReady } from "../helpers.js";

const DOC = "# Memo\n\nThe warehouse door code is KESTREL-4471.";

async function rowsFor(table: string, where = "true", params: unknown[] = []) {
  return (await admin.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, params)).rows[0].n as number;
}

describe("deletion (Principle VI, Story 4)", () => {
  beforeEach(resetDb);

  it("deletes a document and everything derived from it, and redacts answers that used it", async () => {
    const c = await createUser();
    const docId = await uploadReady(c, "memo.md", DOC);
    const r = await ask(c, "What is the warehouse door code KESTREL?");
    expect(r.message!.status).toBe("complete");

    expect((await c.del(`/documents/${docId}`)).status).toBe(204);
    expect((await c.get("/documents")).body.documents).toEqual([]);
    expect(await rowsFor("documents")).toBe(0);
    expect(await rowsFor("document_versions")).toBe(0);
    expect(await rowsFor("passages")).toBe(0);
    expect(await rowsFor("passages", "content LIKE '%KESTREL%'")).toBe(0);
    expect(await rowsFor("messages", "content LIKE '%KESTREL%' AND role = 'assistant'")).toBe(0);

    const conv = await c.get(`/conversations/${r.conversationId}`);
    const answer = conv.body.messages[1];
    expect(answer.status).toBe("redacted");
    expect(answer.content).toBe("");
    expect(answer.citations).toEqual([]);
  });

  it("deleting a document while it is processing leaves nothing behind", async () => {
    const c = await createUser();
    const up = await c.upload("/documents", "memo.md", DOC);
    const temp = (await admin.query("SELECT temp_path FROM document_versions")).rows[0].temp_path as string;
    expect(existsSync(temp)).toBe(true);
    expect((await c.del(`/documents/${up.body.document.id}`)).status).toBe(204);
    expect(existsSync(temp)).toBe(false);
    await drainWorker();
    expect(await rowsFor("passages")).toBe(0);
  });

  it("a document deleted between claim and activation is not activated", async () => {
    const c = await createUser();
    const up = await c.upload("/documents", "memo.md", DOC);
    // Delete the row underneath the worker by wrapping the transcriber-free path:
    // claim happens inside processNextVersion, so delete right after upload via a racing call.
    const race = processNextVersion(services);
    await c.del(`/documents/${up.body.document.id}`);
    await race;
    expect(await rowsFor("passages")).toBe(0);
    expect(await rowsFor("documents")).toBe(0);
  });

  it("an answer whose source is deleted mid-stream is stored redacted", async () => {
    const c = await createUser();
    const docId = await uploadReady(c, "memo.md", DOC);
    let release!: () => void;
    services.answerModel.gate = new Promise<void>((r) => (release = r));
    const pending = ask(c, "What is the warehouse door code KESTREL?");
    // Wait until the model has started streaming, then delete the source.
    while (services.answerModel.calls === 0) await new Promise((r) => setTimeout(r, 5));
    await c.del(`/documents/${docId}`);
    release();
    const r = await pending;
    expect(r.message!.status).toBe("redacted");
    expect(r.message!.citations).toEqual([]);
    expect(await rowsFor("messages", "content LIKE '%KESTREL%' AND role = 'assistant'")).toBe(0);
  });

  it("deletes a conversation with its messages and citations", async () => {
    const c = await createUser();
    await uploadReady(c, "memo.md", DOC);
    const r = await ask(c, "What is the warehouse door code KESTREL?");
    expect((await c.del(`/conversations/${r.conversationId}`)).status).toBe(204);
    expect(await rowsFor("conversations")).toBe(0);
    expect(await rowsFor("messages")).toBe(0);
    expect(await rowsFor("citations")).toBe(0);
    expect((await c.get(`/conversations/${r.conversationId}`)).status).toBe(404);
  });

  it("deletes the whole account, including pending upload files", async () => {
    const c = await createUser("leaver@example.com", "leaver-password-1");
    await uploadReady(c, "memo.md", DOC);
    await ask(c, "What is the warehouse door code KESTREL?");
    await c.upload("/documents", "pending.md", "# Pending\n\nNot processed yet.");
    const temp = (await admin.query("SELECT temp_path FROM document_versions WHERE temp_path IS NOT NULL")).rows[0]
      .temp_path as string;

    expect((await c.del("/account", { password: "wrong-password-1" })).status).toBe(401);
    expect((await c.del("/account", { password: "leaver-password-1" })).status).toBe(204);

    for (const t of ["users", "sessions", "documents", "document_versions", "passages", "conversations", "messages", "citations"]) {
      expect(await rowsFor(t)).toBe(0);
    }
    expect(existsSync(temp)).toBe(false);
    expect((await c.get("/documents")).status).toBe(401);
    const login = await c.post("/auth/login", { email: "leaver@example.com", password: "leaver-password-1" });
    expect(login.status).toBe(401);
  });

  it("sweeps orphaned upload files that no version references", async () => {
    const orphan = path.join(config.UPLOAD_TMP_DIR, "orphan-test.upload");
    await writeFile(orphan, "leftover");
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await utimes(orphan, old, old);
    const c = await createUser();
    await c.upload("/documents", "pending.md", "# Pending\n\nStill queued.");
    const live = (await admin.query("SELECT temp_path FROM document_versions")).rows[0].temp_path as string;
    await utimes(live, old, old);
    await sweepOrphanUploads();
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(live)).toBe(true);
  });
});
