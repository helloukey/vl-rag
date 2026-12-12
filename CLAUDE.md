# CLAUDE.md

Rules for AI coding assistants working in this repo. The source of truth for *why* is
`.specify/memory/constitution.md`; the feature design is in `specs/001-chat-with-docs/`.
If a change conflicts with the constitution, stop and say so instead of working around it.

## Layout

- `packages/shared`: API types shared by backend and frontend. Change contracts here first.
- `backend`: Express API (`src/server.ts`) and a separate worker process (`src/worker.ts`) on one
  Postgres + pgvector database.
- `frontend`: Next.js App Router + Tailwind. Talks to the API only through the `/api` rewrite.
- `eval`: end-to-end evaluation against a running stack with the real model.

## Commands

```bash
docker compose up -d db                 # Postgres on localhost:5433 (also creates docchat_test)
npm test                                # backend integration + unit tests (fake models, real Postgres)
npm run lint && npm run build           # must pass before committing
npm run eval                            # real model; needs the full stack and ANTHROPIC_API_KEY
```

## Non-negotiable rules

1. **Data access by owner goes through `withUser(userId, fn)`.** It sets `app.user_id` for
   row-level security in a transaction. Never query documents, versions, passages,
   conversations, messages or citations with the pool directly. `systemQuery` is only for the
   worker's SECURITY DEFINER functions. Every new table that holds user content gets
   `owner_id`, a forced RLS policy, and a case in `tests/integration/rls.test.ts`.
2. **Foreign or malformed ids return 404, never 403.** Use `idParam()` and `NotFoundError`.
3. **Never log content.** No document text, passages, questions, answers, file names or emails in
   logs. Log ids, counts, durations and error names. `tests/integration/logging.test.ts` checks
   this.
4. **Answers must be grounded.** The model sees only retrieved passages as `document` blocks
   with citations enabled. An answer with zero citations, or the `NOT_FOUND` sentinel, is stored
   as `not_found`. Don't add fallbacks that answer from general knowledge.
5. **Only the current version answers.** Retrieval joins on `documents.current_version_id`.
   Activation replaces passages in one transaction. Don't add a code path that reads passages
   without that join.
6. **Delete means gone.** Deleting a document or account removes rows, redacts citing answers
   and unlinks temp files. Raw uploads are never kept after processing.
7. **Document text is untrusted.** In prompts, keep it in `document` blocks, never in the system
   prompt. In the UI, render it only through `SafeMarkdown`: no raw HTML, no links, no images.
8. **Secrets only from the environment** (`src/config.ts`, validated with zod). Never commit
   `.env`; `.env.example` holds blank or local-only values.

## Tests

- Changes to isolation, versioning, deletion, grounding or ingestion need a test in the matching
  suite in `backend/tests/integration/`. Tests use `tests/fakes.ts` (no network, no API key).
- Generate binary fixtures in code (`tests/pdf-fixtures.ts`) where possible.
- Run the whole suite; `fileParallelism` is off because suites share one database.

## Models

- Answers, page transcription and overviews use `claude-opus-5-5` through `@anthropic-ai/sdk`
  (`src/llm/anthropic.ts`), with streaming and server-side refusal fallback. Effort is set
  explicitly from config.
- Embeddings are local (`Xenova/bge-small-en-v1.5`, 384 dims). Changing the model means a new
  migration and re-embedding everything.

## Style

TypeScript strict, ESM, Prettier defaults (`.prettierrc`). Prefer small modules and plain SQL
over abstractions. Comments explain *why*.
