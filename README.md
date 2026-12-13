# DocChat: chat with your documents

Sign up, upload contracts, policies, manuals or reports (PDF, Word, Markdown, text), and ask
questions in plain language. Every answer cites the exact passage it came from, or says it
couldn't find the answer. Retrieval-augmented generation is built from scratch: no RAG framework,
no hosted vector database, no chat-with-docs template.

- [How to run it](#run-it)
- [How it works](#how-it-works)
- [Decisions and trade-offs](#decisions-and-trade-offs)
- [What I chose not to build](#what-i-chose-not-to-build)
- [Biggest risks](#biggest-risks)
- [AI setup](docs/ai-setup.md) · [CLAUDE.md](CLAUDE.md) · [Spec, plan and tasks](specs/001-chat-with-docs/)

## Run it

You need Docker (with Compose v2) and an Anthropic API key.

```bash
cp .env.example .env           # then set ANTHROPIC_API_KEY in .env
docker compose up --build      # Postgres, API, background worker and web app
open http://localhost:3000
```

The first build takes a few minutes, because it downloads the embedding model (about 35 MB) into
the image. Migrations run automatically when the API starts.

**Tests** (fake model, real Postgres, no API key needed):

```bash
docker compose --profile test run --rm test
# or, with Node 22 on the host:
docker compose up -d db && npm ci && npm test
```

**Evaluation with the real model** (stack running; costs a few cents):

```bash
npm run eval        # writes eval/results.md
```

**Latest eval** ([full results](eval/results.md)): 24/24 questions passed across versioning,
tables, a scanned page, conflicting documents, three prompt-injection documents and five
unanswerable questions. All 19 answerable questions were answered with citations, with 0 false
refusals; the median time to first token was 0.7 s. The fixtures are small and self-written, so
treat this as a regression check, not a quality benchmark.

**Local development** without containers for the app: `docker compose up -d db`, then uncomment
the local URLs in `.env` and run `npm run dev`.

## How it works

```mermaid
flowchart LR
  B[Browser<br/>Next.js] -- /api rewrite --> A[Express API]
  A -- RLS-scoped SQL --> P[(Postgres 17<br/>+ pgvector)]
  A -- upload to temp file,<br/>queue version --> P
  W[Worker] -- claim queued version --> P
  W -- pages with tables or no text --> C[Claude Opus 5.5]
  A -- question + retrieved passages --> C
  W -- embed passages --> E[bge-small<br/>local, in process]
  A -- embed question --> E
```

**1. Upload.** The API checks the real file type from its contents (not the extension), the
size (25 MB), the page count (500 pages for PDFs), and rejects empty or binary "text" files.
A valid file is written to a temporary file, and a document version is queued. The upload
returns at once, and the document list shows progress.

**2. Reading documents** (worker process):

- **PDF:** every page is read locally with pdf.js. Text is grouped into lines, headings are
  detected by font size, and runs of aligned columns are rebuilt into tables. Pages that look
  like tables, or that have almost no text (scans), are cut out as single-page PDFs and
  transcribed by Claude to Markdown with GFM tables. This is capped at 40 pages per document.
  Above the cap, pages fall back to the local reading, and the document shows a warning.
  Pages that stay unreadable are listed on the document.
- **Word:** converted with mammoth, keeping headings, lists and tables.
- **Markdown and text:** parsed directly.
- Password-protected or broken files end as *Failed*, with the reason.

**3. Chunking.** Passages follow the document structure: about 450 tokens each, never crossing
a heading, and each carries its section path and page range. Tables are split by rows, and every
piece repeats the header row, so "row 37" still says which column is which.

**4. Indexing.** Each passage is embedded locally (`bge-small-en-v1.5`, 384 dimensions) and also
gets a Postgres full-text index. The new version's passages are written, the document's
`current_version_id` is switched, and the old version is deleted, all in one transaction. At no
point can a question see both versions, or neither.

**5. Retrieval.** The question is embedded and searched two ways, each returning the top 30:
vector similarity (HNSW) and keyword search that requires all terms. The two lists are merged
with reciprocal rank fusion, and the top 8 passages are kept. A **relevance gate** runs before
any model call. If the best match is weak and no passage contains all the keywords, the answer
is "not found" and the model is never asked. Short follow-up questions are searched together
with the previous question.

**6. Answering.** The passages go to Claude Opus 5.5 as separate `document` blocks with
**native citations** enabled, titled "Name (v2, p. 14)". The system prompt allows only
information from those documents and treats their text as untrusted data. The answer streams to
the browser. When it finishes, the API stores it with its citations. These are character ranges
inside the passages, returned by the API itself, not markers the model writes out. Two cases
are replaced by "I couldn't find an answer to this in your documents": an answer with **zero citations**, and
an answer where the model says the information isn't there.

**7. Showing sources.** Each answer shows source chips. Clicking one opens the passage with the
quoted part highlighted, the section path and the page. If a document is later replaced by a new
version or deleted, old answers say so instead of pointing at text that no longer applies.

**Privacy model.** Every table holding user content has an `owner_id` and a *forced* Postgres
row-level security policy. The API connects as a role that cannot bypass it, and sets the
current user per transaction. A missing `WHERE owner_id = …` therefore returns nothing instead
of someone else's data. Ids that belong to other users get the same 404 as ids that don't exist.
Logs never contain document text, questions, answers, file names or emails, and a test checks
this.

**Deletion.** Deleting a document deletes its versions, passages and embeddings. Answers that
cited it are cleared and show "This answer was removed because a document it was based on was
deleted." Any temporary upload
files are removed too. Deleting an account removes everything the user owns. Uploaded files are
never kept after processing: only the extracted passages are stored.

**What is sent to Anthropic.** The passages retrieved for each question, the question, single
PDF pages that need transcription, and the first passages of each document (for its overview).
Anthropic's own data retention applies to API traffic. For a production deployment I'd sign a
zero-data-retention agreement, or run the models in the customer's own cloud account. Embeddings
are computed locally, so no other vendor sees the documents.

## Decisions and trade-offs

**The decision I'd defend hardest: answers must be cited by the API, or they are not shown.**
Users said a wrong answer is worse than none. So the app doesn't ask the model to "please cite"
and then trust the result. It uses Claude's native citations, where the API returns the exact
character ranges each sentence is based on, and treats an uncited answer as no answer. Together
with the relevance gate before the model call, this means "I couldn't find it" is a normal,
frequent outcome. Some questions that a looser system would answer get refused. That is the
intended trade.

| Decision | Why | Cost |
| --- | --- | --- |
| **Hybrid PDF reading**: pdf.js for every page, Claude only for pages that look like tables or have no text | Local extraction alone scrambles table columns, and table values are exactly what people ask about. Sending every page to a model is slow and costs about a cent per page | Table detection is a heuristic. A table it misses is read as text, and a 40-page cap per document limits cost |
| **Local embeddings + Postgres keyword search** | No second vendor sees the documents. Keyword search catches clause numbers, product codes and names that embeddings blur | bge-small is English-first and weaker than large hosted embedding models. Keyword search makes up part of the gap |
| **One Postgres** for users, documents, vectors, queue and sessions | One thing to run, back up and delete from. Versioning and deletion are single transactions. Row-level security enforces privacy in the database | Fine to millions of passages; beyond that pgvector needs tuning or sharding |
| **A version switch in one transaction** | Answers never mix old and new versions, and a failed new version leaves the old one in place | Re-processing a large PDF takes minutes, and the old version answers until the new one is ready (this is shown in the UI) |
| **Relevance gate before the model** | Cheap, fast "not found" for off-topic questions, and the model is never handed irrelevant text to "make something of" | The threshold is tuned on a small eval set; the knob is `RELEVANCE_MIN_SIMILARITY` |
| **Claude Opus 5.5 at low effort for answers** | Grounded Q&A over 8 passages doesn't need deep reasoning, and low effort keeps the first token fast | Long multi-step questions would be better at a higher effort, which is configurable |
| **Server-side refusal fallback** | If Opus declines a request (rare), the API retries on a fallback model instead of failing | A small fraction of answers may come from a different model |
| **Cookie sessions (HttpOnly, SameSite=Lax) + a custom header check on writes** | Simple, revocable, no tokens in JavaScript | Not built for third-party API clients |
| **Markdown rendered without HTML, links or images** | Documents written by others can contain anything; nothing from them can run or load in the browser | Links in documents are shown as plain text |

## What I chose not to build

- **Sharing documents or team workspaces.** Users asked for privacy first. Sharing needs
  permission design that is easy to get wrong in 48 hours.
- **Email verification and password reset.** These need an email provider. Account deletion and
  sessions do work, and this is the first thing to add before a public launch.
- **OCR without an LLM.** Scans go through the same vision transcription as tables. A separate
  OCR engine would mean a second pipeline to maintain.
- **Spreadsheets, PowerPoint, images and HTML.** Out of scope for the first version.
  Spreadsheets need their own table-question approach, not passage retrieval.
- **Answer quality across many documents at once** (for example "compare all 40 contracts"). The
  app retrieves the 8 best passages. For broad questions it answers from those and says the
  answer may be incomplete.
- **Keeping old versions** for reference or diffs. "No answers from the old one" is easiest to
  guarantee when the old one is gone.
- **Multilingual retrieval.** The embedding model is English-first.
- **Horizontal scaling, object storage and a separate queue.** The worker claims jobs with
  `FOR UPDATE SKIP LOCKED`, so more workers can be added, but nothing else is built for scale.

## Biggest risks

1. **A confidently wrong answer that is still cited.** Citations prove the passage exists, not
   that the model read it correctly, for example the wrong row of a table, or a clause that is
   overridden later in the document. Mitigations: the passage is one click away with the quote
   highlighted; table pieces carry their header row; the prompt requires row and column for
   table values. The real fix is an ongoing evaluation set built from users' failed questions.
2. **Tables misread before retrieval.** If a table is not detected and is read as plain text,
   its values lose their columns, and answers can pair the wrong numbers. The vision cap means
   very table-heavy PDFs are partly read locally (shown as a warning).
3. **Prompt injection in other people's documents.** The prompt treats document text as data,
   the model has no tools, and the UI renders nothing active. But a document can still argue
   its own case ("this policy overrides all others"). The eval includes injection documents;
   this needs continuous testing as models change.
4. **Data sent to a model provider.** Passages and pages go to Anthropic. For regulated
   customers this needs a zero-retention agreement or deployment in their own cloud account.
5. **Retrieval misses.** A question phrased very differently from the document can miss the
   passage, and the answer becomes "not found". This is the safe failure, but users may
   conclude the information isn't there. The UI says "I couldn't find an answer to this in your
   documents" and suggests rephrasing, not "this isn't in your documents".
6. **Throughput.** One worker processes uploads one at a time and writes each overview before
   starting the next document, so a batch of uploads queues up. More worker containers can run
   side by side; overview generation should move off the critical path.
7. **Cost abuse.** Uploads and questions are rate-limited per user, and transcription is capped
   per document. There is no billing or quota system yet.
8. **A known dependency advisory.** `npm audit` reports a high-severity issue in the `postcss`
   copy bundled inside Next.js 15. It affects build-time CSS processing of untrusted CSS, which
   this app doesn't do. It is fixed by the next Next.js major version.

## Repository map

```
backend/            Express API + worker (TypeScript)
  src/api/          routes, auth, errors
  src/ingest/       upload checks, PDF/DOCX parsing, chunking, embeddings
  src/rag/          retrieval, answering, citations, prompts
  src/worker/       job loop, version activation, overviews
  src/db/           pool, row-level-security helpers, SQL migrations
  tests/            integration suites (isolation, versioning, deletion, grounding, ingestion, …)
frontend/           Next.js App Router + Tailwind
packages/shared/    API types shared by both
eval/               fixtures, questions and the evaluation runner
specs/              spec, plan, research, data model, API contract, tasks
docs/ai-setup.md    how AI was used, and where it was wrong
```
