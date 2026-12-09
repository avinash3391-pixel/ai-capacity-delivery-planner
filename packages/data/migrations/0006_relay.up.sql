-- Relay: one planning workspace per team (team-isolated) and the shared cross-team capacity exchange.
CREATE TABLE relay_workspaces (
  team_id text PRIMARY KEY REFERENCES teams (id),
  state jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE relay_workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE relay_workspaces FORCE ROW LEVEL SECURITY;
CREATE POLICY relay_workspaces_team_isolation ON relay_workspaces
  USING (team_id = current_setting('app.team_id', true))
  WITH CHECK (team_id = current_setting('app.team_id', true));

-- Requests, proposals and loans are visible to every team by design; identities are masked by the API.
CREATE TABLE relay_exchange (
  id text PRIMARY KEY CHECK (id = 'network'),
  state jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
