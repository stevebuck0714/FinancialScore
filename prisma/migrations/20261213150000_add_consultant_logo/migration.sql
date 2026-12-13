-- Consultant firm logo for branded valuation reports.
ALTER TABLE "Consultant" ADD COLUMN IF NOT EXISTS "logoUrl" TEXT;
ALTER TABLE "Consultant" ADD COLUMN IF NOT EXISTS "logoPathname" TEXT;
