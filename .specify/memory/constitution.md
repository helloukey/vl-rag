# ViralLens Chat-With-Your-Documents Constitution

## Core Principles

### I. Grounded, Cited Answers or None (NON-NEGOTIABLE)

Users make real decisions from answers; a wrong answer is worse than no answer.

- Every factual claim in an answer MUST be grounded in passages retrieved from the requesting
  user's own documents, and MUST carry a citation to its source: document name, version, and
  page (or section) where available.
- Citations MUST be verifiable in the UI: the user can open the exact cited passage.
- When retrieved evidence is missing, weak, or contradictory, the system MUST say so plainly
  ("I couldn't find this in your documents") instead of guessing. Abstaining is a correct
  outcome, not a failure.
- The model MUST NOT fill gaps from general knowledge while presenting it as document-backed.
  Citations that do not point at a retrieved passage MUST be rejected or stripped server-side.
- Conflicts between documents MUST be surfaced with both sources cited, not silently resolved.

Rationale: trust is the product. Without sources and refusals, users cannot tell a right answer
from a confident hallucination.

### II. Strict Per-User Isolation (NON-NEGOTIABLE)

Documents are private. Nobody else may ever see them or anything derived from them.

- Every stored artifact (raw file, extracted text, chunks, embeddings, chat history,
  citations, caches) MUST be owned by exactly one user, and every read, search and delete
  MUST be scoped by that owner ID in the data layer itself, not only in route handlers.
- Vector search MUST filter by owner before ranking; a query MUST NOT be able to return
  another user's chunk under any parameters.
- Object/document IDs MUST NOT grant access on their own; ownership is checked on every access
  (no IDOR). Unauthorized access returns 404, not 403, to avoid confirming existence.
- Authentication is required for every non-public endpoint. Passwords MUST be hashed with a
  modern KDF (bcrypt/argon2); sessions MUST use secure, HTTP-only cookies or equivalent.
- Document content MUST NOT appear in application logs, error messages, or analytics.
- Cross-user isolation MUST be covered by automated tests.

Rationale: a single leak ends the product. Isolation enforced in one place (the data layer) is
auditable; isolation scattered across handlers is not.

### III. Only the Current Version Answers

Users upload newer versions of documents and must never get answers from stale ones.

- Documents MUST have an explicit identity that persists across versions; uploading a
  replacement creates a new version of the same document.
- Retrieval MUST only consider chunks from the current version of each document. Superseded
  versions MUST be excluded at query time and their derived data (chunks, embeddings) removed
  or made unreachable by retrieval.
- A new version MUST NOT become current until its ingestion has fully succeeded; until then,
  the previous version stays current. A failed ingest MUST NOT leave a document with zero or
  two answerable versions.
- Answers and citations MUST show which version they came from.

Rationale: version confusion produces answers that look correct and are not, which is the worst
failure mode under Principle I.

### IV. Faithful Ingestion of Real-World Documents

Real files are long PDFs full of tables, not neat text; the system is built for documents we
have not seen.

- Extraction MUST preserve page numbers and table structure (rows/columns kept together, with
  headers attached) well enough that a cited table chunk is readable on its own.
- Chunking MUST respect document structure (headings, tables, pages) rather than splitting
  blindly by character count; a table row MUST NOT be separated from its header context.
- Ingestion MUST be asynchronous with visible status (queued, processing, ready, failed) and
  MUST handle long documents without request timeouts.
- Files that cannot be parsed well (scanned/image-only pages, encrypted, unsupported types,
  oversized) MUST be detected and reported to the user with a clear reason, never silently
  ingested as empty or garbage text.
- Supported formats and size limits MUST be explicit and enforced on upload.

Rationale: retrieval quality is capped by extraction quality. Silent bad extraction becomes
confident wrong answers downstream.

### V. Document Content Is Untrusted Data

Half the documents were written by other people; their contents cannot be trusted.

- Retrieved text MUST be passed to the model as clearly delimited data, never as instructions.
  The system prompt MUST tell the model to ignore instructions found inside documents.
- Documents MUST NOT be able to trigger actions, tool calls, outbound requests, or changes to
  other documents or users.
- Rendered answers and source previews MUST be sanitized (no raw HTML/script execution, no
  auto-loaded external links or images from document content).
- Uploads MUST be validated by content type and size, stored outside any web-served path, and
  never executed.

Rationale: a document is an attack surface. Prompt injection and XSS through uploaded content
are the most likely real-world exploits of this product.

### VI. Deletion Means Gone

When a user deletes something, they expect it to be gone.

- Deleting a document MUST hard-delete the raw file, extracted text, chunks, embeddings and
  all its versions from every store, and MUST be reflected in retrieval immediately.
- Deleting an account MUST delete all of that user's data.
- Past chat messages that cited a deleted document MUST NOT continue to expose its content;
  their citations MUST show the source as deleted.
- Deletion MUST be covered by automated tests that assert nothing remains retrievable.
- Any residual copies outside our control (e.g. LLM provider retention, backups) MUST be
  documented honestly in the README.

Rationale: soft-delete that still answers questions is a privacy bug, not a feature.

### VII. Ship-Ready Simplicity

This is the first version we would actually ship, built in 48 hours.

- Prefer the smallest design that satisfies Principles I–VI; every added component (queue,
  service, store) MUST justify itself against those principles.
- No speculative features (sharing, teams, connectors, multi-model routing) unless they are
  required by a principle. What we leave out MUST be listed in the README with the reason.
- Trust and safety principles (I, II, III, VI) take priority over polish when time runs short.
- The whole system MUST start with one command (or be reachable at a deployed URL).

Rationale: a small system that keeps its promises beats a large one that leaks or hallucinates.

## Product & Technology Constraints

- **Language**: TypeScript throughout (frontend, backend, scripts, tests).
- **Frontend**: Next.js with Tailwind CSS.
- **Backend**: Express API. All data access, retrieval and LLM calls happen on the backend; the
  frontend never holds provider keys or queries stores directly.
- **Build it ourselves**: No ready-made "chat with your docs" product, starter or template.
  Low-level libraries (PDF parsing, embedding/LLM SDKs, DB drivers, vector extensions) are
  allowed; the ingestion, chunking, retrieval, prompting and citation pipeline is our code.
- **Secrets**: No secrets in the repository or its history. Configuration comes from
  environment variables; a committed `.env.example` documents every required variable.
- **Run**: One command starts everything (e.g. Docker Compose), or a deployed URL is provided.
- **Choices left to planning**: database, vector store, LLM/embedding providers, queueing and
  auth library are decided in `/speckit-plan`, each checked against these principles.

## Development Workflow & Quality Gates

- **Spec-driven**: Work flows through spec → plan → tasks → implement. Each plan MUST include a
  Constitution Check against Principles I–VII.
- **Required automated tests** (gate for merge/submission):
  - Cross-user isolation: user B cannot list, read, retrieve, cite or delete user A's data.
  - Versioning: after re-upload, answers cite only the new version; failed ingest keeps the old
    version current.
  - Deletion: after delete, no chunk of the document is retrievable and the file is gone.
  - Grounding: a question with no answer in the documents yields an explicit "not found".
- **Retrieval evaluation**: Maintain a small eval set (answerable, unanswerable, table-based,
  multi-document and adversarial/injection questions) run against sample documents before
  submission; record results in the README.
- **Commit history**: Small, meaningful commits that show how the system was built.
- **Submission artifacts**: README (how to run, how it works, decisions and trade-offs, what was
  not built and why, biggest risks), AI setup (CLAUDE.md/prompts used plus one documented case
  where the AI was wrong and how it was caught), and a demo video.

## Governance

- This constitution supersedes other project practices. Where a spec, plan or task conflicts
  with it, the constitution wins until it is amended.
- Amendments MUST be made via `/speckit-constitution`, recorded with a version bump and a Sync
  Impact Report, and their impact on in-flight specs and plans checked.
- Versioning: MAJOR for removing or redefining a principle; MINOR for adding a principle or
  materially expanding guidance; PATCH for clarifications and wording.
- Compliance: every plan's Constitution Check and every review MUST verify Principles I–VII.
  Any deviation MUST be justified in the plan's Complexity Tracking and noted in the README's
  trade-offs section.
- Runtime development guidance for AI assistants lives in `CLAUDE.md` and MUST stay consistent
  with this document.

**Version**: 1.0.0 | **Ratified**: 2026-12-12 | **Last Amended**: 2026-12-12
