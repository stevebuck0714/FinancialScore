CREATE TABLE IF NOT EXISTS "ValuationMarketComparison" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ValuationMarketComparison_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ValuationMarketComparison_companyId_key" ON "ValuationMarketComparison"("companyId");
ALTER TABLE "ValuationMarketComparison" DROP CONSTRAINT IF EXISTS "ValuationMarketComparison_companyId_fkey";
ALTER TABLE "ValuationMarketComparison" ADD CONSTRAINT "ValuationMarketComparison_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
