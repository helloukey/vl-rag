# HTTP API Contract (Express backend, served to the browser at `/api` via Next.js rewrites)

Conventions

- JSON in/out unless noted. Request/response schemas are defined once as Zod schemas in
  `packages/shared` and used by both backend validation and frontend types.
- Auth: session cookie `sid` (HttpOnly, SameSite=Lax, Secure in production). Every endpoint except
  `POST /auth/signup` and `POST /auth/login` requires it → otherwise `401 unauthenticated`.
- CSRF: every non-GET request must send `X-Requested-With: fetch`, else `403 csrf`.
- Ownership: any id that does not belong to the caller returns **`404 not_found`**, identical to a
  non-existent id (FR-006).
- Error body: `{ "error": { "code": string, "message": string } }`. Messages never contain
  document text.
- Rate limits answer `429 rate_limited` with `Retry-After`.

## Auth & account

| Method & path | Body | Success | Errors |
|---|---|---|---|
| `POST /auth/signup` | `{email, password}` | `201 {user:{id,email}}` + cookie | `400 invalid_input`, `400 signup_failed` (generic, also for taken email), `429` |
| `POST /auth/login` | `{email, password}` | `200 {user}` + cookie | `401 invalid_credentials` (generic), `429` |
| `POST /auth/logout` | – | `204`, session row deleted, cookie cleared | |
| `GET /auth/me` | – | `200 {user}` | `401` |
| `DELETE /account` | `{password}` | `204`, all data deleted, cookie cleared | `401 invalid_credentials` |

## Documents

`DocumentSummary`:
```json
{ "id": "uuid", "name": "Supplier Contract",
  "status": "processing | ready | failed | ready_new_version_processing | ready_new_version_failed",
  "currentVersion": { "number": 2, "pageCount": 48, "processedAt": "iso", "warnings": {} } | null,
  "pendingVersion": { "number": 3, "status": "queued|processing|failed", "errorCode": "string|null" } | null,
  "updatedAt": "iso" }
```

| Method & path | Body | Success | Errors |
|---|---|---|---|
| `GET /documents` | – | `200 {documents: DocumentSummary[]}` | |
| `POST /documents` | multipart: `file`, optional `name`, optional `asNewDocument=true` | `202 {document: DocumentSummary}` | `409 name_exists {documentId}` when a document with the same name exists and `asNewDocument` is not set; `400 unsupported_type`, `413 too_large`, `400 too_many_pages`, `400 empty_file`, `429` |
| `POST /documents/:id/versions` | multipart: `file` | `202 {document}` | as above, `404`; `409 version_pending` if a version is already queued/processing |
| `GET /documents/:id` | – | `200 {document: DocumentSummary, overview: {summary, topics[], suggestedQuestions[]} \| null, versions: [{number, status, errorCode, createdAt}]}` | `404` |
| `DELETE /documents/:id` | – | `204` (document, all versions, passages, embeddings removed; citing answers redacted) | `404` |

Upload limits: 25 MB, PDF ≤ 500 pages, types PDF / DOCX / TXT / MD (checked by content, not only
extension). Only one pending version per document at a time.

## Passages (citation viewer)

| Method & path | Success | Errors |
|---|---|---|
| `GET /passages/:id` | `200 {passage:{id, documentId, documentName, versionNumber, pageStart, pageEnd, sectionPath, kind, content}}` — only for passages of a **current** version | `404` (also for superseded/deleted) |

## Conversations

| Method & path | Body | Success | Errors |
|---|---|---|---|
| `GET /conversations` | – | `200 {conversations:[{id,title,updatedAt}]}` | |
| `POST /conversations` | `{documentScope?: uuid[]}` | `201 {conversation}` | `400 invalid_input` (ids not owned are rejected as invalid) |
| `GET /conversations/:id` | – | `200 {conversation, messages: Message[]}` | `404` |
| `DELETE /conversations/:id` | – | `204` | `404` |
| `POST /conversations/:id/messages` | `{question: string (1–2000)}` | `200 text/event-stream` (below) | `404`, `400`, `409 no_ready_documents`, `429` |

`Message`:
```json
{ "id": "uuid", "role": "user|assistant", "content": "markdown",
  "status": "complete|not_found|error|redacted", "createdAt": "iso",
  "citations": [{ "ordinal": 1, "answerStart": 120, "answerEnd": 188,
     "state": "live|superseded|deleted",
     "passageId": "uuid|null", "documentId": "uuid|null", "documentName": "string|null",
     "versionNumber": 2, "pageStart": 14, "pageEnd": 14,
     "quoteStart": 40, "quoteEnd": 151 }] }
```
For `superseded` only `versionNumber` is populated besides `state`; for `deleted` nothing is.

### Answer stream (Server-Sent Events over the POST response)

| Event | Data | Notes |
|---|---|---|
| `meta` | `{userMessageId, assistantMessageId, searchedDocuments: n, notReady: [{id,name}]}` | first event; `notReady` lists documents still processing (Story 1 scenario 4) |
| `delta` | `{text}` | answer text as generated |
| `done` | `{message: Message}` | final stored message with citations; replaces streamed text. If grounding checks fail, `status` is `not_found` and content is the standard not-found text |
| `error` | `{code, message}` | `model_unavailable`, `internal`; message stored with status `error`; client offers retry |

If the relevance gate finds nothing, the stream sends `meta` then `done` with `status:not_found`
without calling the model.
