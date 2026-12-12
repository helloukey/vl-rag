-- Principle II: isolation enforced in the data layer.
-- The application connects as app_user (created by migrate.ts with a password from env):
-- not a superuser, not the table owner, no BYPASSRLS. Every owned table has forced RLS.

GRANT USAGE ON SCHEMA public TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  users, sessions, documents, document_versions, passages, conversations, messages, citations
  TO app_user;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['documents','document_versions','passages','conversations','messages','citations']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY owner_isolation ON %I FOR ALL TO app_user
         USING (owner_id = nullif(current_setting(''app.user_id'', true), '''')::uuid)
         WITH CHECK (owner_id = nullif(current_setting(''app.user_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;

-- The worker must find work before it knows whose work it is. This narrow function
-- (runs as the migrator, bypassing RLS) claims exactly one job and returns only the
-- fields needed to continue inside the owner's RLS scope.
CREATE FUNCTION claim_next_version(lease interval)
RETURNS TABLE (version_id uuid, owner_id uuid, document_id uuid, temp_path text, mime_type text,
               original_filename text, attempts int)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  UPDATE document_versions v
     SET status = 'processing',
         lease_expires_at = now() + lease,
         attempts = v.attempts + 1
   WHERE v.id = (
     SELECT id FROM document_versions
      WHERE (status = 'queued')
         OR (status = 'processing' AND lease_expires_at < now() AND attempts < 3)
      ORDER BY created_at
      LIMIT 1
      FOR UPDATE SKIP LOCKED)
  RETURNING v.id, v.owner_id, v.document_id, v.temp_path, v.mime_type, v.original_filename, v.attempts;
$$;

-- Versions whose lease expired after the last attempt: mark failed so they never hang.
CREATE FUNCTION fail_exhausted_versions()
RETURNS TABLE (version_id uuid, temp_path text)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  UPDATE document_versions
     SET status = 'failed', error_code = 'internal', lease_expires_at = NULL
   WHERE status = 'processing' AND lease_expires_at < now() AND attempts >= 3
  RETURNING id, temp_path;
$$;

-- Orphan sweep (Principle VI): upload files still referenced by a version row.
CREATE FUNCTION list_live_temp_paths()
RETURNS SETOF text
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT temp_path FROM document_versions WHERE temp_path IS NOT NULL $$;

REVOKE ALL ON FUNCTION claim_next_version(interval), fail_exhausted_versions(), list_live_temp_paths() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_next_version(interval), fail_exhausted_versions(), list_live_temp_paths() TO app_user;
