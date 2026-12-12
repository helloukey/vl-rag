import type { AnswerModel, Embedder, OverviewModel, PageTranscriber } from "./llm/types.js";

/** External capabilities, injected so tests can run with deterministic fakes. */
export interface Services {
  embedder: Embedder;
  answerModel: AnswerModel;
  transcriber: PageTranscriber;
  overviewModel: OverviewModel;
}

export async function createProductionServices(): Promise<Services> {
  const [{ LocalEmbedder }, anthropic] = await Promise.all([
    import("./ingest/embedder.js"),
    import("./llm/anthropic.js"),
  ]);
  return {
    embedder: new LocalEmbedder(),
    answerModel: new anthropic.ClaudeAnswerModel(),
    transcriber: new anthropic.ClaudePageTranscriber(),
    overviewModel: new anthropic.ClaudeOverviewModel(),
  };
}
