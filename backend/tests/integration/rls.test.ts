import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ask, createUser, resetDb, uploadReady } from "../helpers.js";

/**
 * Defence in depth: even raw SQL without owner filters, run as the application role,
 * cannot see another user's rows.
 */
describe("row-level security as app_user", () => {
  const app = new pg.Client({ connectionString: process.env.DATABASE_URL });
  let aId: string;
  let bId: string;

  beforeAll(async () => {
    await resetDb();
    const a = await createUser();
    const b = await createUser();
    aId = a.user.id;
    bId = b.user.id;
    await uploadReady(a, "policy.md", readFileSync(new URL("../fixtures/policy.md", import.meta.url)));
    await ask(a, "What is the internet stipend?");
    await app.connect();
  });
  afterAll(() => app.end());

  const countAll = async () => {
    const tables = ["documents", "document_versions", "passages", "conversations", "messages", "citations"];
    const out: Record<string, number> = {};
    for (const t of tables) out[t] = Number((await app.query(`SELECT count(*) FROM ${t}`)).rows[0].count);
    return out;
  };

  it("sees nothing when no user is set", async () => {
    const counts = await countAll();
    expect(Object.values(counts).every((n) => n === 0)).toBe(true);
  });

  it("sees nothing of A when scoped to B", async () => {
    await app.query("BEGIN");
    await app.query("SELECT set_config('app.user_id', $1, true)", [bId]);
    const counts = await countAll();
    await app.query("ROLLBACK");
    expect(Object.values(counts).every((n) => n === 0)).toBe(true);
  });

  it("sees A's rows only when scoped to A", async () => {
    await app.query("BEGIN");
    await app.query("SELECT set_config('app.user_id', $1, true)", [aId]);
    const counts = await countAll();
    await app.query("ROLLBACK");
    expect(counts.documents).toBe(1);
    expect(counts.passages).toBeGreaterThan(0);
    expect(counts.citations).toBeGreaterThan(0);
  });

  it("cannot bypass RLS or read table definitions it does not own", async () => {
    const role = await app.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user");
    expect(role.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
    await expect(app.query("ALTER TABLE passages DISABLE ROW LEVEL SECURITY")).rejects.toThrow(/owner/);
  });
});
