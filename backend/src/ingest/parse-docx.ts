import mammoth from "mammoth";
import { normalizeWhitespace, type Block } from "./blocks.js";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " };

function decode(s: string): string {
  return s
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+|#39);/gi, (m, e: string) => {
      if (ENTITIES[e]) return ENTITIES[e]!;
      if (e.startsWith("#x")) return String.fromCodePoint(parseInt(e.slice(2), 16));
      if (e.startsWith("#")) return String.fromCodePoint(parseInt(e.slice(1), 10));
      return m;
    });
}

const stripTags = (html: string) => normalizeWhitespace(decode(html.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " ")));

/** DOCX → HTML (mammoth) → blocks. Headings, paragraphs, list items and tables with header rows. */
export async function parseDocx(buffer: Buffer): Promise<Block[]> {
  const { value: html } = await mammoth.convertToHtml({ buffer });
  const blocks: Block[] = [];
  const re = /<(h[1-6]|p|table|ul|ol)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const tag = m[1]!.toLowerCase();
    const inner = m[2]!;
    if (tag.startsWith("h")) {
      const text = stripTags(inner);
      if (text) blocks.push({ type: "heading", level: Number(tag[1]), text, page: null });
    } else if (tag === "p") {
      const text = stripTags(inner);
      if (text) blocks.push({ type: "paragraph", text, page: null });
    } else if (tag === "ul" || tag === "ol") {
      const items = [...inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((x) => stripTags(x[1]!)).filter(Boolean);
      items.forEach((item, i) => blocks.push({ type: "paragraph", text: tag === "ol" ? `${i + 1}. ${item}` : `- ${item}`, page: null }));
    } else if (tag === "table") {
      const rows = [...inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) =>
        [...r[1]!.matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => stripTags(c[1]!)),
      );
      const nonEmpty = rows.filter((r) => r.some(Boolean));
      if (nonEmpty.length) blocks.push({ type: "table", rows: nonEmpty, page: null });
    }
  }
  return blocks;
}
