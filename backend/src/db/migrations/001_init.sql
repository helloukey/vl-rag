-- Schema for DocChat. See specs/001-chat-with-docs/data-model.md.
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TYPE version_status AS ENUM ('queued', 'processing', 'ready', 'failed');
CREATE TYPE passage_kind   AS ENUM ('text', 'table');
CREATE TYPE passage_source AS ENUM ('text_layer', 'vision', 'docx', 'plain');
CREATE TYPE message_role   AS ENUM ('user', 'assistant');
CREATE TYPE message_status AS ENUM ('complete', 'not_found', 'error', 'redacted');

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         citext NOT NULL UNIQUE CHECK (char_length(email) <= 254),
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash bytea PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

CREATE TABLE documents (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name               text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  current_version_id uuid NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX documents_owner_name_idx ON documents(owner_id, lower(name));

CREATE TABLE document_versions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id          uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id       uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_number    int  NOT NULL CHECK (version_number >= 1),
  original_filename text NOT NULL,
  mime_type         text NOT NULL,
  size_bytes        int  NOT NULL CHECK (size_bytes > 0),
  page_count        int  NULL,
  status            version_status NOT NULL DEFAULT 'queued',
  error_code        text NULL,
  warnings          jsonb NOT NULL DEFAULT '{}'::jsonb,
  overview          jsonb NULL,
  temp_path         text NULL,
  attempts          int NOT NULL DEFAULT 0 CHECK (attempts <= 3),
  lease_expires_at  timestamptz NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  processed_at      timestamptz NULL,
  UNIQUE (document_id, version_number)
);
CREATE INDEX document_versions_pending_idx ON document_versions(status, created_at)
  WHERE status IN ('queued', 'processing');
CREATE INDEX document_versions_doc_idx ON document_versions(owner_id, document_id);

ALTER TABLE documents
  ADD CONSTRAINT documents_current_version_fk
  FOREIGN KEY (current_version_id) REFERENCES document_versions(id)
  ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE passages (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version_id   uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  document_id  uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  ordinal      int  NOT NULL,
  kind         passage_kind NOT NULL,
  section_path text NOT NULL DEFAULT '',
  page_start   int NULL,
  page_end     int NULL,
  source       passage_source NOT NULL,
  content      text NOT NULL,
  embedding    vector(384) NOT NULL,
  tsv          tsvector GENERATED ALWAYS AS
                 (to_tsvector('english', coalesce(section_path, '') || ' ' || content)) STORED
);
CREATE INDEX passages_embedding_idx ON passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX passages_tsv_idx ON passages USING gin (tsv);
CREATE INDEX passages_owner_doc_idx ON passages(owner_id, document_id);
CREATE INDEX passages_version_idx ON passages(version_id, ordinal);

CREATE TABLE conversations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title          text NOT NULL DEFAULT 'New conversation',
  document_scope uuid[] NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversations_owner_idx ON conversations(owner_id, updated_at DESC);

CREATE TABLE messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role            message_role NOT NULL,
  content         text NOT NULL,
  status          message_status NULL,
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX messages_conversation_idx ON messages(conversation_id, created_at);

CREATE TABLE citations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id     uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  ordinal        int  NOT NULL,
  answer_start   int  NOT NULL,
  answer_end     int  NOT NULL,
  passage_id     uuid NULL REFERENCES passages(id) ON DELETE SET NULL,
  document_id    uuid NULL REFERENCES documents(id) ON DELETE SET NULL,
  version_number int  NOT NULL,
  page_start     int  NULL,
  page_end       int  NULL,
  quote_start    int  NULL,
  quote_end      int  NULL
);
CREATE INDEX citations_message_idx ON citations(message_id, ordinal);
CREATE INDEX citations_document_idx ON citations(document_id);
CREATE INDEX citations_passage_idx ON citations(passage_id);
