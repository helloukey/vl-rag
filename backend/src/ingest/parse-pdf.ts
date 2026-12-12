import { getDocument, type PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { TextItem } from "pdfjs-dist/types/src/display/api.js";
import { normalizeWhitespace, type Block } from "./blocks.js";

export class PdfEncryptedError extends Error {}
export class PdfUnreadableError extends Error {}

export interface PdfPage {
  page: number;
  blocks: Block[];
  charCount: number;
  tableCandidate: boolean;
}

interface Item {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Line {
  y: number;
  h: number;
  cells: { x: number; text: string }[];
}

export async function openPdf(data: Uint8Array): Promise<PDFDocumentProxy> {
  try {
    return await getDocument({
      // pdf.js rejects Node Buffers and may transfer the array, so give it its own plain copy.
      data: new Uint8Array(data),
      disableFontFace: true,
      useSystemFonts: false,
      verbosity: 0,
    }).promise;
  } catch (err) {
    const name = (err as Error)?.name;
    if (name === "PasswordException") throw new PdfEncryptedError("PDF is password-protected");
    throw new PdfUnreadableError((err as Error)?.message ?? "Unreadable PDF");
  }
}

export async function countPdfPages(data: Uint8Array): Promise<number> {
  const doc = await openPdf(data);
  try {
    return doc.numPages;
  } finally {
    await doc.loadingTask.destroy();
  }
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

/** Group positioned text items into lines, and lines into cells split at wide gaps. */
function buildLines(items: Item[]): Line[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: { y: number; h: number; items: Item[] }[] = [];
  for (const it of sorted) {
    const line = lines.find((l) => Math.abs(l.y - it.y) <= Math.max(2, Math.min(l.h, it.h) * 0.5));
    if (line) {
      line.items.push(it);
      line.h = Math.max(line.h, it.h);
    } else {
      lines.push({ y: it.y, h: it.h, items: [it] });
    }
  }
  lines.sort((a, b) => b.y - a.y);
  return lines.map((l) => {
    const its = l.items.sort((a, b) => a.x - b.x);
    const cells: { x: number; text: string }[] = [];
    let cur: { x: number; text: string; end: number } | null = null;
    for (const it of its) {
      const gap = cur ? it.x - cur.end : Infinity;
      if (cur && gap < Math.max(l.h * 1.2, 6)) {
        cur.text += (gap > l.h * 0.15 && !cur.text.endsWith(" ") && !it.str.startsWith(" ") ? " " : "") + it.str;
        cur.end = Math.max(cur.end, it.x + it.w);
      } else {
        if (cur) cells.push({ x: cur.x, text: cur.text });
        cur = { x: it.x, text: it.str, end: it.x + it.w };
      }
    }
    if (cur) cells.push({ x: cur.x, text: cur.text });
    return {
      y: l.y,
      h: l.h,
      cells: cells.map((c) => ({ x: c.x, text: normalizeWhitespace(c.text) })).filter((c) => c.text),
    };
  });
}

/** Do two multi-cell lines share at least `min` column start positions? */
function alignedColumns(a: Line, b: Line, tol: number): number {
  let n = 0;
  for (const ca of a.cells) if (b.cells.some((cb) => Math.abs(cb.x - ca.x) <= tol)) n++;
  return n;
}

/**
 * Find runs of ≥ 3 consecutive lines with ≥ 3 cells whose columns line up (or ≥ 2
 * columns over ≥ 4 lines). Those are table candidates.
 */
function findTableRuns(lines: Line[], bodyH: number): [number, number][] {
  const runs: [number, number][] = [];
  const tol = Math.max(bodyH * 1.5, 8);
  let start = -1;
  const isRow = (i: number, minCells: number) => (lines[i]?.cells.length ?? 0) >= minCells;
  for (let i = 0; i <= lines.length; i++) {
    const continues =
      i < lines.length &&
      isRow(i, 2) &&
      (start === -1 || alignedColumns(lines[i - 1]!, lines[i]!, tol) >= 2);
    if (continues) {
      if (start === -1) start = i;
      continue;
    }
    if (start !== -1) {
      const len = i - start;
      const wide = lines.slice(start, i).filter((l) => l.cells.length >= 3).length;
      if ((len >= 3 && wide >= 2) || len >= 4) runs.push([start, i]);
      start = -1;
    }
    if (i < lines.length && isRow(i, 2)) start = i;
  }
  return runs;
}

function pageToBlocks(lines: Line[], page: number): { blocks: Block[]; tableCandidate: boolean } {
  const bodyH = median(lines.map((l) => l.h)) || 10;
  const runs = findTableRuns(lines, bodyH);
  const blocks: Block[] = [];
  let para: string[] = [];
  let prev: Line | null = null;
  const flush = () => {
    const t = normalizeWhitespace(para.join(" ").replace(/-\s+(?=[a-z])/g, ""));
    if (t) blocks.push({ type: "paragraph", text: t, page });
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const run = runs.find(([s]) => s === i);
    if (run) {
      flush();
      blocks.push({ type: "table", rows: lines.slice(run[0], run[1]).map((l) => l.cells.map((c) => c.text)), page });
      i = run[1];
      prev = null;
      continue;
    }
    const line = lines[i]!;
    const text = line.cells.map((c) => c.text).join(" ");
    const isHeading = line.h >= bodyH * 1.2 && text.length <= 120 && !/[.:;,]$/.test(text);
    if (isHeading) {
      flush();
      blocks.push({ type: "heading", level: line.h >= bodyH * 1.6 ? 1 : 2, text, page });
      prev = line;
      i++;
      continue;
    }
    const gap = prev ? prev.y - line.y : 0;
    if (prev && gap > Math.max(prev.h, line.h) * 1.8) flush();
    if (/^\s*([•\-*–]|\d+[.)]|\([a-z0-9]+\))\s+/.test(text)) flush();
    para.push(text);
    prev = line;
    i++;
  }
  flush();
  return { blocks, tableCandidate: runs.length > 0 };
}

/** Text-layer extraction for every page (research R3). */
export async function parsePdf(data: Uint8Array): Promise<{ pages: PdfPage[]; numPages: number }> {
  const doc = await openPdf(data);
  try {
    const pages: PdfPage[] = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const items: Item[] = [];
      for (const raw of content.items) {
        const it = raw as TextItem;
        if (typeof it.str !== "string" || it.str.trim() === "") continue;
        const [a, b, , d, e, f] = it.transform as number[];
        const h = Math.abs(it.height || Math.hypot(a ?? 0, b ?? 0) || Math.abs(d ?? 0)) || 10;
        items.push({ str: it.str, x: e ?? 0, y: f ?? 0, w: it.width ?? 0, h });
      }
      const lines = buildLines(items);
      const { blocks, tableCandidate } = pageToBlocks(lines, p);
      const charCount = items.reduce((n, it) => n + it.str.trim().length, 0);
      pages.push({ page: p, blocks, charCount, tableCandidate });
      page.cleanup();
    }
    return { pages, numPages: doc.numPages };
  } finally {
    await doc.loadingTask.destroy();
  }
}
