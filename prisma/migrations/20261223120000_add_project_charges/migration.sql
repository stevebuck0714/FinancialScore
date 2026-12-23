CREATE TABLE IF NOT EXISTS "ProjectCharge" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "projectName" TEXT NOT NULL,
  "description" TEXT,
  "amount" DOUBLE PRECISION NOT NULL,
  "dueDate" TEXT,
  "status" TEXT NOT NULL DEFAULT 'UNPAID',
  "paidAt" TIMESTAMP(3),
  "paidByEmail" TEXT,
  "processorTransactionId" TEXT,
  "cardLast4" TEXT,
  "cardType" TEXT,
  "createdByEmail" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProjectCharge_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ProjectCharge_companyId_status_idx" ON "ProjectCharge"("companyId", "status");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ProjectCharge_companyId_fkey') THEN
    ALTER TABLE "ProjectCharge"
      ADD CONSTRAINT "ProjectCharge_companyId_fkey"
      FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
