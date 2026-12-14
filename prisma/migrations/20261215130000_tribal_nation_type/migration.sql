-- Federally recognized tribal nations, counted on "USA at a Glance". No loader fills them yet.
ALTER TYPE "JurisdictionType" ADD VALUE IF NOT EXISTS 'TRIBAL_NATION';
