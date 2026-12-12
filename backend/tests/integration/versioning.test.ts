import { beforeEach, describe, expect, it } from "vitest";
import { admin, ask, createUser, drainWorker, resetDb, uploadReady } from "../helpers.js";

const V1 = "# Supplier contract\n\n## Termination\n\nThe notice period for termination is 30 days.";
const V2 = "# Supplier contract\n\n## Termination\n\nThe notice period for termination is 60 days.";
const CORRUPT_PDF = Buffer.from("%PDF-1.7\n%âãÏÓ\n1 0 obj << /Type /Catalog >> this is not a real pdf");

describe("versions (Principle III, Story 3)", () => {
  beforeEach(resetDb);

  it("answers only from the current version, switching atomically when v2 is ready", async () => {
    const c = await createUser();
    const docId = await uploadReady(c, "contract.md", V1);
    const first = await ask(c, "What is the notice period for termination?");
    expect(first.message!.content).toContain("30 days");
    expect(first.message!.citations[0]!.versionNumber).toBe(1);

    // v2 uploaded but not processed: v1 keeps answering.
    const up = await c.upload(`/documents/${docId}/versions`, "contract-v2.md", V2);
    expect(up.status).toBe(202);
    expect(up.body.document.status).toBe("ready_new_version_processing");
    const during = await ask(c, "What is the notice period for termination?", first.conversationId);
    expect(during.message!.content).toContain("30 days");

    await drainWorker();
    const after = await ask(c, "What is the notice period for termination?");
    expect(after.message!.content).toContain("60 days");
    expect(after.message!.content).not.toContain("30 days");
    expect(after.message!.citations.every((x) => x.versionNumber === 2)).toBe(true);

    // v1 and everything derived from it are gone.
    const v1Rows = await admin.query(
      "SELECT count(*)::int AS n FROM document_versions WHERE document_id = $1 AND version_number = 1",
      [docId],
    );
    expect(v1Rows.rows[0].n).toBe(0);
    const old = await admin.query("SELECT count(*)::int AS n FROM passages WHERE content LIKE '%30 days%'");
    expect(old.rows[0].n).toBe(0);

    // Earlier answers now show a superseded source, with no text.
    const conv = await c.get(`/conversations/${first.conversationId}`);
    const cit = conv.body.messages[1].citations[0];
    expect(cit.state).toBe("superseded");
    expect(cit.versionNumber).toBe(1);
    expect(cit.passageId).toBeNull();
    expect(cit.documentName).toBeNull();
    expect((await c.get(`/passages/${first.message!.citations[0]!.passageId}`)).status).toBe(404);

    const doc = await c.get(`/documents/${docId}`);
    expect(doc.body.document.status).toBe("ready");
    expect(doc.body.document.currentVersion.number).toBe(2);
  });

  it("keeps the current version when a new version fails", async () => {
    const c = await createUser();
    const docId = await uploadReady(c, "contract.md", V2);
    const up = await c.upload(`/documents/${docId}/versions`, "contract.pdf", CORRUPT_PDF);
    expect(up.status).toBe(202);
    await drainWorker();
    const doc = await c.get(`/documents/${docId}`);
    expect(doc.body.document.status).toBe("ready_new_version_failed");
    expect(doc.body.document.currentVersion.number).toBe(1);
    expect(doc.body.document.pendingVersion).toMatchObject({ number: 2, status: "failed", errorCode: "unreadable_file" });
    const r = await ask(c, "What is the notice period for termination?");
    expect(r.message!.content).toContain("60 days");
    // The failed upload's file is gone too.
    const temps = await admin.query("SELECT count(*)::int AS n FROM document_versions WHERE temp_path IS NOT NULL");
    expect(temps.rows[0].n).toBe(0);
  });

  it("allows only one pending version at a time", async () => {
    const c = await createUser();
    const docId = await uploadReady(c, "contract.md", V1);
    expect((await c.upload(`/documents/${docId}/versions`, "a.md", V2)).status).toBe(202);
    const second = await c.upload(`/documents/${docId}/versions`, "b.md", V2);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("version_pending");
  });

  it("asks before creating a second document with the same name (FR-023)", async () => {
    const c = await createUser();
    const docId = await uploadReady(c, "contract.md", V1);
    const dup = await c.upload("/documents", "Contract.md", V2);
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatchObject({ code: "name_exists", documentId: docId });
    const separate = await c.upload("/documents", "contract.md", V2, { asNewDocument: "true" });
    expect(separate.status).toBe(202);
    expect(separate.body.document.id).not.toBe(docId);
    // The rejected upload left no file behind.
    await drainWorker();
    const temps = await admin.query("SELECT count(*)::int AS n FROM document_versions WHERE temp_path IS NOT NULL");
    expect(temps.rows[0].n).toBe(0);
  });
});
