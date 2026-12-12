import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { admin, ask, createUser, drainWorker, resetDb, services } from "../helpers.js";
import { docx, manyPagesPdf, textPdf, zipNamedPdf } from "../pdf-fixtures.js";

const PROSE = [
  "Annual report 2025. This report describes operations of the regional water utility.",
  "Customer satisfaction improved compared with the previous year across all regions.",
];
const TABLE = [
  ["Region", "Revenue", "Customers"],
  ["North", "12.4 M EUR", "41,200"],
  ["South", "9.8 M EUR", "33,950"],
  ["East", "7.1 M EUR", "21,400"],
];

async function versionRow() {
  return (await admin.query("SELECT status, error_code, warnings, page_count FROM document_versions")).rows[0];
}

describe("ingestion of real-world files (Principle IV, Story 5)", () => {
  beforeEach(resetDb);

  it("reads a text PDF locally and sends table and scanned pages to the transcriber", async () => {
    const c = await createUser();
    const pdf = await textPdf([{ lines: PROSE }, { lines: ["Results by region"], table: TABLE }, { blank: true }]);
    expect((await c.upload("/documents", "report.pdf", pdf)).status).toBe(202);
    await drainWorker();
    expect(services.transcriber.pages.sort()).toEqual([2, 3]);
    const v = await versionRow();
    expect(v.status).toBe("ready");
    expect(v.page_count).toBe(3);
    const passages = (
      await admin.query<{ source: string; page_start: number; kind: string; content: string }>(
        "SELECT source, page_start, kind, content FROM passages ORDER BY ordinal",
      )
    ).rows;
    expect(passages.some((p) => p.source === "text_layer" && p.page_start === 1 && p.content.includes("water utility"))).toBe(true);
    const vision = passages.filter((p) => p.source === "vision");
    expect(vision.map((p) => p.page_start).sort()).toEqual([2, 3]);
    expect(vision.some((p) => p.kind === "table" && p.content.startsWith("| Item | Amount |"))).toBe(true);

    // A cited answer points at the page the table came from.
    const r = await ask(c, "What is the widget fee amount?");
    expect(r.message!.status).toBe("complete");
    expect(r.message!.citations[0]!.pageStart).toBe(2);
  });

  it("reconstructs tables from the text layer when the vision cap is reached", async () => {
    const c = await createUser();
    // VISION_PAGE_CAP is 2 in tests: three table pages → one falls back to local parsing.
    const pdf = await textPdf([
      { table: TABLE },
      { table: TABLE },
      { lines: ["Third table page"], table: TABLE },
    ]);
    await c.upload("/documents", "tables.pdf", pdf);
    await drainWorker();
    const v = await versionRow();
    expect(v.status).toBe("ready");
    expect(v.warnings.vision_cap_reached).toBe(true);
    const local = (
      await admin.query<{ kind: string; content: string }>(
        "SELECT kind, content FROM passages WHERE source = 'text_layer' AND page_start = 3",
      )
    ).rows;
    const table = local.find((p) => p.kind === "table");
    expect(table?.content.split("\n")[0]).toBe("| Region | Revenue | Customers |");
    expect(table?.content).toContain("| South | 9.8 M EUR | 33,950 |");
  });

  it("reports pages that stay unreadable", async () => {
    const c = await createUser();
    services.transcriber.transcribe = async () => {
      throw new Error("vision down");
    };
    try {
      const pdf = await textPdf([{ lines: PROSE }, { blank: true }]);
      await c.upload("/documents", "partly-scanned.pdf", pdf);
      await drainWorker();
      const v = await versionRow();
      expect(v.status).toBe("ready");
      expect(v.warnings.unreadable_pages).toEqual([2]);
      expect(v.warnings.vision_failed_pages).toEqual([2]);
      const list = await c.get("/documents");
      expect(list.body.documents[0].currentVersion.warnings.unreadable_pages).toEqual([2]);
    } finally {
      delete (services.transcriber as { transcribe?: unknown }).transcribe;
    }
  });

  it("fails a PDF with no readable text at all", async () => {
    const c = await createUser();
    services.transcriber.transcribe = async () => "";
    try {
      await c.upload("/documents", "scan.pdf", await textPdf([{ blank: true }]));
      await drainWorker();
      const v = await versionRow();
      expect(v.status).toBe("failed");
      expect(v.error_code).toBe("no_text");
      const list = await c.get("/documents");
      expect(list.body.documents[0].status).toBe("failed");
    } finally {
      delete (services.transcriber as { transcribe?: unknown }).transcribe;
    }
  });

  it("marks password-protected PDFs as failed with a reason", async () => {
    const c = await createUser();
    const pdf = readFileSync(new URL("../fixtures/encrypted.pdf", import.meta.url));
    expect((await c.upload("/documents", "locked.pdf", pdf)).status).toBe(202);
    await drainWorker();
    const v = await versionRow();
    expect(v.status).toBe("failed");
    expect(v.error_code).toBe("encrypted");
  });

  it("reads Word documents with headings and tables", async () => {
    const c = await createUser();
    const file = await docx("Leave policy", "Employees receive 28 days of annual leave.", [
      ["Years of service", "Extra days"],
      ["5", "2"],
      ["10", "4"],
    ]);
    await c.upload("/documents", "leave.docx", file);
    await drainWorker();
    const rows = (
      await admin.query<{ kind: string; section_path: string; source: string; content: string }>(
        "SELECT kind, section_path, source, content FROM passages ORDER BY ordinal",
      )
    ).rows;
    expect(rows.every((r) => r.source === "docx" && r.section_path === "Leave policy")).toBe(true);
    expect(rows.some((r) => r.kind === "table" && r.content.includes("| Years of service | Extra days |"))).toBe(true);
    const r = await ask(c, "How many days of annual leave do employees receive?");
    expect(r.message!.citations[0]!.sectionPath).toBe("Leave policy");
  });

  it("rejects unusable uploads with specific reasons", async () => {
    const c = await createUser();
    const fake = await c.upload("/documents", "report.pdf", await zipNamedPdf());
    expect(fake.status).toBe(400);
    expect(fake.body.error.code).toBe("unsupported_type");

    const exe = await c.upload("/documents", "tool.exe", Buffer.from("MZ\x90\x00binary"));
    expect(exe.body.error.code).toBe("unsupported_type");

    const binText = await c.upload("/documents", "notes.txt", Buffer.from([0x00, 0x01, 0x02, 0xff]));
    expect(binText.body.error.code).toBe("unsupported_type");

    const empty = await c.upload("/documents", "empty.txt", Buffer.alloc(0));
    expect(empty.status).toBe(400);
    expect(empty.body.error.code).toBe("empty_file");

    const big = await c.upload("/documents", "big.txt", Buffer.alloc(25 * 1024 * 1024 + 1, "a"));
    expect(big.status).toBe(413);
    expect(big.body.error.code).toBe("too_large");

    const long = await c.upload("/documents", "long.pdf", await manyPagesPdf(501));
    expect(long.status).toBe(400);
    expect(long.body.error.code).toBe("too_many_pages");

    // Nothing was stored and no upload files remain.
    expect((await c.get("/documents")).body.documents).toEqual([]);
    const temps = await admin.query("SELECT count(*)::int AS n FROM document_versions");
    expect(temps.rows[0].n).toBe(0);
  });
});
