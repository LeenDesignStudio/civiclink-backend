CREATE TABLE "cms_pages" (
    "id" UUID NOT NULL,
    "key" VARCHAR(40) NOT NULL,
    "document" JSONB NOT NULL,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cms_pages_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "cms_pages_key_key" ON "cms_pages"("key");
