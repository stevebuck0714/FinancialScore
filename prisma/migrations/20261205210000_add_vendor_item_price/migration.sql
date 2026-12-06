-- Current vendor cost per item and primary vendor, readable by Ask Corelytics and Corelytics Insights.
CREATE TABLE "VendorItemPrice" (
    "companyId" TEXT NOT NULL,
    "itemSku" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "vendorName" TEXT NOT NULL DEFAULT '',
    "year" INTEGER NOT NULL,
    "currentCost" DOUBLE PRECISION,
    "currentCostEffectiveDate" DATE,
    "newCost" DOUBLE PRECISION,
    "newCostStartDate" DATE,
    "approvalStatus" TEXT,
    "forecastQty" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VendorItemPrice_pkey" PRIMARY KEY ("companyId", "itemSku", "vendorId")
);

CREATE INDEX "VendorItemPrice_companyId_vendorName_idx" ON "VendorItemPrice"("companyId", "vendorName");
