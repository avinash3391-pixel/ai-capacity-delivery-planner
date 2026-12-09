CREATE TABLE manager_leave_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id text NOT NULL REFERENCES teams (id),
  employee_id text NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  hours_per_day numeric CHECK (hours_per_day > 0 AND hours_per_day <= 24),
  reason text NOT NULL CHECK (length(trim(reason)) > 0),
  actor text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  active boolean NOT NULL DEFAULT true,
  reconciled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (start_date <= end_date)
);

CREATE INDEX manager_leave_overrides_team_employee
  ON manager_leave_overrides (team_id, employee_id, start_date)
  WHERE active;

ALTER TABLE manager_leave_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE manager_leave_overrides FORCE ROW LEVEL SECURITY;
CREATE POLICY manager_leave_overrides_team_isolation ON manager_leave_overrides
  USING (team_id = current_setting('app.team_id', true))
  WITH CHECK (team_id = current_setting('app.team_id', true));
