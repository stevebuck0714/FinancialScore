-- Consultant removal marks a company INACTIVE (data retained); only Site Admin hard-deletes.
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "deactivatedAt" TIMESTAMP(3);
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "deactivatedByEmail" TEXT;
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "formerConsultantId" TEXT;
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "dataRetainUntil" TIMESTAMP(3);

-- Existing cancelled subscriptions start their 5-year retention from the billing end date.
UPDATE "Company" c
SET "dataRetainUntil" = s."billingEndDate" + INTERVAL '5 years'
FROM "Subscription" s
WHERE s."companyId" = c.id
  AND s.status = 'CANCELED'
  AND s."billingEndDate" IS NOT NULL
  AND c."dataRetainUntil" IS NULL;
