-- Learning loop: what the engine predicted for an epic and when it actually completed.
CREATE TABLE forecast_predictions (
  id bigserial PRIMARY KEY,
  team_id text NOT NULL REFERENCES teams (id),
  epic_id text NOT NULL,
  input_hash text NOT NULL,
  engine_version text NOT NULL,
  as_of_date date NOT NULL,
  target_date date,
  predicted_completion date,
  p50 date,
  p85 date,
  verdict text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (team_id, epic_id, input_hash, engine_version)
);
CREATE INDEX forecast_predictions_epic ON forecast_predictions (team_id, epic_id, as_of_date);

CREATE TABLE delivery_outcomes (
  team_id text NOT NULL REFERENCES teams (id),
  epic_id text NOT NULL,
  completed_date date NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, epic_id)
);

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['forecast_predictions', 'delivery_outcomes'] LOOP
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
