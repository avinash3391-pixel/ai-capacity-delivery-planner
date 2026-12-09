CREATE TABLE manager_membership_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id text NOT NULL REFERENCES teams (id),
  employee_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('INCLUDE', 'EXCLUDE')),
  reason text NOT NULL CHECK (length(trim(reason)) > 0),
  actor text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX manager_membership_overrides_active_employee
  ON manager_membership_overrides (team_id, employee_id)
  WHERE active;

ALTER TABLE manager_membership_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE manager_membership_overrides FORCE ROW LEVEL SECURITY;
CREATE POLICY manager_membership_overrides_team_isolation ON manager_membership_overrides
  USING (team_id = current_setting('app.team_id', true))
  WITH CHECK (team_id = current_setting('app.team_id', true));
