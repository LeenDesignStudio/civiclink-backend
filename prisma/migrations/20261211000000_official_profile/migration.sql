-- Official profile: biography, education, birth state, own contact, career history.
ALTER TABLE "officials"
  ADD COLUMN "bio" VARCHAR(10000),
  ADD COLUMN "education" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "birth_state" VARCHAR(40),
  ADD COLUMN "phone" VARCHAR(20),
  ADD COLUMN "email" CITEXT;

CREATE TABLE "official_positions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "official_id" UUID NOT NULL,
  "title" VARCHAR(300) NOT NULL,
  "start_year" INTEGER,
  "end_year" INTEGER,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "official_positions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "official_positions_years_check" CHECK ("end_year" IS NULL OR "start_year" IS NULL OR "end_year" >= "start_year")
);

CREATE INDEX "official_positions_official_id_idx" ON "official_positions"("official_id");

ALTER TABLE "official_positions"
  ADD CONSTRAINT "official_positions_official_id_fkey"
  FOREIGN KEY ("official_id") REFERENCES "officials"("id") ON DELETE CASCADE ON UPDATE CASCADE;
