-- Congressional leadership titles held now (Speaker, Majority Leader, ...), written by the congress-legislators collector.
ALTER TABLE "officials"
  ADD COLUMN "leadership_roles" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- Only a few dozen officials hold a title; the partial index keeps the "who leads Congress" read cheap.
CREATE INDEX "officials_leadership_roles_idx" ON "officials" ("id") WHERE cardinality("leadership_roles") > 0;
