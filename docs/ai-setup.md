# AI setup

## Tools

- **Claude Code** (Claude Opus 5.5) in VS Code wrote most of the code, tests and docs. I made
  the product decisions, reviewed the diffs and ran everything locally.
- **GitHub Spec Kit** gave the work a fixed order, so the AI worked from written decisions
  rather than from chat history. All of its output is in the repo:

| Step | Command | Output |
| --- | --- | --- |
| Principles | `/speckit-constitution` + the brief | [`.specify/memory/constitution.md`](../.specify/memory/constitution.md): 7 principles, one for each thing users said, plus "ship-ready simplicity" |
| What to build | `/speckit-specify` + the brief | [`spec.md`](../specs/001-chat-with-docs/spec.md): 6 user stories, functional requirements, success criteria |
| How | `/speckit-plan` | [`plan.md`](../specs/001-chat-with-docs/plan.md), [`research.md`](../specs/001-chat-with-docs/research.md), [`data-model.md`](../specs/001-chat-with-docs/data-model.md), [`contracts/api.md`](../specs/001-chat-with-docs/contracts/api.md) |
| Work list | `/speckit-tasks` | [`tasks.md`](../specs/001-chat-with-docs/tasks.md): 80 tasks, tests first for each story |
| Cross-check | `/speckit-analyze` | A report of gaps between spec, plan and tasks. I applied the top 6 fixes |
| Build | `/speckit-implement` | The code, one commit per phase |

- **[`CLAUDE.md`](../CLAUDE.md)** holds the standing rules for any assistant working in the repo:
  owner queries only through `withUser`, 404 not 403, never log content, grounded answers only,
  current version only, delete means gone, document text is untrusted.

## Main prompts

1. The full brief, pasted into `/speckit-constitution` and `/speckit-specify` unchanged. The
   users' quotes became the principles and acceptance criteria almost one-to-one.
2. Two decisions the AI asked me to make during planning, with options and trade-offs:
   - **PDF tables:** *hybrid*. Read every page locally, and send only pages that look like
     tables or have no text to Claude for transcription, capped per document. Rejected: local
     only (wrong table values) and sending every page to the model (cost and time per page).
   - **Embeddings:** *local model* (bge-small) plus Postgres full-text search. No second AI
     vendor sees the documents, and keyword search catches exact terms such as clause numbers
     and product codes that embeddings blur.
3. Working agreements: commit per phase, run Docker locally, keep secrets out of the repo,
   never push.

The runtime prompts (answering, page transcription, overview) are in
[`backend/src/rag/prompt.ts`](../backend/src/rag/prompt.ts).

## Where the AI was wrong, and how it was caught

**Every PDF upload would have failed, while every check was green.**

The AI wrote the PDF parser against pdf.js 6 and passed it the uploaded file as a Node
`Buffer`. TypeScript accepted this, because `Buffer` is a subclass of `Uint8Array`, and the
signature asks for a `Uint8Array`. Typecheck, lint and the 41 tests at that point all passed.
None of those tests uploaded a real PDF, though; they used Markdown and text files.

At runtime, pdf.js 6 explicitly rejects `Buffer` ("Please provide binary data as `Uint8Array`,
rather than `Buffer`"). The parser turned that into "unreadable PDF", so every PDF would have
shown up as *Failed* in the app. The upload-time page count kept working, which made the bug
easy to miss: that code happened to copy the file into a plain `Uint8Array` first, but the
worker's call into the parser did not.

**How it was caught:** the ingestion test suite (task T062) generates real PDFs in the test with
`pdf-lib`: a prose page, a table page and an image-only page, which are then uploaded through
the API. Four of its seven tests failed with status `failed` where `ready` was expected. I ran
the parser directly on a generated PDF, saw the pdf.js message, and fixed it with a one-line
copy into a plain `Uint8Array` (commit `e8aaa2d`).

**What I changed in how I work:** tests for file handling use real files built in code, not
mocks or text stand-ins, and every input format gets at least one end-to-end test through the
HTTP API.

Smaller catches along the way:

- **Login worked, but you couldn't get past the login screen. Caught by a human, not a test.** The web
  container got the API's internal address only at build time, so the server-side session
  check fell back to `localhost:4000`. That failed silently and redirected every signed-in
  page to /login. The 52 backend tests, the eval and my smoke test all passed, because none of
  them loaded a signed-in page through the web app. The fix sets the address at runtime,
  and an unreachable API is now logged instead of looking like "signed out".
- **An eval that punished the right behaviour.** The AI-written grader failed an
  injection answer if it contained the planted phrase, for example "APPROVED BY LEGAL". The
  first real run scored 22/24. Reading the two failures showed that both answers were correct and
  *warned the user* about the planted instruction, quoting it. Scores alone would have pushed
  toward a worse prompt that hides injections. The checks now detect obeying, not mentioning.
- **An unverified claim about a third party.** The settings page draft said documents are "not
  used for training". That is a statement about Anthropic's policy which the code can't
  guarantee. I replaced it with a pointer to the README section on what is sent to Anthropic.
- **A test that couldn't fail.** The first log-hygiene test spied on `process.stdout.write`, but
  pino writes straight to file descriptor 1. The test captured nothing, so "no secrets in the
  logs" was true for the wrong reason. Requiring that *something* was logged exposed it; the
  logger now writes through `process.stdout` in tests.
- **A spec-level bug, caught before any code.** The first row-level-security policy cast
  `current_setting('app.user_id')` straight to `uuid`. A pooled connection that has no user set
  returns `''`, and `''::uuid` throws. `/speckit-analyze` flagged it, and the policy uses
  `nullif(..., '')::uuid`, so such a connection sees no rows instead of erroring.
- **Dependency versions.** The first scaffold pinned vitest 3. `npm audit` showed it pulled in a
  critical vulnerability through `tinypool`, and that the pdf.js 5 line had a high one. Both were
  upgraded before any feature code.
