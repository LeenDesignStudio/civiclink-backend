-- My Government: institutions (legislatures, executive offices, courts, agencies, boards, public
-- authorities), the seat each office belongs to, institution follows, and who each office answers to.

CREATE TYPE "InstitutionBranch" AS ENUM ('EXECUTIVE', 'LEGISLATIVE', 'JUDICIAL', 'ADMINISTRATIVE', 'OTHER');
CREATE TYPE "ConstituencyType" AS ENUM ('NATIONWIDE', 'STATEWIDE', 'AT_LARGE', 'DISTRICT', 'APPOINTED');

CREATE TABLE "government_institutions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "slug" VARCHAR(120) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "short_name" VARCHAR(60),
    "level" "GovLevel" NOT NULL,
    "jurisdiction_id" UUID NOT NULL,
    "kind" VARCHAR(40) NOT NULL,
    "branch" "InstitutionBranch" NOT NULL,
    "description" VARCHAR(400),
    "representation" VARCHAR(60),
    "participation" VARCHAR(80),
    "partisan" BOOLEAN,
    "website" VARCHAR(2048),
    "phone" VARCHAR(20),
    "email" CITEXT,
    "contact_url" VARCHAR(2048),
    "meetings_url" VARCHAR(2048),
    "legislation_url" VARCHAR(2048),
    "public_comment_url" VARCHAR(2048),
    "source_url" VARCHAR(2048),
    "display_order" INTEGER NOT NULL DEFAULT 100,
    "last_verified_at" TIMESTAMPTZ(3),
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "government_institutions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "government_institutions_slug_key" ON "government_institutions"("slug");
CREATE UNIQUE INDEX "government_institutions_jurisdiction_id_name_key" ON "government_institutions"("jurisdiction_id", "name");
CREATE INDEX "government_institutions_level_status_idx" ON "government_institutions"("level", "status");
ALTER TABLE "government_institutions" ADD CONSTRAINT "government_institutions_jurisdiction_id_fkey" FOREIGN KEY ("jurisdiction_id") REFERENCES "jurisdictions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "offices" ADD COLUMN "institution_id" UUID,
ADD COLUMN "constituency_type" "ConstituencyType";
CREATE INDEX "offices_institution_id_idx" ON "offices"("institution_id");
ALTER TABLE "offices" ADD CONSTRAINT "offices_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "government_institutions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "institution_follows" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "institution_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "institution_follows_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "institution_follows_user_id_institution_id_key" ON "institution_follows"("user_id", "institution_id");
CREATE INDEX "institution_follows_institution_id_idx" ON "institution_follows"("institution_id");
ALTER TABLE "institution_follows" ADD CONSTRAINT "institution_follows_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "institution_follows" ADD CONSTRAINT "institution_follows_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "government_institutions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Test and fixture jurisdictions created by hand (a FEDERAL "Test" made the card say "Your ZIP code
-- overlaps Test and United States"). Civic records are never hard-deleted, so retire them and the
-- offices on them. The lookup also ignores such names (src/modules/lookup/fixtures.ts).
UPDATE "offices" SET "status" = 'RETIRED', "updated_at" = CURRENT_TIMESTAMP
WHERE "status" = 'ACTIVE' AND "jurisdiction_id" IN (
  SELECT "id" FROM "jurisdictions"
  WHERE "status" = 'ACTIVE' AND "name" ~* '^\s*(test|testing|fixture|dummy|placeholder)(\s|[0-9_-]|$)'
);
UPDATE "jurisdictions" SET "status" = 'RETIRED', "updated_at" = CURRENT_TIMESTAMP
WHERE "status" = 'ACTIVE' AND "name" ~* '^\s*(test|testing|fixture|dummy|placeholder)(\s|[0-9_-]|$)';
