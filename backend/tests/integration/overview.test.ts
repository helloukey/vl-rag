import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { createUser, drainWorker, resetDb, services, uploadReady } from "../helpers.js";

const policy = readFileSync(new URL("../fixtures/policy.md", import.meta.url));

describe("document overview (Story 6)", () => {
  beforeEach(async () => {
    await resetDb();
    services.overviewModel.fail = false;
    services.overviewModel.lastInput = null;
  });

  it("adds a summary, topics and suggested questions once the document is ready", async () => {
    const c = await createUser();
    const id = await uploadReady(c, "policy.md", policy);
    const res = await c.get(`/documents/${id}`);
    expect(res.status).toBe(200);
    expect(res.body.document.status).toBe("ready");
    const o = res.body.overview;
    expect(o.summary).toContain("policy");
    expect(o.topics.length).toBeGreaterThan(0);
    expect(o.suggestedQuestions.length).toBeGreaterThanOrEqual(3);
    expect(o.suggestedQuestions.length).toBeLessThanOrEqual(5);
  });

  it("builds the overview only from this document's own passages", async () => {
    const other = await createUser();
    await uploadReady(other, "secret.md", "# Secret\n\nThe launch code is AURORA-77.");
    const c = await createUser();
    await uploadReady(c, "policy.md", policy);
    const input = services.overviewModel.lastInput!;
    expect(input.documentName).toBe("policy");
    expect(input.excerpts.length).toBeGreaterThan(0);
    expect(input.excerpts.length).toBeLessThanOrEqual(12);
    expect(JSON.stringify(input)).not.toContain("AURORA-77");
  });

  it("leaves the document ready with no overview when generation fails", async () => {
    services.overviewModel.fail = true;
    const c = await createUser();
    const id = await uploadReady(c, "policy.md", policy);
    const res = await c.get(`/documents/${id}`);
    expect(res.body.document.status).toBe("ready");
    expect(res.body.overview).toBeNull();
  });

  it("does not serve an old version's overview after a new version replaces it", async () => {
    const c = await createUser();
    const id = await uploadReady(c, "policy.md", policy);
    services.overviewModel.fail = true;
    const up = await c.upload(`/documents/${id}/versions`, "policy.md", "# Policy v2\n\nNotice period is 90 days.");
    expect(up.status).toBe(202);
    await drainWorker();
    const res = await c.get(`/documents/${id}`);
    expect(res.body.document.currentVersion.number).toBe(2);
    expect(res.body.overview).toBeNull();
  });
});
