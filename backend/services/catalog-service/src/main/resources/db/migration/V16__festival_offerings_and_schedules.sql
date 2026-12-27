-- Plan 02 Phase 6 (A7, X10): extend catalog.offerings & catalog.offering_schedules for local festivals.
-- Reuses existing tables; NO CREATE TABLE IF NOT EXISTS.

DO $$
DECLARE
  con_name text;
BEGIN
  FOR con_name IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'catalog'
      AND t.relname = 'offerings'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ~* '\mstatus\M'
  LOOP
    EXECUTE format('ALTER TABLE catalog.offerings DROP CONSTRAINT %I', con_name);
  END LOOP;
END $$;

ALTER TABLE catalog.offerings
  ADD CONSTRAINT offerings_status_check
    CHECK (status IN ('DRAFT','PUBLISHED','HIDDEN','ARCHIVED','CANCELLED'));

ALTER TABLE catalog.offerings
  ADD COLUMN source_url text,
  ADD COLUMN verified_at timestamptz,
  ADD COLUMN lunar_note text,
  ADD COLUMN cancel_reason text,
  ADD COLUMN cancelled_at timestamptz;

ALTER TABLE catalog.offering_schedules
  ADD COLUMN status varchar(16) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','CANCELLED')),
  ADD COLUMN cancel_reason text,
  ADD COLUMN cancelled_at timestamptz;

DO $$
DECLARE
  con_name text;
BEGIN
  FOR con_name IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'catalog'
      AND t.relname = 'offering_schedules'
      AND c.contype = 'u'
      AND pg_get_constraintdef(c.oid) LIKE '%offering_id%'
      AND pg_get_constraintdef(c.oid) LIKE '%starts_at%'
  LOOP
    EXECUTE format('ALTER TABLE catalog.offering_schedules DROP CONSTRAINT %I', con_name);
  END LOOP;
END $$;

CREATE UNIQUE INDEX offering_schedules_active_start_uidx
  ON catalog.offering_schedules (offering_id, starts_at)
  WHERE status = 'ACTIVE';
