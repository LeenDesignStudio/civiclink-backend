-- Civic Map Explorer: richer district records, versioned boundaries, district follows,
-- election authorities and Census statistics.

-- Which source supplies the better boundary for the same place. A county layer or the Maryland
-- Department of Planning municipal layer outranks Census TIGER/Line (priority 0), so a TIGER
-- re-run keeps their shapes.
ALTER TABLE "sources" ADD COLUMN "boundary_priority" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "jurisdictions"
  ADD COLUMN "official_name" VARCHAR(160),
  ADD COLUMN "display_code" VARCHAR(40),
  ADD COLUMN "kind_label" VARCHAR(60),
  ADD COLUMN "boundary_source_id" UUID,
  ADD COLUMN "boundary_source_url" VARCHAR(2048),
  ADD COLUMN "boundary_effective_start" DATE,
  ADD COLUMN "boundary_verified_at" TIMESTAMPTZ(3);
ALTER TABLE "jurisdictions" ADD CONSTRAINT "jurisdictions_boundary_source_id_fkey"
  FOREIGN KEY ("boundary_source_id") REFERENCES "sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Adopted boundaries that take effect later (a redistricting plan). The current shape stays on
-- the jurisdiction until effective_start; promote_boundary_versions() then moves it into history.
CREATE TABLE "jurisdiction_boundary_versions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "jurisdiction_id" UUID NOT NULL,
    "version" VARCHAR(60) NOT NULL,
    "plan_name" VARCHAR(160),
    "effective_start" DATE NOT NULL,
    "elections_from" DATE,
    "adopted_on" DATE,
    "source_id" UUID NOT NULL,
    "source_url" VARCHAR(2048),
    "geom" geometry(MultiPolygon, 4326) NOT NULL,
    "promoted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "jurisdiction_boundary_versions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "jurisdiction_boundary_versions_jurisdiction_id_effective_start_key"
  ON "jurisdiction_boundary_versions"("jurisdiction_id", "effective_start");
ALTER TABLE "jurisdiction_boundary_versions" ADD CONSTRAINT "jurisdiction_boundary_versions_jurisdiction_id_fkey"
  FOREIGN KEY ("jurisdiction_id") REFERENCES "jurisdictions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "jurisdiction_boundary_versions" ADD CONSTRAINT "jurisdiction_boundary_versions_source_id_fkey"
  FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Archive the outgoing shape with its real start date when one is recorded.
CREATE OR REPLACE FUNCTION jurisdictions_archive_boundary() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
DECLARE
  old_effective date := COALESCE(OLD.boundary_effective_start, boundary_effective_date(OLD.boundary_vintage));
  new_effective date := COALESCE(NEW.boundary_effective_start, boundary_effective_date(NEW.boundary_vintage), current_date);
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
  VALUES (OLD.id, old_effective, new_effective, OLD.boundary_vintage,
          COALESCE(OLD.boundary_source_id, OLD.source_id), OLD.boundary)
  ON CONFLICT (jurisdiction_id, effective_date) DO NOTHING;
  RETURN NEW;
END
$$;

-- Moves every adopted version whose start has passed onto its jurisdiction. Returns the count.
CREATE OR REPLACE FUNCTION promote_boundary_versions(today date) RETURNS integer
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
DECLARE
  promoted integer := 0;
  v record;
BEGIN
  FOR v IN
    SELECT DISTINCT ON (jurisdiction_id) *
    FROM jurisdiction_boundary_versions
    WHERE promoted_at IS NULL AND effective_start <= today
    ORDER BY jurisdiction_id, effective_start DESC
  LOOP
    UPDATE jurisdictions
    SET boundary = v.geom,
        boundary_vintage = left(v.version, 20),
        boundary_effective_start = v.effective_start,
        boundary_source_id = v.source_id,
        boundary_source_url = v.source_url,
        updated_at = now()
    WHERE id = v.jurisdiction_id;
    UPDATE jurisdiction_boundary_versions SET promoted_at = now()
    WHERE jurisdiction_id = v.jurisdiction_id AND promoted_at IS NULL AND effective_start <= today;
    promoted := promoted + 1;
  END LOOP;
  RETURN promoted;
END
$$;

-- Follows of a district or place.
CREATE TABLE "district_follows" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "jurisdiction_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "district_follows_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "district_follows_user_id_jurisdiction_id_key" ON "district_follows"("user_id", "jurisdiction_id");
CREATE INDEX "district_follows_jurisdiction_id_idx" ON "district_follows"("jurisdiction_id");
ALTER TABLE "district_follows" ADD CONSTRAINT "district_follows_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "district_follows" ADD CONSTRAINT "district_follows_jurisdiction_id_fkey"
  FOREIGN KEY ("jurisdiction_id") REFERENCES "jurisdictions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The office that runs elections for a state, county or municipality.
CREATE TABLE "election_authorities" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "slug" VARCHAR(120) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "jurisdiction_id" UUID NOT NULL,
    "url" VARCHAR(2048),
    "phone" VARCHAR(20),
    "polling_place_lookup_url" VARCHAR(2048),
    "source_url" VARCHAR(2048) NOT NULL,
    "last_verified_at" TIMESTAMPTZ(3),
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "election_authorities_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "election_authorities_slug_key" ON "election_authorities"("slug");
CREATE UNIQUE INDEX "election_authorities_jurisdiction_id_key" ON "election_authorities"("jurisdiction_id");
ALTER TABLE "election_authorities" ADD CONSTRAINT "election_authorities_jurisdiction_id_fkey"
  FOREIGN KEY ("jurisdiction_id") REFERENCES "jurisdictions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Census figures for a place. Each figure keeps its own source and year.
CREATE TABLE "place_stats" (
    "jurisdiction_id" UUID NOT NULL,
    "population" INTEGER,
    "population_source_name" VARCHAR(160),
    "population_source_url" VARCHAR(2048),
    "population_year" SMALLINT,
    "area_sq_mi" DOUBLE PRECISION,
    "area_source_name" VARCHAR(160),
    "area_source_url" VARCHAR(2048),
    "area_year" SMALLINT,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "place_stats_pkey" PRIMARY KEY ("jurisdiction_id")
);
ALTER TABLE "place_stats" ADD CONSTRAINT "place_stats_jurisdiction_id_fkey"
  FOREIGN KEY ("jurisdiction_id") REFERENCES "jurisdictions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The next scheduled election for a seat, and terms whose source gives only the year.
ALTER TABLE "offices"
  ADD COLUMN "next_election_type" VARCHAR(20),
  ADD COLUMN "next_election_source_url" VARCHAR(2048);
ALTER TABLE "office_terms"
  ADD COLUMN "term_end_year" SMALLINT,
  ADD COLUMN "boundary_version" VARCHAR(40);
