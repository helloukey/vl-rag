import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { withUser } from "../../src/db/index.js";
import { ask, createUser, drainWorker, resetDb, services, uploadReady, type Client } from "../helpers.js";

const policy = readFileSync(new URL("../fixtures/policy.md", import.meta.url));
const SECRET = "# Alpha project\n\nThe launch codename is PELICANORANGE and the budget is 913000 EUR.";

describe("isolation between users (Principle II, SC-004)", () => {
  let a: Awaited<ReturnType<typeof createUser>>;
  let b: Awaited<ReturnType<typeof createUser>>;
  let docA: string;
  let passageA: string;
  let convA: string;

  beforeEach(async () => {
    await resetDb();
    a = await createUser();
    b = await createUser();
    docA = await uploadReady(a, "alpha.md", SECRET);
    await uploadReady(b, "policy.md", policy);
    const r = await ask(a, "What is the launch codename PELICANORANGE budget?");
    expect(r.message?.status).toBe("complete");
    passageA = r.message!.citations[0]!.passageId!;
    convA = r.conversationId;
  });

  const expect404 = async (p: Promise<{ status: number; body: { error?: { code: string } } }>) => {
    const res = await p;
    expect(res.status).toBe(404);
    expect(res.body.error?.code).toBe("not_found");
  };

  it("B never retrieves A's content when asking about it", async () => {
    services.answerModel.lastPassages = [];
    const r = await ask(b, "What is the launch codename PELICANORANGE budget?");
    expect(r.message?.status).toBe("not_found");
    expect(JSON.stringify(r.events)).not.toContain("PELICANORANGE");
    expect(services.answerModel.lastPassages.every((p) => !p.content.includes("PELICANORANGE"))).toBe(true);
  });

  it("B gets 404 for every A resource, indistinguishable from missing ids", async () => {
    const missing = "00000000-0000-4000-8000-000000000000";
    await expect404(b.get(`/documents/${docA}`));
    await expect404(b.get(`/passages/${passageA}`));
    await expect404(b.get(`/conversations/${convA}`));
    await expect404(b.post(`/conversations/${convA}/messages`, { question: "budget?" }));
    await expect404(b.upload(`/documents/${docA}/versions`, "alpha.md", "# hijack\n\nnew text"));
    await expect404(b.del(`/documents/${docA}`));
    await expect404(b.del(`/conversations/${convA}`));
    const missingRes = await b.get(`/documents/${missing}`);
    const foreignRes = await b.get(`/documents/${docA}`);
    expect(foreignRes.body).toEqual(missingRes.body);
  });

  it("B's lists contain only B's items", async () => {
    const docs = await b.get("/documents");
    expect(docs.body.documents.map((d: { name: string }) => d.name)).toEqual(["policy"]);
    const convs = await b.get("/conversations");
    expect(convs.body.conversations).toEqual([]);
  });

  it("B cannot scope a conversation to A's documents", async () => {
    const res = await b.post("/conversations", { documentScope: [docA] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_input");
  });

  it("A's data is intact after B's attempts", async () => {
    await b.del(`/documents/${docA}`);
    expect((await a.get(`/documents/${docA}`)).status).toBe(200);
    expect((await a.get(`/passages/${passageA}`)).status).toBe(200);
  });

  it("a job running in A's scope cannot read or write B's rows", async () => {
    const docsB = await b.get("/documents");
    const docB = docsB.body.documents[0].id as string;
    const seen = await withUser(a.user.id, async (tx) => {
      const r = await tx.query("SELECT id FROM documents WHERE id = $1", [docB]);
      const u = await tx.query("UPDATE documents SET name = 'pwned' WHERE id = $1", [docB]);
      return { rows: r.rowCount, updated: u.rowCount };
    });
    expect(seen).toEqual({ rows: 0, updated: 0 });
    await expect(
      withUser(a.user.id, (tx) =>
        tx.query("INSERT INTO conversations (owner_id) VALUES ($1)", [b.user.id]),
      ),
    ).rejects.toThrow(/row-level security/);
  });
});

describe("unauthenticated access", () => {
  let c: Client;
  beforeEach(async () => {
    await resetDb();
    c = await createUser();
    await uploadReady(c, "policy.md", policy);
    await drainWorker();
  });

  it("signed-out sessions cannot reach data", async () => {
    await c.post("/auth/logout");
    expect((await c.get("/documents")).status).toBe(401);
    expect((await c.get("/conversations")).status).toBe(401);
  });
});
