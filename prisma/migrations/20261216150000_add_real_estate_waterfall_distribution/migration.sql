CREATE TABLE IF NOT EXISTS "RealEstateWaterfallDistribution" (
    "companyId" TEXT NOT NULL,
    "effectiveDate" DATE NOT NULL,
    "memberLoan" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "carryForward" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RealEstateWaterfallDistribution_pkey" PRIMARY KEY ("companyId", "effectiveDate")
);
ALTER TABLE "RealEstateWaterfallDistribution" DROP CONSTRAINT IF EXISTS "RealEstateWaterfallDistribution_companyId_fkey";
ALTER TABLE "RealEstateWaterfallDistribution" ADD CONSTRAINT "RealEstateWaterfallDistribution_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
