-- Email signup. The new enum value is not used in this migration.
ALTER TYPE "AuthProvider" ADD VALUE 'PASSWORD';

ALTER TABLE "users" ADD COLUMN "password_hash" VARCHAR(255);
