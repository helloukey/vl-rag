# Implementation Plan: Chat With Your Documents

**Branch**: `001-chat-with-docs` | **Date**: 2026-12-12 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/001-chat-with-docs/spec.md`

## Summary

A multi-user web app where people upload PDFs, Word and text files and ask questions answered only
from their own current documents, with a verifiable citation for every claim and an explicit
"not found" otherwise. Documents are parsed into structure-aware passages (tables kept with their
headers; table-heavy and scanned PDF pages transcribed by Claude), embedded with a local model,
and stored with their chats in one Postgres database protected by row-level security. Answers
come from Claude Opus 5.5 using the API's native citations over retrieved passages, streamed to
the browser. Versions are switched and documents deleted in single transactions, so stale or
deleted content can never be retrieved.

## Technical Context

**Language/Version**: TypeScript 5.x on Node.js 22 LTS (backend, worker, frontend, scripts)

**Primary Dependencies**: Express 5, Next.js 15 (App Router) + Tailwind CSS 4,
`@anthropic-ai/sdk`, `@huggingface/transformers` (bge-small-en-v1.5), `pdfjs-dist`, `pdf-lib`,
`mammoth`, `pg` + `pgvector`, `zod`, `@node-rs/argon2`, `multer`, `file-type`, `pino`,
`express-rate-limit`, `react-markdown` + `remark-gfm`

**Storage**: PostgreSQL 17 + pgvector 0.8 (all data incl. embeddings); uploads held in a temp
directory only while processing

**Testing**: Vitest + Supertest integration tests against real Postgres with a fake answer model;
`npm run eval` against the real model; optional Playwright smoke test

**Target Platform**: Linux containers via Docker Compose; modern desktop browsers

**Project Type**: Web application (Next.js frontend + Express API + background worker)

**Performance Goals**: first answer text ≤ 5 s (p90); 200-page PDF ready ≤ 5 min; 20-page PDF
ready ≤ 60 s

**Constraints**: 25 MB / 500 pages per file; ≤ 40 Claude-transcribed pages per version; one
external AI provider (Anthropic); no secrets in repo; one-command start; 48-hour build

**Scale/Scope**: evaluator-scale: tens of users, ≤ 100 documents per user, ~10 screens

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-checked after Phase 1 design.*

| Principle | How the design satisfies it | Status |
|---|---|---|
| I. Grounded, cited answers or none | Native API citations bound to supplied passages; relevance gate before the model; `NOT_FOUND` sentinel; uncited answers converted to not-found server-side; conflicts named with both sources; citation viewer opens exact passage with quote highlighted | PASS |
| II. Strict per-user isolation | `owner_id` on every row + forced RLS + `withUser()` transaction scoping + explicit filters; 404 for foreign ids; argon2id; HttpOnly session cookies; no document text in logs; isolation test suite | PASS |
| III. Only the current version answers | `current_version_id` switch; retrieval joins on it; activation tx deletes previous version; failed ingest never switches; citations carry version | PASS |
| IV. Faithful ingestion | pdf.js layout + Claude transcription for tables/scans; header rows repeated per table chunk; page numbers kept; async with visible status; explicit error codes and warnings | PASS |
| V. Content is untrusted | Passages sent as `document` blocks, system prompt forbids following embedded instructions, model has no tools; markdown rendered without raw HTML, links/images disabled; magic-byte checks; uploads outside served paths | PASS |
| VI. Deletion means gone | Single-tx delete with cascades; citing answers redacted; citation FKs null → "source deleted"; raw files never retained; account delete cascades; deletion test suite; Anthropic retention documented in README | PASS |
| VII. Ship-ready simplicity | One database, no queue service, no vector DB, four compose services, one command; exclusions listed in README | PASS |
| Constraints: stack, own pipeline, secrets | TS throughout; Next.js + Tailwind + Express; retrieval/prompting/citation pipeline is our code; `.env.example` only | PASS |

**Post-design re-check (after Phase 1)**: PASS. The data model enforces III and VI with foreign
keys and transactions rather than application conventions; contracts return 404 for foreign ids;
no new components were added during design.

## Project Structure

### Documentation (this feature)

```text
specs/001-chat-with-docs/
├── plan.md              # This file
├── research.md          # Phase 0: decisions and alternatives
├── data-model.md        # Phase 1: tables, RLS, state transitions
├── quickstart.md        # Phase 1: run + validation scenarios
├── contracts/
│   └── api.md           # Phase 1: HTTP + SSE contract
└── tasks.md             # Phase 2 (/speckit-tasks)
```

### Source Code (repository root)

```text
package.json                 # npm workspaces: backend, frontend, packages/shared
docker-compose.yml           # db, api, worker, web (+ test profile)
.env.example
packages/shared/src/         # zod schemas + types for API contract
backend/
├── src/
│   ├── api/                 # express app, routes (auth, documents, passages, conversations), middleware
│   ├── auth/                # sessions, password hashing, rate limits
│   ├── db/                  # pool, withUser(), migrations/ (SQL)
│   ├── ingest/              # upload validation, pdf (layout + vision), docx, text, chunker, embedder
│   ├── worker/              # job claim/lease loop, activation, overview generation
│   ├── rag/                 # retrieval (hybrid + RRF), relevance gate, prompt, answer model, citation mapping
│   ├── llm/                 # Anthropic client wrapper (answer, transcribe page, overview)
│   ├── server.ts            # API entrypoint
│   └── worker.ts            # worker entrypoint
└── tests/
    ├── integration/         # isolation, versioning, deletion, grounding, ingestion
    └── fixtures/
frontend/
├── src/app/                 # (auth)/login, (auth)/signup, (app)/documents, (app)/documents/[id], (app)/chat/[id], (app)/settings
├── src/components/          # upload dialog, document list, chat, citation panel, safe markdown
└── src/lib/                 # api client, SSE reader
eval/
├── fixtures/                # sample documents (no private data)
├── questions.json           # answerable, unanswerable, table, multi-doc, injection
└── run.ts                   # writes eval/results.md
```

**Structure Decision**: Web application layout with `backend/` and `frontend/` workspaces plus a
small shared package for contract types. The worker is a second entrypoint of the backend so it
shares the database layer and ingestion code.

## Complexity Tracking

No constitution violations. Two judgement calls are recorded for the README:

| Decision | Why | Simpler alternative rejected because |
|---|---|---|
| Claude transcription for table/scan PDF pages | Principle IV: tables and scans are the stated hard case | Local-only extraction loses table structure and cannot read scans |
| Separate worker process | Long PDFs must not block or time out API requests (Principle IV) | In-process background tasks die with API restarts and compete with request handling |
