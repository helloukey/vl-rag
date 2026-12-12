# Data Model: Chat With Your Documents

Single PostgreSQL 17 database with pgvector. All IDs are UUID v7 (time-ordered). Every table
marked **RLS** has `owner_id uuid not null references users(id) on delete cascade`, RLS enabled
and forced, and policy `owner_id = nullif(current_setting('app.user_id', true), '')::uuid` for all
commands (an unset user matches no rows). The worker claims jobs only through the
`SECURITY DEFINER` function `claim_next_version()`, then works inside the owner's scope.

## users

| Field | Type | Rules |
|---|---|---|
| id | uuid pk | |
| email | citext unique | valid email, ≤ 254 chars, stored lower-cased |
| password_hash | text | argon2id; password 10–128 chars |
| created_at | timestamptz | |

Not under RLS (read by auth before a user is known). Deleting a user cascades to everything.

## sessions

| Field | Type | Rules |
|---|---|---|
| token_hash | bytea pk | SHA-256 of the cookie token; raw token never stored |
| user_id | uuid fk → users, cascade | |
| expires_at | timestamptz | now + 7 days; expired rows ignored and purged |
| created_at | timestamptz | |

## documents (RLS)

| Field | Type | Rules |
|---|---|---|
| id | uuid pk | |
| owner_id | uuid | |
| name | text | 1–200 chars; defaults to file name without extension |
| current_version_id | uuid fk → document_versions, null, `deferrable` | null until first version is ready |
| created_at / updated_at | timestamptz | |

Index: `(owner_id, lower(name))` for the "same name" check (FR-023); names are not unique.

**Derived display status** (the values of `DocumentSummary.status` in contracts/api.md, the single
source of truth):

| Status | Condition |
|---|---|
| `processing` | no current version; a version is queued/processing |
| `failed` | no current version; the only version failed |
| `ready` | current version set; no newer version pending or failed since |
| `ready_new_version_processing` | current version set; a newer version is queued/processing |
| `ready_new_version_failed` | current version set; the newest version failed |

Warnings (unreadable pages, vision cap) are a separate field on the version, not a status.

## document_versions (RLS) — also the ingestion job queue

| Field | Type | Rules |
|---|---|---|
| id | uuid pk | |
| owner_id | uuid | |
| document_id | uuid fk → documents, cascade | |
| version_number | int | unique `(document_id, version_number)`; max + 1 at upload |
| original_filename | text | display only |
| mime_type | text | one of pdf, docx, text/plain, text/markdown (checked by magic bytes) |
| size_bytes | int | ≤ 25 MB |
| page_count | int null | PDFs ≤ 500 |
| status | enum `queued, processing, ready, failed` | see transitions |
| error_code | text null | `unsupported_type, too_large, too_many_pages, encrypted, unreadable_file, no_text, internal` |
| warnings | jsonb | e.g. `{unreadable_pages:[3,4], vision_cap_reached:true}` |
| overview | jsonb null | `{summary, topics[], suggested_questions[3..5]}` |
| temp_path | text null | upload location; cleared and file deleted when processing ends |
| attempts | int | ≤ 3 |
| lease_expires_at | timestamptz null | worker lease |
| created_at / processed_at | timestamptz | |

**State transitions**

```text
queued ──claim──▶ processing ──success──▶ ready ──(activation tx)──▶ current; previous version deleted
   ▲                 │
   └──lease expired──┤ (attempts < 3)
                     └──error / attempts = 3──▶ failed (previous current version untouched)
```

Activation transaction: `SELECT … FROM documents WHERE id = $1 FOR UPDATE` (abort if gone) →
set `current_version_id` → `DELETE` previous version (cascade passages) → citations of it become
superseded (their `passage_id` is set null by FK; `document_id` remains).

## passages (RLS)

| Field | Type | Rules |
|---|---|---|
| id | uuid pk | |
| owner_id | uuid | |
| version_id | uuid fk → document_versions, cascade | |
| document_id | uuid | denormalised for the current-version join |
| ordinal | int | order within version |
| kind | enum `text, table` | |
| section_path | text | e.g. "4 Termination › 4.2 Notice" |
| page_start / page_end | int null | null for DOCX/TXT/MD |
| source | enum `text_layer, vision, docx, plain` | how it was extracted |
| content | text | Markdown; ≤ ~450 tokens |
| embedding | vector(384) | bge-small-en-v1.5, normalised |
| tsv | tsvector generated (`english`, content + section_path) | |

Indexes: HNSW on `embedding` (`vector_cosine_ops`), GIN on `tsv`, btree `(owner_id, document_id)`.
**Retrieval invariant**: every search joins `documents d ON d.current_version_id = p.version_id`.

## conversations (RLS)

| Field | Type | Rules |
|---|---|---|
| id | uuid pk | |
| owner_id | uuid | |
| title | text | first question truncated to 80 chars |
| document_scope | uuid[] null | null = all documents; ids that no longer exist are ignored |
| created_at / updated_at | timestamptz | |

## messages (RLS)

| Field | Type | Rules |
|---|---|---|
| id | uuid pk | |
| owner_id | uuid | |
| conversation_id | uuid fk → conversations, cascade | |
| role | enum `user, assistant` | |
| content | text | user question ≤ 2,000 chars; empty when redacted |
| status | enum `complete, not_found, error, redacted` | assistant only |
| created_at | timestamptz | |

Redaction: deleting a document sets `content = ''`, `status = 'redacted'` on every assistant
message with a citation to that document, in the same transaction as the delete.

## citations (RLS)

| Field | Type | Rules |
|---|---|---|
| id | uuid pk | |
| owner_id | uuid | |
| message_id | uuid fk → messages, cascade | |
| ordinal | int | order in the answer |
| answer_start / answer_end | int | char span in the answer text the citation supports |
| passage_id | uuid fk → passages, **on delete set null** | |
| document_id | uuid fk → documents, **on delete set null** | |
| version_number | int | as cited |
| page_start / page_end | int null | as cited |
| quote_start / quote_end | int | char span of `cited_text` within the passage, for highlighting |

No passage text or document name is copied into citations. Display state is derived:

| passage_id | document_id | State shown |
|---|---|---|
| set | set | live: name, version, page, passage with highlighted quote |
| null | set | "from a superseded version (vN)", no text |
| null | null | "source deleted", no text |
