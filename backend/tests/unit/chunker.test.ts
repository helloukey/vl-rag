import { describe, expect, it } from "vitest";
import { parseMarkdown } from "../../src/ingest/blocks.js";
import { MAX_CHUNK_TOKENS, chunkBlocks, estimateTokens, splitTable } from "../../src/ingest/chunker.js";
import { rrf, retrievalQuery } from "../../src/rag/retrieve.js";

const plain = (md: string) => chunkBlocks(parseMarkdown(md).map((block) => ({ block, source: "plain" as const })));

describe("chunker", () => {
  it("keeps chunks under the token limit", () => {
    const long = Array.from({ length: 400 }, (_, i) => `Sentence number ${i} talks about clause ${i}.`).join(" ");
    const chunks = plain(`# Title\n\n${long}`);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(estimateTokens(c.content)).toBeLessThanOrEqual(MAX_CHUNK_TOKENS);
  });

  it("starts a new chunk at each heading and records the section path", () => {
    const chunks = plain("# Contract\n\n## 4 Termination\n\nNotice is 30 days.\n\n## 5 Fees\n\nFees are 10 EUR.");
    expect(chunks.map((c) => c.sectionPath)).toEqual(["Contract › 4 Termination", "Contract › 5 Fees"]);
    expect(chunks[0]!.content).not.toContain("Fees");
  });

  it("repeats the header row in every table chunk", () => {
    const header = ["Region", "Q1 revenue", "Q2 revenue"];
    const rows = [header, ...Array.from({ length: 200 }, (_, i) => [`Region ${i}`, `${i * 10} EUR`, `${i * 11} EUR`])];
    const parts = splitTable(rows);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) {
      expect(p.split("\n")[0]).toBe("| Region | Q1 revenue | Q2 revenue |");
      expect(estimateTokens(p)).toBeLessThanOrEqual(MAX_CHUNK_TOKENS);
    }
    const total = parts.reduce((n, p) => n + p.split("\n").length - 2, 0);
    expect(total).toBe(200);
  });

  it("parses GFM tables into table chunks", () => {
    const chunks = plain("## Fees\n\n| Item | Amount |\n| --- | --- |\n| Setup | 100 |\n| Monthly | 20 |");
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.kind).toBe("table");
    expect(chunks[0]!.content).toContain("| Setup | 100 |");
  });
});

describe("retrieval helpers", () => {
  it("fuses rankings with RRF", () => {
    expect(rrf([["a", "b", "c"], ["c", "a"]])).toEqual(["a", "c", "b"]);
  });

  it("borrows the previous question for short follow-ups", () => {
    expect(retrievalQuery("and for contractors?", "What is the notice period?")).toBe(
      "What is the notice period?\nand for contractors?",
    );
    const long = "What exactly is the notice period for terminating the supplier agreement early in the first year?";
    expect(retrievalQuery(long, "previous")).toBe(long);
  });
});
