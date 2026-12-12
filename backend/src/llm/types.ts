import type { DocumentOverview } from "@vl/shared";

/** One retrieved passage as given to the answer model. Index = position in this array. */
export interface ContextPassage {
  id: string;
  title: string; // e.g. "Supplier Contract (v2, p. 14)"
  content: string;
}

export interface HistoryTurn {
  role: "user" | "assistant";
  content: string;
}

/** A span of the answer text supported by one passage. */
export interface RawCitation {
  passageIndex: number;
  citedText: string;
  answerStart: number;
  answerEnd: number;
}

export interface AnswerResult {
  text: string;
  citations: RawCitation[];
}

export interface AnswerModel {
  answer(input: {
    question: string;
    passages: ContextPassage[];
    history: HistoryTurn[];
    onText: (delta: string) => void;
    signal?: AbortSignal;
  }): Promise<AnswerResult>;
}

/** Transcribes one PDF page (a single-page PDF) to Markdown. */
export interface PageTranscriber {
  transcribe(singlePagePdf: Uint8Array, pageNumber: number): Promise<string>;
}

export interface OverviewModel {
  overview(input: { documentName: string; headings: string[]; excerpts: string[] }): Promise<DocumentOverview>;
}

export interface Embedder {
  readonly dimensions: number;
  embedPassages(texts: string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
}

export class ModelUnavailableError extends Error {
  constructor(message = "The answering service is unavailable.") {
    super(message);
  }
}
