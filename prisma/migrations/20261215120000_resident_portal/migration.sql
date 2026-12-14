-- Resident portal redesign: office classification, boundary history, card sharing,
-- Community Alerts topics and "Who can help me?" topics.

-- Office classification -------------------------------------------------------------------------
CREATE TYPE "OfficeBranch" AS ENUM ('EXECUTIVE', 'LEGISLATIVE', 'JUDICIAL', 'OTHER');
CREATE TYPE "OfficeRepresentation" AS ENUM ('DIRECT', 'STATEWIDE', 'NATIONAL_LEADERSHIP', 'JUDICIAL');

-- branch and representation stay null until an admin or the backfill script sets them; the API
-- derives a value from the office name and jurisdiction while they are null.
ALTER TABLE "offices"
  ADD COLUMN "branch" "OfficeBranch",
  ADD COLUMN "representation" "OfficeRepresentation",
  ADD COLUMN "next_election" DATE,
  ADD COLUMN "last_verified_at" TIMESTAMPTZ(3);

-- Shared Civic Card ----------------------------------------------------------------------------
ALTER TABLE "users"
  ADD COLUMN "share_show_name" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "share_show_place" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "share_show_districts" BOOLEAN NOT NULL DEFAULT true;

-- Community Alerts topics ----------------------------------------------------------------------
CREATE TYPE "AlertTopic" AS ENUM ('EMERGENCY', 'GOVERNMENT', 'WEATHER', 'TRANSPORTATION', 'SCHOOLS', 'PUBLIC_WORKS', 'PUBLIC_HEALTH', 'ELECTIONS', 'COMMUNITY');
CREATE TYPE "AlertTopicChannel" AS ENUM ('IN_APP', 'EMAIL', 'PUSH', 'SMS');

CREATE TABLE "alert_topic_preferences" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "topic" "AlertTopic" NOT NULL,
    "channel" "AlertTopicChannel" NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "alert_topic_preferences_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "alert_topic_preferences_user_id_topic_channel_key" ON "alert_topic_preferences"("user_id", "topic", "channel");
ALTER TABLE "alert_topic_preferences" ADD CONSTRAINT "alert_topic_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- "Who can help me?" ---------------------------------------------------------------------------
CREATE TYPE "HelpTopic" AS ENUM ('IMMIGRATION', 'HOUSING', 'EDUCATION', 'HEALTH', 'BUSINESS', 'ROADS', 'SAFETY', 'TAXES', 'COMMUNITY_ASSISTANCE');

CREATE TABLE "help_topic_offices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "topic" "HelpTopic" NOT NULL,
    "jurisdiction_id" UUID NOT NULL,
    "office_id" UUID NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 100,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "help_topic_offices_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "help_topic_offices_topic_office_id_key" ON "help_topic_offices"("topic", "office_id");
CREATE INDEX "help_topic_offices_jurisdiction_id_topic_idx" ON "help_topic_offices"("jurisdiction_id", "topic");
ALTER TABLE "help_topic_offices" ADD CONSTRAINT "help_topic_offices_jurisdiction_id_fkey" FOREIGN KEY ("jurisdiction_id") REFERENCES "jurisdictions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "help_topic_offices" ADD CONSTRAINT "help_topic_offices_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "offices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Boundary history -----------------------------------------------------------------------------
CREATE TABLE "jurisdiction_boundary_history" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "jurisdiction_id" UUID NOT NULL,
    "effective_date" DATE NOT NULL,
    "superseded_on" DATE NOT NULL,
    "vintage" VARCHAR(20),
    "source_id" UUID NOT NULL,
    "geom" geometry(MultiPolygon, 4326) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "jurisdiction_boundary_history_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "jurisdiction_boundary_history_jurisdiction_id_effective_date_key" ON "jurisdiction_boundary_history"("jurisdiction_id", "effective_date");
ALTER TABLE "jurisdiction_boundary_history" ADD CONSTRAINT "jurisdiction_boundary_history_jurisdiction_id_fkey" FOREIGN KEY ("jurisdiction_id") REFERENCES "jurisdictions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- "TIGER2025" -> 2025-01-01: TIGER/Line vintages describe boundaries as of January 1.
CREATE OR REPLACE FUNCTION boundary_effective_date(vintage text) RETURNS date
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN vintage ~ '\d{4}-\d{2}-\d{2}' THEN substring(vintage from '\d{4}-\d{2}-\d{2}')::date
    WHEN vintage ~ '(19|20)\d{2}' THEN make_date(substring(vintage from '(?:19|20)\d{2}')::int, 1, 1)
    ELSE NULL
  END
$$;

-- When a new boundary replaces the old one, keep the old shape. Same-vintage reloads are not
-- history (they correct the current shape), so they are not archived.
CREATE OR REPLACE FUNCTION jurisdictions_archive_boundary() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
DECLARE
  old_effective date := boundary_effective_date(OLD.boundary_vintage);
  new_effective date := COALESCE(boundary_effective_date(NEW.boundary_vintage), current_date);
BEGIN
  IF OLD.boundary IS NULL OR old_effective IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.boundary IS NOT NULL AND old_effective >= new_effective THEN
    RETURN NEW;
  END IF;
  IF NEW.boundary IS NOT NULL AND ST_Equals(OLD.boundary, NEW.boundary) THEN
    RETURN NEW;
  END IF;
  INSERT INTO jurisdiction_boundary_history
    (jurisdiction_id, effective_date, superseded_on, vintage, source_id, geom)
  VALUES (OLD.id, old_effective, new_effective, OLD.boundary_vintage, OLD.source_id, OLD.boundary)
  ON CONFLICT (jurisdiction_id, effective_date) DO NOTHING;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS jurisdictions_archive_boundary ON jurisdictions;
CREATE TRIGGER jurisdictions_archive_boundary
  BEFORE UPDATE OF boundary, boundary_vintage ON jurisdictions
  FOR EACH ROW
  WHEN (OLD.boundary_vintage IS DISTINCT FROM NEW.boundary_vintage)
  EXECUTE FUNCTION jurisdictions_archive_boundary();
