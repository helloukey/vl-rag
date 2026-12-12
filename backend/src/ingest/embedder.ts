import { env, pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";
import { config } from "../config.js";
import type { Embedder } from "../llm/types.js";

export const EMBEDDING_MODEL = "Xenova/bge-small-en-v1.5";
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";
// Small batches of similar-length texts waste little time on padding: ~1.9x faster than
// unsorted batches of 32 on 450-token chunks (measured on a 200-page PDF).
const BATCH = 8;

/**
 * Local embeddings (research R2): document text is not sent to a second provider.
 * bge-small-en-v1.5, 384 dimensions, quantized, normalised for cosine similarity.
 */
export class LocalEmbedder implements Embedder {
  readonly dimensions = 384;
  private extractor: Promise<FeatureExtractionPipeline> | null = null;

  private load(): Promise<FeatureExtractionPipeline> {
    if (!this.extractor) {
      env.cacheDir = config.MODEL_CACHE_DIR;
      this.extractor = pipeline("feature-extraction", EMBEDDING_MODEL, { dtype: "q8" }) as Promise<FeatureExtractionPipeline>;
    }
    return this.extractor;
  }

  async warmUp(): Promise<void> {
    await this.embedQuery("warm up");
  }

  async embedPassages(texts: string[]): Promise<number[][]> {
    const extractor = await this.load();
    const order = texts.map((_, i) => i).sort((a, b) => texts[a]!.length - texts[b]!.length);
    const out: number[][] = new Array(texts.length);
    for (let i = 0; i < order.length; i += BATCH) {
      const idx = order.slice(i, i + BATCH);
      const tensor = await extractor(
        idx.map((j) => texts[j]!),
        { pooling: "cls", normalize: true },
      );
      (tensor.tolist() as number[][]).forEach((v, k) => (out[idx[k]!] = v));
    }
    return out;
  }

  async embedQuery(text: string): Promise<number[]> {
    const extractor = await this.load();
    const tensor = await extractor([QUERY_PREFIX + text], { pooling: "cls", normalize: true });
    return (tensor.tolist() as number[][])[0]!;
  }
}
