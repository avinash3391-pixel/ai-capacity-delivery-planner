CREATE TABLE manager_planning_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id text NOT NULL UNIQUE REFERENCES teams (id),
  planning_start_date date,
  planning_end_date date,
  hours_per_workday numeric CHECK (hours_per_workday > 0 AND hours_per_workday <= 24),
  workdays_per_week integer CHECK (workdays_per_week BETWEEN 1 AND 7),
  target_work_item_id text,
  target_date date,
  current_sprint_name text,
  reason text NOT NULL CHECK (length(trim(reason)) > 0),
  actor text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (planning_start_date IS NULL OR planning_end_date IS NULL OR planning_start_date <= planning_end_date)
);

ALTER TABLE manager_planning_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE manager_planning_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY manager_planning_settings_team_isolation ON manager_planning_settings
  USING (team_id = current_setting('app.team_id', true))
  WITH CHECK (team_id = current_setting('app.team_id', true));
