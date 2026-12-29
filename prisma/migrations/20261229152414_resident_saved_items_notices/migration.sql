-- Resident portal: saved services, a privacy choice for the owner's Civic Card, and labels for notices.

-- Notice labels ---------------------------------------------------------------------------------
-- NotificationTopic is a display label (Notices page). NotificationCategory (ALERTS / UPDATES)
-- still drives preferences and is unchanged.
CREATE TYPE "NotificationTopic" AS ENUM ('GOVERNMENT', 'TRANSPORTATION', 'EDUCATION', 'SAFETY', 'DATA_QUALITY', 'COMMUNITY');
CREATE TYPE "NotificationPriority" AS ENUM ('INFO', 'ADVISORY', 'ACTION');

ALTER TABLE "alerts"
  ADD COLUMN "source_url" VARCHAR(2048),
  ADD COLUMN "topic" "NotificationTopic",
  ADD COLUMN "priority" "NotificationPriority" NOT NULL DEFAULT 'ADVISORY';

ALTER TABLE "notifications"
  ADD COLUMN "topic" "NotificationTopic",
  ADD COLUMN "priority" "NotificationPriority" NOT NULL DEFAULT 'INFO',
  ADD COLUMN "source_url" VARCHAR(2048),
  ADD COLUMN "jurisdiction_id" UUID;

ALTER TABLE "notifications" ADD CONSTRAINT "notifications_jurisdiction_id_fkey"
  FOREIGN KEY ("jurisdiction_id") REFERENCES "jurisdictions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Existing alert notices keep their meaning: an admin alert is an advisory.
UPDATE "notifications" SET "priority" = 'ADVISORY' WHERE "type" = 'ALERT';

-- Privacy ---------------------------------------------------------------------------------------
-- Owner-only display choice. The owner's card showed the address before, so it starts on.
ALTER TABLE "users" ADD COLUMN "privacy_show_address_on_card" BOOLEAN NOT NULL DEFAULT true;

-- Saved services --------------------------------------------------------------------------------
CREATE TABLE "saved_services" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "service_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "saved_services_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "saved_services_user_id_service_id_key" ON "saved_services"("user_id", "service_id");
CREATE INDEX "saved_services_service_id_idx" ON "saved_services"("service_id");

ALTER TABLE "saved_services" ADD CONSTRAINT "saved_services_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "saved_services" ADD CONSTRAINT "saved_services_service_id_fkey"
  FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
