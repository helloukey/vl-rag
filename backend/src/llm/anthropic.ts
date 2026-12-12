import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaContentBlockParam,
  BetaMessage,
  BetaMessageParam,
  BetaTextBlockParam,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { DocumentOverview } from "@vl/shared";
import { config } from "../config.js";
import { ANSWER_SYSTEM_PROMPT, OVERVIEW_SYSTEM_PROMPT, TRANSCRIBE_PROMPT } from "../rag/prompt.js";
import {
  ModelUnavailableError,
  type AnswerModel,
  type AnswerResult,
  type ContextPassage,
  type HistoryTurn,
  type OverviewModel,
  type PageTranscriber,
  type RawCitation,
} from "./types.js";

/**
 * Server-side refusal fallbacks are on: if the model declines, the API re-runs the
 * request on a fallback model inside the same call.
 */
const FALLBACK = { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const };

let client: Anthropic | null = null;
function getClient(): Anthropic {
  client ??= new Anthropic({ apiKey: config.ANTHROPIC_API_KEY, maxRetries: 2 });
  return client;
}

function assertNotRefused(message: BetaMessage): void {
  if (message.stop_reason === "refusal") {
    throw new ModelUnavailableError("The model declined to answer this request.");
  }
}

function mapApiError(err: unknown): never {
  if (err instanceof ModelUnavailableError) throw err;
  if (err instanceof Anthropic.APIUserAbortError) throw err;
  if (err instanceof Anthropic.RateLimitError) {
    throw new ModelUnavailableError("The answering service is busy. Please try again shortly.");
  }
  if (err instanceof Anthropic.APIConnectionError || err instanceof Anthropic.InternalServerError) {
    throw new ModelUnavailableError();
  }
  if (err instanceof Anthropic.APIError) {
    throw new ModelUnavailableError(`The answering service returned an error (${err.status ?? "unknown"}).`);
  }
  throw err;
}

/** Each passage becomes its own citable document block (research R1). */
export function passagesToDocuments(passages: ContextPassage[]): BetaContentBlockParam[] {
  return passages.map((p) => ({
    type: "document",
    source: { type: "text", media_type: "text/plain", data: p.content },
    title: p.title,
    citations: { enabled: true },
  }));
}

/** Walk the final message: concatenate text blocks and map their citations onto answer offsets. */
export function extractAnswer(message: BetaMessage): AnswerResult {
  let text = "";
  const citations: RawCitation[] = [];
  for (const block of message.content) {
    if (block.type !== "text") continue;
    const start = text.length;
    text += block.text;
    for (const c of block.citations ?? []) {
      if (c.type !== "char_location") continue;
      citations.push({
        passageIndex: c.document_index,
        citedText: c.cited_text,
        answerStart: start,
        answerEnd: text.length,
      });
    }
  }
  return { text, citations };
}

export class ClaudeAnswerModel implements AnswerModel {
  async answer(input: {
    question: string;
    passages: ContextPassage[];
    history: HistoryTurn[];
    onText: (delta: string) => void;
    signal?: AbortSignal;
  }): Promise<AnswerResult> {
    const messages: BetaMessageParam[] = input.history.map((t) => ({ role: t.role, content: t.content }));
    messages.push({
      role: "user",
      content: [
        ...passagesToDocuments(input.passages),
        { type: "text", text: `Question: ${input.question}` },
      ],
    });
    const system: BetaTextBlockParam[] = [
      { type: "text", text: ANSWER_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } },
    ];
    try {
      const stream = getClient().beta.messages.stream(
        {
          model: config.ANSWER_MODEL,
          max_tokens: 8000,
          system,
          messages,
          output_config: { effort: config.ANSWER_EFFORT },
          ...FALLBACK,
        },
        { signal: input.signal },
      );
      stream.on("text", (delta) => input.onText(delta));
      // Citations are taken from the final message, which is authoritative whether or not
      // they also arrived as citations_delta events mid-stream.
      const final = await stream.finalMessage();
      assertNotRefused(final);
      return extractAnswer(final);
    } catch (err) {
      mapApiError(err);
    }
  }
}

export class ClaudePageTranscriber implements PageTranscriber {
  async transcribe(singlePagePdf: Uint8Array, pageNumber: number): Promise<string> {
    try {
      const message = await getClient().beta.messages.create({
        model: config.ANSWER_MODEL,
        max_tokens: 12000,
        output_config: { effort: "low" },
        messages: [
          {
            role: "user",
            content: [
              {
                type: "document",
                source: {
                  type: "base64",
                  media_type: "application/pdf",
                  data: Buffer.from(singlePagePdf).toString("base64"),
                },
              },
              { type: "text", text: TRANSCRIBE_PROMPT.replace("{page}", String(pageNumber)) },
            ],
          },
        ],
        ...FALLBACK,
      });
      assertNotRefused(message);
      return message.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("")
        .trim();
    } catch (err) {
      mapApiError(err);
    }
  }
}

const OVERVIEW_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "topics", "suggested_questions"],
  properties: {
    summary: { type: "string" },
    topics: { type: "array", items: { type: "string" } },
    suggested_questions: { type: "array", items: { type: "string" } },
  },
};

export class ClaudeOverviewModel implements OverviewModel {
  async overview(input: { documentName: string; headings: string[]; excerpts: string[] }): Promise<DocumentOverview> {
    const data = [
      `Document name: ${input.documentName}`,
      `Section headings:\n${input.headings.slice(0, 80).join("\n") || "(none)"}`,
      `Excerpts:\n${input.excerpts.map((e, i) => `--- excerpt ${i + 1} ---\n${e}`).join("\n")}`,
    ].join("\n\n");
    try {
      const message = await getClient().beta.messages.create({
        model: config.ANSWER_MODEL,
        max_tokens: 4000,
        system: OVERVIEW_SYSTEM_PROMPT,
        output_config: { effort: "low", format: { type: "json_schema", schema: OVERVIEW_SCHEMA } },
        messages: [
          {
            role: "user",
            content: [
              { type: "document", source: { type: "text", media_type: "text/plain", data }, title: input.documentName },
              { type: "text", text: "Write the overview for this document." },
            ],
          },
        ],
        ...FALLBACK,
      });
      assertNotRefused(message);
      const raw = message.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("");
      const parsed = JSON.parse(raw) as { summary: string; topics: string[]; suggested_questions: string[] };
      return {
        summary: parsed.summary.trim(),
        topics: parsed.topics.map((t) => t.trim()).filter(Boolean).slice(0, 8),
        suggestedQuestions: parsed.suggested_questions.map((q) => q.trim()).filter(Boolean).slice(0, 5),
      };
    } catch (err) {
      mapApiError(err);
    }
  }
}
