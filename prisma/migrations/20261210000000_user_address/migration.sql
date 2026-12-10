-- Optional mailing address given at email signup.
ALTER TABLE "users"
  ADD COLUMN "address" VARCHAR(200),
  ADD COLUMN "city" VARCHAR(100),
  ADD COLUMN "state" VARCHAR(100),
  ADD COLUMN "country" VARCHAR(60),
  ADD COLUMN "zip_code" VARCHAR(10);
