/** Structured content extracted from any supported format, before chunking. */
export type Block =
  | { type: "heading"; level: number; text: string; page: number | null }
  | { type: "paragraph"; text: string; page: number | null }
  | { type: "table"; rows: string[][]; page: number | null };

export type PassageSource = "text_layer" | "vision" | "docx" | "plain";

export function normalizeWhitespace(s: string): string {
  return s.replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ").trim();
}

/** Escape a cell for a Markdown table. */
function cell(s: string): string {
  return normalizeWhitespace(s).replace(/\|/g, "\\|").replace(/\n/g, " ");
}

export function tableToMarkdown(rows: string[][]): string {
  if (rows.length === 0) return "";
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => [...r, ...Array<string>(width - r.length).fill("")];
  const [header, ...body] = rows.map(pad);
  const lines = [
    `| ${header!.map(cell).join(" | ")} |`,
    `| ${header!.map(() => "---").join(" | ")} |`,
    ...body.map((r) => `| ${r.map(cell).join(" | ")} |`),
  ];
  return lines.join("\n");
}

const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function splitTableRow(line: string): string[] {
  const inner = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return inner.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, "|").trim());
}

/**
 * Markdown (and plain text) → blocks. Handles ATX headings, GFM tables, lists and
 * paragraphs. Used for .md/.txt uploads and for Claude's page transcriptions.
 */
export function parseMarkdown(text: string, page: number | null = null): Block[] {
  const blocks: Block[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];
  const flush = () => {
    const t = normalizeWhitespace(para.join(" "));
    if (t) blocks.push({ type: "paragraph", text: t, page });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      flush();
      const t = normalizeWhitespace(heading[2]!);
      if (t) blocks.push({ type: "heading", level: heading[1]!.length, text: t, page });
      continue;
    }
    if (TABLE_ROW.test(line) && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]!)) {
      flush();
      const rows: string[][] = [splitTableRow(line)];
      i += 2;
      while (i < lines.length && TABLE_ROW.test(lines[i]!)) {
        rows.push(splitTableRow(lines[i]!));
        i++;
      }
      i--;
      blocks.push({ type: "table", rows, page });
      continue;
    }
    if (line.trim() === "") {
      flush();
      continue;
    }
    // List items and short label lines start their own paragraph so structure survives.
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      flush();
      para.push(line.trim());
      continue;
    }
    para.push(line);
  }
  flush();
  return blocks;
}
