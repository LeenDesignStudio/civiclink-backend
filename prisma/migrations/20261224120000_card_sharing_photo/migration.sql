-- My Civic Card redesign: granular sharing choices and a resident profile photo.

-- Granular card sharing ------------------------------------------------------------------------
-- share_show_place splits into state, county and municipality; share_show_districts into the four
-- district choices. Photo and representatives are new and start hidden for everyone.
ALTER TABLE "users"
  ADD COLUMN "share_show_photo" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "share_show_state" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "share_show_county" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "share_show_municipality" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "share_show_congressional_district" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "share_show_state_legislative_district" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "share_show_county_council_district" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "share_show_school_district" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "share_show_representatives" BOOLEAN NOT NULL DEFAULT false;

UPDATE "users" SET
  "share_show_state" = "share_show_place",
  "share_show_county" = "share_show_place",
  "share_show_municipality" = "share_show_place",
  "share_show_congressional_district" = "share_show_districts",
  "share_show_state_legislative_district" = "share_show_districts",
  "share_show_county_council_district" = "share_show_districts",
  "share_show_school_district" = "share_show_districts";

-- showPlace and showDistricts are now derived from the columns above.
ALTER TABLE "users"
  DROP COLUMN "share_show_place",
  DROP COLUMN "share_show_districts";

-- Profile photo --------------------------------------------------------------------------------
-- One photo per resident. "key" is random and changes on every upload, so the public URL
-- (/media/profile-photos/{key}) cannot be guessed and an old URL stops working once replaced.
CREATE TABLE "user_photos" (
    "user_id" UUID NOT NULL,
    "key" VARCHAR(40) NOT NULL,
    "content_type" VARCHAR(20) NOT NULL,
    "bytes" BYTEA NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "user_photos_pkey" PRIMARY KEY ("user_id")
);
CREATE UNIQUE INDEX "user_photos_key_key" ON "user_photos"("key");
ALTER TABLE "user_photos" ADD CONSTRAINT "user_photos_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
