CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE teams (
  id text PRIMARY KEY,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Validated canonical datasets, one row per distinct input (hash); normalized read models can be derived later.
CREATE TABLE dataset_snapshots (
  id bigserial PRIMARY KEY,
  team_id text NOT NULL REFERENCES teams (id),
  input_hash text NOT NULL,
  as_of_date date,
  source text NOT NULL,
  dataset jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (team_id, input_hash)
);

CREATE TABLE plan_snapshots (
  id bigserial PRIMARY KEY,
  team_id text NOT NULL REFERENCES teams (id),
  dataset_snapshot_id bigint NOT NULL REFERENCES dataset_snapshots (id),
  epic_id text NOT NULL,
  target_date date,
  engine_version text NOT NULL,
  verdict text,
  completion_date date,
  plan jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (team_id, dataset_snapshot_id, epic_id, target_date, engine_version)
);

CREATE TABLE scenarios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id text NOT NULL REFERENCES teams (id),
  name text NOT NULL,
  operations jsonb NOT NULL,
  comparison jsonb,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE recommendations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id text NOT NULL REFERENCES teams (id),
  plan_snapshot_id bigint REFERENCES plan_snapshots (id),
  recommendation_key text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED', 'ACCEPTED', 'REJECTED', 'APPLIED', 'EXPIRED')),
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE recommendation_outcomes (
  id bigserial PRIMARY KEY,
  team_id text NOT NULL REFERENCES teams (id),
  recommendation_id uuid NOT NULL REFERENCES recommendations (id),
  predicted jsonb NOT NULL,
  actual jsonb,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_events (
  id bigserial PRIMARY KEY,
  team_id text NOT NULL REFERENCES teams (id),
  actor text NOT NULL,
  action text NOT NULL,
  subject text,
  details jsonb NOT NULL DEFAULT '{}',
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id text NOT NULL REFERENCES teams (id),
  user_id text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE conversation_turns (
  id bigserial PRIMARY KEY,
  team_id text NOT NULL REFERENCES teams (id),
  conversation_id uuid NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
  content text NOT NULL,
  evidence_hash text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE feedback (
  id bigserial PRIMARY KEY,
  team_id text NOT NULL REFERENCES teams (id),
  turn_id bigint REFERENCES conversation_turns (id) ON DELETE SET NULL,
  rating smallint NOT NULL CHECK (rating IN (-1, 1)),
  comment text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Platform-level results, not team data.
CREATE TABLE eval_runs (
  id bigserial PRIMARY KEY,
  suite text NOT NULL,
  model text,
  passed integer NOT NULL,
  total integer NOT NULL,
  report jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE knowledge_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id text NOT NULL REFERENCES teams (id),
  source text NOT NULL,
  source_id text NOT NULL,
  title text NOT NULL,
  url text,
  acl text[] NOT NULL DEFAULT '{}',
  content_hash text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (team_id, source, source_id)
);

CREATE TABLE knowledge_chunks (
  id bigserial PRIMARY KEY,
  team_id text NOT NULL REFERENCES teams (id),
  document_id uuid NOT NULL REFERENCES knowledge_documents (id) ON DELETE CASCADE,
  ordinal integer NOT NULL,
  heading text,
  content text NOT NULL,
  embedding vector(1536),
  search tsvector GENERATED ALWAYS AS (to_tsvector('english', coalesce(heading, '') || ' ' || content)) STORED,
  UNIQUE (document_id, ordinal)
);
CREATE INDEX knowledge_chunks_embedding_hnsw ON knowledge_chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX knowledge_chunks_search_gin ON knowledge_chunks USING gin (search);

CREATE TABLE work_item_embeddings (
  team_id text NOT NULL REFERENCES teams (id),
  work_item_id text NOT NULL,
  content_hash text NOT NULL,
  embedding vector(1536) NOT NULL,
  PRIMARY KEY (team_id, work_item_id)
);
CREATE INDEX work_item_embeddings_hnsw ON work_item_embeddings USING hnsw (embedding vector_cosine_ops);

CREATE TABLE outbox (
  id bigserial PRIMARY KEY,
  team_id text NOT NULL REFERENCES teams (id),
  topic text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  last_error text
);
CREATE INDEX outbox_pending ON outbox (id) WHERE dispatched_at IS NULL;

CREATE FUNCTION reject_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only';
END
$$;
CREATE TRIGGER audit_events_append_only BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation();

-- Team isolation: application roles see only rows for the team set in app.team_id for the transaction.
DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'dataset_snapshots', 'plan_snapshots', 'scenarios', 'recommendations', 'recommendation_outcomes',
    'audit_events', 'conversations', 'conversation_turns', 'feedback', 'knowledge_documents',
    'knowledge_chunks', 'work_item_embeddings', 'outbox'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY team_isolation ON %I USING (team_id = current_setting(''app.team_id'', true)) '
      'WITH CHECK (team_id = current_setting(''app.team_id'', true))',
      table_name
    );
  END LOOP;
END
$$;
