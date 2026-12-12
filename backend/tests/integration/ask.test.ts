import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { admin, ask, createUser, drainWorker, resetDb } from "../helpers.js";

const policy = readFileSync(new URL("../fixtures/policy.md", import.meta.url));

describe("upload → process → ask (Story 1)", () => {
  beforeEach(resetDb);

  it("processes a Markdown upload into sectioned passages", async () => {
    const c = await createUser();
    const up = await c.upload("/documents", "policy.md", policy);
    expect(up.status).toBe(202);
    expect(up.body.document.status).toBe("processing");
    await drainWorker();
    const list = await c.get("/documents");
    expect(list.body.documents[0].status).toBe("ready");
    expect(list.body.documents[0].currentVersion.number).toBe(1);
    const { rows } = await admin.query<{ section_path: string; kind: string }>(
      "SELECT section_path, kind FROM passages ORDER BY ordinal",
    );
    expect(rows.some((r) => r.section_path === "Remote Work Policy › 2 Equipment" && r.kind === "table")).toBe(true);
    // The upload file is gone once processed (Principle VI).
    const v = await admin.query("SELECT temp_path FROM document_versions");
    expect(v.rows[0].temp_path).toBeNull();
  });

  it("streams meta, deltas and a done event with a live citation", async () => {
    const c = await createUser();
    const up = await c.upload("/documents", "policy.md", policy);
    await drainWorker();
    const r = await ask(c, "How quickly must lost devices be reported?");
    expect(r.res.status).toBe(200);
    expect(r.res.headers["content-type"]).toContain("text/event-stream");
    expect(r.events[0]!.event).toBe("meta");
    expect(r.events.some((e) => e.event === "delta")).toBe(true);
    expect(r.events.at(-1)!.event).toBe("done");
    const cit = r.message!.citations[0]!;
    expect(cit.state).toBe("live");
    const passage = await c.get(`/passages/${cit.passageId}`);
    expect(passage.status).toBe(200);
    expect(passage.body.passage.documentId).toBe(up.body.document.id);
    expect(passage.body.passage.content).toContain("24 hours");

    // The conversation keeps both turns in order.
    const conv = await c.get(`/conversations/${r.conversationId}`);
    expect(conv.body.messages.map((m: { role: string }) => m.role)).toEqual(["user", "assistant"]);
    expect(conv.body.conversation.title).toBe("How quickly must lost devices be reported?");
  });

  it("reports documents that are not ready yet", async () => {
    const c = await createUser();
    await c.upload("/documents", "policy.md", policy);
    await drainWorker();
    await c.upload("/documents", "other.md", "# Other\n\nSome other content about parking spaces.");
    const r = await ask(c, "How quickly must lost devices be reported?");
    const meta = r.events[0]!.data as { notReady: { name: string }[] };
    expect(meta.notReady.map((d) => d.name)).toEqual(["other"]);
  });
});
