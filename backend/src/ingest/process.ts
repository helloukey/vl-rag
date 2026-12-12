import { PDFDocument } from "pdf-lib";
import type { VersionWarnings } from "@vl/shared";
import { config } from "../config.js";
import type { PageTranscriber } from "../llm/types.js";
import { parseMarkdown, type Block } from "./blocks.js";
import { chunkBlocks, type Chunk, type SourcedBlock } from "./chunker.js";
import { parseDocx } from "./parse-docx.js";
import { PdfEncryptedError, PdfUnreadableError, parsePdf } from "./parse-pdf.js";

export class ProcessingError extends Error {
  constructor(
    public readonly code: "encrypted" | "unreadable_file" | "no_text" | "internal",
    message: string,
  ) {
    super(message);
  }
}

export const MIME = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  text: "text/plain",
  markdown: "text/markdown",
} as const;

export interface ExtractResult {
  chunks: Chunk[];
  pageCount: number | null;
  warnings: VersionWarnings;
}

/** Pages with fewer extractable characters than this are treated as having no text layer. */
const MIN_PAGE_CHARS = 20;

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * Hybrid PDF reading (research R3): text layer everywhere; pages that look like tables or
 * have no text are transcribed by the model, up to VISION_PAGE_CAP per version.
 */
async function processPdf(data: Uint8Array, transcriber: PageTranscriber): Promise<ExtractResult> {
  let parsed;
  try {
    parsed = await parsePdf(data);
  } catch (err) {
    if (err instanceof PdfEncryptedError) throw new ProcessingError("encrypted", "This PDF is password-protected.");
    if (err instanceof PdfUnreadableError) throw new ProcessingError("unreadable_file", "This PDF could not be read.");
    throw err;
  }
  const warnings: VersionWarnings = {};
  const noText = parsed.pages.filter((p) => p.charCount < MIN_PAGE_CHARS).map((p) => p.page);
  const tables = parsed.pages.filter((p) => p.charCount >= MIN_PAGE_CHARS && p.tableCandidate).map((p) => p.page);
  // Scans first (they have nothing else), then table pages.
  const wanted = [...noText, ...tables];
  const selected = new Set(wanted.slice(0, config.VISION_PAGE_CAP));
  if (wanted.length > selected.size) warnings.vision_cap_reached = true;

  const transcribed = new Map<number, Block[]>();
  const visionFailed: number[] = [];
  if (selected.size > 0) {
    const src = await PDFDocument.load(data, { ignoreEncryption: true, updateMetadata: false });
    const pages = [...selected].sort((a, b) => a - b);
    await mapLimit(pages, config.VISION_CONCURRENCY, async (pageNumber) => {
      try {
        const single = await PDFDocument.create();
        const [copied] = await single.copyPages(src, [pageNumber - 1]);
        single.addPage(copied!);
        const bytes = await single.save();
        const markdown = await transcriber.transcribe(bytes, pageNumber);
        const blocks = parseMarkdown(markdown, pageNumber);
        if (blocks.length) transcribed.set(pageNumber, blocks);
      } catch {
        visionFailed.push(pageNumber);
      }
    });
  }
  if (visionFailed.length) warnings.vision_failed_pages = visionFailed.sort((a, b) => a - b);

  const sourced: SourcedBlock[] = [];
  const unreadable: number[] = [];
  for (const page of parsed.pages) {
    const viaVision = transcribed.get(page.page);
    if (viaVision) {
      for (const block of viaVision) sourced.push({ block, source: "vision" });
    } else if (page.charCount >= MIN_PAGE_CHARS) {
      for (const block of page.blocks) sourced.push({ block, source: "text_layer" });
    } else {
      unreadable.push(page.page);
    }
  }
  if (unreadable.length) warnings.unreadable_pages = unreadable;
  return { chunks: chunkBlocks(sourced), pageCount: parsed.numPages, warnings };
}

export async function extract(file: Buffer, mimeType: string, transcriber: PageTranscriber): Promise<ExtractResult> {
  let result: ExtractResult;
  if (mimeType === MIME.pdf) {
    result = await processPdf(new Uint8Array(file), transcriber);
  } else if (mimeType === MIME.docx) {
    let blocks: Block[];
    try {
      blocks = await parseDocx(file);
    } catch {
      throw new ProcessingError("unreadable_file", "This Word document could not be read.");
    }
    result = { chunks: chunkBlocks(blocks.map((block) => ({ block, source: "docx" }))), pageCount: null, warnings: {} };
  } else {
    const text = file.toString("utf8");
    result = {
      chunks: chunkBlocks(parseMarkdown(text).map((block) => ({ block, source: "plain" }))),
      pageCount: null,
      warnings: {},
    };
  }
  if (result.chunks.length === 0) {
    throw new ProcessingError("no_text", "No readable text was found in this file.");
  }
  return result;
}
