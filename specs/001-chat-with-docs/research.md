# Phase 0 Research: Chat With Your Documents

All Technical Context unknowns resolved below. Two decisions were made by the project owner
(PDF extraction strategy, embeddings provider); the rest follow from the spec and constitution.

## R1. Answer generation model and grounding mechanism

- **Decision**: Claude Opus 5.5 (`claude-opus-5-5`) through the official `@anthropic-ai/sdk`, streaming,
  adaptive thinking (the model's only mode) with `output_config.effort: "low"` for chat answers.
  Each retrieved passage is sent as its own `document` content block with `citations: {enabled: true}`
  and a title like `Supplier Contract (v2, p. 14)`. Server-side refusal fallbacks are enabled
  (`betas: ["server-side-fallback-2026-07-01"]`, `fallbacks: "default"`), which puts the call on
  `client.beta.messages.stream`.
- **Rationale**: The API's native citations return `document_index` plus the exact `cited_text`
  span for each claim, so every citation is guaranteed to point at a passage we actually supplied
  (Principle I: citations not tied to a retrieved passage are impossible, not merely discouraged).
  Passages in `document` blocks are structurally separate from instructions, which helps
  Principle V. Low effort keeps time-to-first-token inside SC-008; effort is a single knob to raise
  if the eval shows quality headroom.
- **Grounding rules enforced in code, not only in the prompt**:
  1. A relevance gate before the model call: if no passage clears the similarity/keyword threshold,
     return "not found" without calling the model.
  2. The system prompt instructs the model to begin with the sentinel `NOT_FOUND` when the passages
     do not answer the question, and to name conflicts with both sources cited.
  3. After the stream ends, an answer with zero citations that is not `NOT_FOUND` is replaced by
     the standard "couldn't find a supported answer" message (stored with status `not_found`).
- **Alternatives considered**: Asking the model to emit `[1]`-style markers and parsing them
  (rejected: markers can be invented; native citations cannot); JSON structured output with
  claim/source pairs (rejected: incompatible with citations, and loses streaming of prose);
  a cheaper model (not chosen: the project default is Opus 5.5; effort is tuned instead).

## R2. Embeddings and retrieval (owner decision: local model)

- **Decision**: `Xenova/bge-small-en-v1.5` (384 dimensions, quantized ONNX) run in-process with
  `@huggingface/transformers`, plus Postgres full-text search, fused with Reciprocal Rank Fusion
  (vector top-30 + keyword top-30 → RRF → top 8 passages). The model is downloaded at image build
  time into a cached volume.
- **Rationale**: Document text goes to one third party (Anthropic) instead of two; evaluators need
  one API key. Keyword search compensates for a small model's weakness on exact terms, numbers,
  clause IDs and table values, which dominate contract/policy/report questions.
- **Alternatives considered**: Voyage AI and OpenAI embeddings (better semantic recall; a second
  key and a second data processor); reranking with a cross-encoder (deferred: added latency and
  complexity; revisit if the eval shows ranking errors).
- **Follow-up questions**: The retrieval query is the current question concatenated with the
  previous user question when the current one is short (< 12 words). A model-based query rewrite
  was rejected for v1 because it adds a second model round-trip before the first token.

## R3. PDF extraction with tables and scans (owner decision: hybrid)

- **Decision**: Every page is read locally with `pdfjs-dist` (positioned text items). Lines are
  rebuilt by y-coordinate and columns by x-gap alignment; a run of ≥ 3 lines sharing ≥ 3 aligned
  columns is marked as a table candidate. Pages that are **table candidates** or have **no text
  layer** (< 20 extractable characters) are cut into a one-page PDF with `pdf-lib` and sent to
  Claude Opus 5.5 as a `document` block with an instruction to transcribe the page faithfully to
  Markdown (GFM tables with header rows, no commentary, no interpretation). The transcription
  replaces the local text for that page.
- **Cost and abuse bounds**: At most 40 vision pages per version (configurable); beyond that,
  pages fall back to local text and the version gets a `vision_cap_reached` warning. Pages that
  remain unreadable are listed in the version's warnings. Concurrency 4 per worker.
- **Rationale**: Local extraction is free and fast for prose; the hard cases (tables, scans) get
  a reader that understands layout and can do OCR. Cost scales with hard pages only.
- **Encrypted / corrupt PDFs**: `pdfjs` `PasswordException` → failed `encrypted`; parse errors →
  failed `unreadable_file`. More than 500 pages → rejected at upload after a page-count probe.
- **Alternatives considered**: Local only (weak on complex tables, no OCR); Claude for every page
  (best fidelity, several dollars and minutes per long PDF); Python-based extractors such as
  unstructured/camelot (violate "TypeScript throughout").

## R4. DOCX, TXT and Markdown

- **Decision**: DOCX via `mammoth` → HTML → block list (headings, paragraphs, lists, tables as
  Markdown with header rows). TXT/MD read as UTF-8; Markdown headings become sections. These
  formats have no pages; citations show the section path instead (e.g. "§ 4.2 Termination").
- **Rationale**: Keeps one structured-block pipeline for all formats.

## R5. Chunking

- **Decision**: Structure-aware chunks of ≤ ~450 tokens built from blocks, never splitting across
  a heading boundary when avoidable. Tables are chunked by row groups with the header row repeated
  in every chunk. Each chunk stores page range and section path; the text sent to the embedder is
  prefixed with `"<document name> › <section path>"` for context.
- **Rationale**: 450 tokens fits bge-small's 512-token window; repeated headers keep cited table
  chunks readable on their own (FR-010).

## R6. Storage, isolation and versioning

- **Decision**: PostgreSQL 17 with pgvector 0.8 (`pgvector/pgvector:pg17` image) as the single
  store for users, documents, passages, embeddings and chats. HNSW index on embeddings with
  `hnsw.iterative_scan = relaxed_order` so filtered vector search still returns enough rows.
- **Isolation (Principle II)**: Every owned table has `owner_id`. Row-Level Security policies
  `owner_id = nullif(current_setting('app.user_id', true), '')::uuid` are enabled and forced on all of them; the
  application connects as a non-owner role without `BYPASSRLS`. All data access goes through
  `withUser(userId, tx => …)`, which opens a transaction and runs `SET LOCAL app.user_id`. Queries
  also filter by `owner_id` explicitly (defence in depth). `users` and `sessions` are accessed only
  by the auth module and are excluded from RLS (login happens before a user is known).
- **Versioning (Principle III)**: `documents.current_version_id` is the single switch. Retrieval
  joins passages to `documents` on `current_version_id`, so a processing version is never
  searchable. Activation is one transaction: lock the document row, point it at the new version,
  delete the previous version (cascade removes its passages and embeddings), mark old citations
  superseded. A failed ingest never touches `current_version_id`.
- **Deletion (Principle VI)**: Deleting a document is one transaction: redact answers that cited
  it (content cleared, status `redacted`), then delete the document (cascade removes versions,
  passages, embeddings; citation foreign keys go to NULL → "source deleted"). The worker re-checks
  the document under lock before activating, so a delete during processing wins. Raw uploads are
  never retained: the temp file is deleted when processing ends, whatever the outcome. Account
  deletion deletes the user row; everything cascades.
- **Alternatives considered**: A separate vector DB (Qdrant/Pinecone) — rejected: cross-store
  deletes and version switches can no longer be atomic, and isolation would be enforced in two
  places. Keeping original files in object storage — rejected: not needed for citations (passage
  text is stored), and it is one more copy to delete.

## R7. Background processing

- **Decision**: The `document_versions` table is the job queue. A separate worker process (same
  backend codebase, different entrypoint) claims `queued` rows with
  `FOR UPDATE SKIP LOCKED`, sets `processing`, and reclaims rows whose lease expired (crash
  recovery, max 3 attempts). Frontend polls document status every 2 s while anything is
  processing.
- **Rationale**: No Redis or queue service (Principle VII); status and job are the same row.
- **Alternatives considered**: pg-boss/BullMQ (another moving part for the same result).

## R8. Authentication and web security

- **Decision**: Email + password, `argon2id` via `@node-rs/argon2`. Server-side sessions: 32-byte
  random token in an `HttpOnly; Secure (prod); SameSite=Lax` cookie, SHA-256 of the token stored
  in `sessions`, 7-day expiry. Next.js rewrites `/api/*` to Express so the browser sees one
  origin (no CORS, first-party cookie). State-changing requests require header
  `X-Requested-With: fetch` (CSRF defence alongside SameSite). `express-rate-limit` on auth
  (10/min/IP), questions (30/min/user) and uploads (20/hour/user). Sign-up with an existing email
  returns the same generic error as other failures.
- **Alternatives considered**: NextAuth/Auth.js (auth would live in the frontend while data lives
  in Express); JWTs (cannot be revoked on sign-out/account deletion without a store anyway).

## R9. Untrusted content in the UI

- **Decision**: Answers and passages are rendered with `react-markdown` + `remark-gfm` without
  `rehype-raw` (raw HTML is never rendered); links render as plain text and images are dropped.
  Upload type is checked by magic bytes (`file-type`) as well as extension; files live in a temp
  dir outside any served path. Logger (`pino`) has redaction on bodies; document text and chat
  content are never logged.

## R10. Overviews (Story 6)

- **Decision**: After activation, one Claude call over the version's section headings and first
  ~12 passages produces `{summary, topics[], suggested_questions[3..5]}` via structured outputs.
  Failure leaves the document ready without an overview (non-blocking).

## R11. Testing and evaluation

- **Decision**: Vitest + Supertest integration tests against a real Postgres (compose `test`
  profile). The LLM is behind a `AnswerModel` interface; tests use a deterministic fake that cites
  the top passage or returns `NOT_FOUND`. Required suites: isolation, versioning, deletion,
  grounding (constitution quality gates). A separate `npm run eval` uses the real model over
  sample documents and writes a results table for the README.
- **Frontend**: Playwright smoke test for sign-up → upload → ask → citation panel (time
  permitting; manual checklist in quickstart otherwise).

## R12. Packaging

- **Decision**: npm workspaces monorepo (`backend`, `frontend`, `packages/shared`). Docker Compose
  starts `db`, `api`, `worker`, `web`; migrations run on `api` start. One command:
  `docker compose up --build` after copying `.env.example` to `.env` and setting
  `ANTHROPIC_API_KEY`.
