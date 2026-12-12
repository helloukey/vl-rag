import type { DocumentOverview } from "@vl/shared";
import type {
  AnswerModel,
  AnswerResult,
  ContextPassage,
  Embedder,
  HistoryTurn,
  OverviewModel,
  PageTranscriber,
} from "../src/llm/types.js";
import { NOT_FOUND_SENTINEL } from "../src/rag/prompt.js";
import type { Services } from "../src/services.js";

const STOP = new Set(
  "the a an and or of to in on for is are was were be by with what which who how when where does do did this that it its as at from about any all can".split(
    " ",
  ),
);

export function words(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9][a-z0-9-]*/g) ?? []).filter((w) => w.length > 2 && !STOP.has(w));
}

/** Deterministic hashed bag-of-words embedding: similarity tracks word overlap. */
export class FakeEmbedder implements Embedder {
  readonly dimensions = 384;
  private embed(text: string): number[] {
    const v: number[] = Array.from({ length: this.dimensions }, () => 0);
    for (const w of words(text)) {
      let h = 2166136261;
      for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 16777619);
      v[Math.abs(h) % this.dimensions]! += 1;
    }
    if (!v.some((x) => x !== 0)) v[0] = 1; // avoid zero vectors
    const norm = Math.hypot(...v);
    return v.map((x) => x / norm);
  }
  async embedPassages(texts: string[]) {
    return texts.map((t) => this.embed(t));
  }
  async embedQuery(text: string) {
    return this.embed(text);
  }
}

/**
 * Cites the first passage sharing a content word with the question; otherwise NOT_FOUND.
 * `mode` lets tests force uncited answers; `gate` lets tests pause mid-answer.
 */
export class FakeAnswerModel implements AnswerModel {
  calls = 0;
  lastPassages: ContextPassage[] = [];
  mode: "normal" | "uncited" = "normal";
  gate: Promise<void> | null = null;

  async answer(input: {
    question: string;
    passages: ContextPassage[];
    history: HistoryTurn[];
    onText: (delta: string) => void;
  }): Promise<AnswerResult> {
    this.calls++;
    this.lastPassages = input.passages;
    const q = new Set(words(input.question));
    const idx = input.passages.findIndex((p) => words(p.content).some((w) => q.has(w)));
    if (this.mode === "uncited") {
      const text = "Probably yes, based on general knowledge.";
      input.onText(text);
      return { text, citations: [] };
    }
    if (idx < 0) {
      const text = `${NOT_FOUND_SENTINEL}\nThe documents do not cover this.`;
      input.onText(text);
      return { text, citations: [] };
    }
    const passage = input.passages[idx]!;
    const quote = passage.content.slice(0, Math.min(120, passage.content.length));
    const text = `According to ${passage.title}: ${quote}`;
    input.onText(text.slice(0, 10));
    if (this.gate) await this.gate;
    input.onText(text.slice(10));
    return { text, citations: [{ passageIndex: idx, citedText: quote, answerStart: 0, answerEnd: text.length }] };
  }
}

export class FakeTranscriber implements PageTranscriber {
  pages: number[] = [];
  async transcribe(_pdf: Uint8Array, pageNumber: number): Promise<string> {
    this.pages.push(pageNumber);
    return `## Transcribed page ${pageNumber}\n\n| Item | Amount |\n| --- | --- |\n| Widget fee | 4200 EUR |\n| Support fee | 900 EUR |`;
  }
}

export class FakeOverviewModel implements OverviewModel {
  fail = false;
  lastInput: { documentName: string; headings: string[]; excerpts: string[] } | null = null;
  async overview(input: { documentName: string; headings: string[]; excerpts: string[] }): Promise<DocumentOverview> {
    this.lastInput = input;
    if (this.fail) throw new Error("overview failed");
    return {
      summary: `An overview of ${input.documentName}.`,
      topics: ["topic a", "topic b", "topic c"],
      suggestedQuestions: ["What is the notice period?", "Who are the parties?", "What are the fees?"],
    };
  }
}

export function fakeServices(): Services & {
  answerModel: FakeAnswerModel;
  transcriber: FakeTranscriber;
  overviewModel: FakeOverviewModel;
} {
  return {
    embedder: new FakeEmbedder(),
    answerModel: new FakeAnswerModel(),
    transcriber: new FakeTranscriber(),
    overviewModel: new FakeOverviewModel(),
  };
}
