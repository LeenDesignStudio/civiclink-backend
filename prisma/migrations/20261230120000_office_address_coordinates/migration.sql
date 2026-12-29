-- Map coordinates for office addresses (pins on the civic card map).
ALTER TABLE "office_addresses"
  ADD COLUMN "lat" DOUBLE PRECISION,
  ADD COLUMN "lng" DOUBLE PRECISION,
  ADD COLUMN "geocoded_at" TIMESTAMPTZ(3);

-- Both or neither, and on the globe.
ALTER TABLE "office_addresses"
  ADD CONSTRAINT "office_addresses_coordinates_check" CHECK (
    (lat IS NULL AND lng IS NULL)
    OR (lat IS NOT NULL AND lng IS NOT NULL AND lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180)
  );

-- Addresses waiting for the geocoding job.
CREATE INDEX "office_addresses_geocode_pending_idx" ON "office_addresses" ("id") WHERE "geocoded_at" IS NULL;

-- A moved address must never keep the old pin, whichever code path changed it. An update that
-- also sets geocoded_at (the geocoding job) keeps the coordinates it writes.
CREATE OR REPLACE FUNCTION office_addresses_clear_coordinates() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.street, NEW.city, NEW.state, NEW.zip) IS DISTINCT FROM (OLD.street, OLD.city, OLD.state, OLD.zip)
     AND NEW.geocoded_at IS NOT DISTINCT FROM OLD.geocoded_at THEN
    NEW.lat := NULL;
    NEW.lng := NULL;
    NEW.geocoded_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "office_addresses_clear_coordinates"
  BEFORE UPDATE OF street, city, state, zip ON "office_addresses"
  FOR EACH ROW EXECUTE FUNCTION office_addresses_clear_coordinates();
