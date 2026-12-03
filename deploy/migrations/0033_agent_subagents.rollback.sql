-- Rollback of 0033_agent_subagents.sql: drop the Agent's named subagent
-- roles. Every role configured since the migration is lost, and the image
-- that reads or writes them fails without it. Apply once the previous image
-- runs.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE oma.agents DROP COLUMN subagents;
COMMIT;
