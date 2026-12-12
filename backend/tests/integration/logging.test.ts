import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../../src/logger.js";
import { ask, createUser, resetDb, uploadReady } from "../helpers.js";

/** FR-007: document text and questions never reach logs. */
describe("log hygiene", () => {
  let output = "";
  beforeEach(async () => {
    await resetDb();
    output = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      output += chunk.toString();
      return true;
    });
    logger.level = "trace";
  });
  afterEach(() => {
    logger.level = "silent";
    vi.restoreAllMocks();
  });

  it("logs requests and processing without any content", async () => {
    const c = await createUser("logcheck@example.com", "a-secret-password-77");
    await uploadReady(c, "zanzibar.md", "# Notes\n\nThe vault code is QUOKKAMARMALADE.");
    await ask(c, "What is the vault code QUOKKAMARMALADE?");
    // Something was logged...
    expect(output).toContain("version processed");
    expect(output).toContain('"statusCode"');
    // ...but none of the content.
    for (const secret of ["QUOKKAMARMALADE", "vault code", "a-secret-password-77", "logcheck@example.com", "zanzibar"]) {
      expect(output).not.toContain(secret);
    }
  });
});
