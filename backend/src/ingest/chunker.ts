import { tableToMarkdown, type Block, type PassageSource } from "./blocks.js";

/** ~4 characters per token; 450 tokens keeps chunks inside bge-small's 512-token window. */
export const MAX_CHUNK_TOKENS = 450;
const MAX_CHARS = MAX_CHUNK_TOKENS * 4;

export const estimateTokens = (s: string) => Math.ceil(s.length / 4);

export interface Chunk {
  kind: "text" | "table";
  sectionPath: string;
  pageStart: number | null;
  pageEnd: number | null;
  source: PassageSource;
  content: string;
}

export interface SourcedBlock {
  block: Block;
  source: PassageSource;
}

function splitLongText(text: string): string[] {
  if (text.length <= MAX_CHARS) return [text];
  const sentences = text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [text];
  const out: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if (s.length > MAX_CHARS) {
      if (cur) out.push(cur.trim());
      cur = "";
      for (let i = 0; i < s.length; i += MAX_CHARS) out.push(s.slice(i, i + MAX_CHARS).trim());
      continue;
    }
    if ((cur + s).length > MAX_CHARS) {
      out.push(cur.trim());
      cur = "";
    }
    cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean);
}

/** Split a table into row groups that each fit, repeating the header row in every group. */
export function splitTable(rows: string[][]): string[] {
  if (rows.length === 0) return [];
  const [header, ...body] = rows;
  if (body.length === 0) return [tableToMarkdown(rows)];
  const groups: string[] = [];
  let cur: string[][] = [];
  for (const row of body) {
    const candidate = tableToMarkdown([header!, ...cur, row]);
    if (cur.length > 0 && candidate.length > MAX_CHARS) {
      groups.push(tableToMarkdown([header!, ...cur]));
      cur = [];
    }
    cur.push(row);
  }
  if (cur.length) groups.push(tableToMarkdown([header!, ...cur]));
  return groups;
}

/**
 * Structure-aware chunking (research R5): text within a section is packed up to the
 * limit; headings start new chunks; tables are chunked on their own with headers repeated.
 */
export function chunkBlocks(input: SourcedBlock[]): Chunk[] {
  const chunks: Chunk[] = [];
  const headings: { level: number; text: string }[] = [];
  let buf: string[] = [];
  let bufPages: (number | null)[] = [];
  let bufSource: PassageSource = "plain";

  const sectionPath = () => headings.map((h) => h.text).join(" › ");
  const pageRange = (pages: (number | null)[]) => {
    const ps = pages.filter((p): p is number => p !== null);
    return ps.length ? { pageStart: Math.min(...ps), pageEnd: Math.max(...ps) } : { pageStart: null, pageEnd: null };
  };
  const flush = () => {
    const content = buf.join("\n\n").trim();
    if (content) chunks.push({ kind: "text", sectionPath: sectionPath(), source: bufSource, content, ...pageRange(bufPages) });
    buf = [];
    bufPages = [];
  };

  for (const { block, source } of input) {
    if (block.type === "heading") {
      flush();
      while (headings.length && headings[headings.length - 1]!.level >= block.level) headings.pop();
      headings.push({ level: block.level, text: block.text });
      continue;
    }
    if (block.type === "table") {
      flush();
      for (const md of splitTable(block.rows)) {
        chunks.push({ kind: "table", sectionPath: sectionPath(), source, content: md, ...pageRange([block.page]) });
      }
      continue;
    }
    for (const piece of splitLongText(block.text)) {
      const size = buf.reduce((n, s) => n + s.length + 2, 0);
      if (buf.length && (size + piece.length > MAX_CHARS || bufSource !== source)) flush();
      bufSource = source;
      buf.push(piece);
      bufPages.push(block.page);
    }
  }
  flush();
  return chunks;
}

/** Text given to the embedder: document and section context, then the content (research R5). */
export function embeddingText(documentName: string, chunk: Chunk): string {
  const ctx = [documentName, chunk.sectionPath].filter(Boolean).join(" › ");
  return `${ctx}\n${chunk.content}`;
}
