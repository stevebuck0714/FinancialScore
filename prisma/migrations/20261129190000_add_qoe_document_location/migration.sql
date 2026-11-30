-- AlterTable
ALTER TABLE "QoeEngagementDocumentRequirement" ADD COLUMN "source" TEXT;
ALTER TABLE "QoeEngagementDocumentRequirement" ADD COLUMN "location" TEXT;

-- Collapse the two bank statement requests into a single "Bank statements" request.
UPDATE "QoeEngagementDocumentRequirement"
SET "requirement" = 'Bank statements'
WHERE "requirement" = 'Business bank statement PDFs for every relevant account and month';

DELETE FROM "QoeEngagementDocumentRequirement"
WHERE "requirement" = 'Bank CSV/XLSX transaction exports where statements are unavailable'
  AND "status" = 'NOT_REQUESTED'
  AND COALESCE("owner", '') = ''
  AND "requestedDate" IS NULL
  AND "receivedDate" IS NULL;
