import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { NOT_FOUND_TEXT } from "@vl/shared";
import { ask, createUser, resetDb, services, uploadReady } from "../helpers.js";

const policy = readFileSync(new URL("../fixtures/policy.md", import.meta.url));

describe("grounding (Principle I)", () => {
  beforeEach(resetDb);

  it("returns not_found without calling the model when nothing relevant is retrieved", async () => {
    const c = await createUser();
    await uploadReady(c, "policy.md", policy);
    const r = await ask(c, "zebra migration astronomy telescope");
    expect(r.message?.status).toBe("not_found");
    expect(r.message?.content).toBe(NOT_FOUND_TEXT);
    expect(r.message?.citations).toEqual([]);
    expect(services.answerModel.calls).toBe(0);
  });

  it("converts an uncited model answer into not_found", async () => {
    const c = await createUser();
    await uploadReady(c, "policy.md", policy);
    services.answerModel.mode = "uncited";
    const r = await ask(c, "What is the internet stipend allowance?");
    expect(services.answerModel.calls).toBe(1);
    expect(r.message?.status).toBe("not_found");
    expect(r.message?.content).toBe(NOT_FOUND_TEXT);
  });

  it("stores cited answers whose citations all point at retrieved passages", async () => {
    const c = await createUser();
    await uploadReady(c, "policy.md", policy);
    const r = await ask(c, "What is the internet stipend allowance?");
    expect(r.message?.status).toBe("complete");
    const supplied = new Set(services.answerModel.lastPassages.map((p) => p.id));
    expect(r.message!.citations.length).toBeGreaterThan(0);
    for (const cit of r.message!.citations) {
      expect(cit.state).toBe("live");
      expect(supplied.has(cit.passageId!)).toBe(true);
      expect(cit.documentName).toBe("policy");
      expect(cit.versionNumber).toBe(1);
    }
  });

  it("tells the user to upload first when no document is ready", async () => {
    const c = await createUser();
    const conv = await c.post("/conversations", {});
    const res = await c.post(`/conversations/${conv.body.conversation.id}/messages`, { question: "anything?" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("no_ready_documents");
  });
});
