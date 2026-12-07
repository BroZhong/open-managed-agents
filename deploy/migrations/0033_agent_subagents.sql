-- Persist the named subagent roles configured on an Agent (#362). NULL means
-- the Agent has none, as before this column existed.
ALTER TABLE oma.agents ADD COLUMN IF NOT EXISTS subagents JSONB;

DO $migration$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'oma_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE oma.agents TO oma_app;
  END IF;
END;
$migration$;
