import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations");

/**
 * Applies SQL migrations in order as the migrator (table owner) and makes sure the
 * restricted application role exists with the configured password.
 */
export async function migrate(opts: { migratorUrl: string; appPassword: string }): Promise<string[]> {
  const client = new pg.Client({ connectionString: opts.migratorUrl });
  await client.connect();
  const applied: string[] = [];
  try {
    // app_user: login, no superuser, no BYPASSRLS, does not own any table.
    await client.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
        CREATE ROLE app_user LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
      END IF; END $$;`);
    await client.query(`ALTER ROLE app_user WITH PASSWORD ${client.escapeLiteral(opts.appPassword)}`);

    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set(
      (await client.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name),
    );
    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations(name) VALUES ($1)", [file]);
        await client.query("COMMIT");
        applied.push(file);
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      }
    }
  } finally {
    await client.end();
  }
  return applied;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const migratorUrl = process.env.DATABASE_URL_MIGRATOR;
  const appPassword = process.env.APP_DB_PASSWORD;
  if (!migratorUrl || !appPassword) {
    console.error("DATABASE_URL_MIGRATOR and APP_DB_PASSWORD are required");
    process.exit(1);
  }
  migrate({ migratorUrl, appPassword })
    .then((applied) => {
      console.log(applied.length ? `Applied migrations: ${applied.join(", ")}` : "Database up to date");
    })
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
