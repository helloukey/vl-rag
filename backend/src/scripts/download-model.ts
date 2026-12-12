// Downloads the embedding model into MODEL_CACHE_DIR (used at Docker build time).
process.env.NODE_ENV ??= "production";
process.env.DATABASE_URL ??= "postgres://unused";
process.env.ANTHROPIC_API_KEY ??= "unused-at-build";

const { LocalEmbedder, EMBEDDING_MODEL } = await import("../ingest/embedder.js");
const embedder = new LocalEmbedder();
const v = await embedder.embedQuery("hello world");
console.log(`Downloaded ${EMBEDDING_MODEL} (${v.length} dimensions)`);
