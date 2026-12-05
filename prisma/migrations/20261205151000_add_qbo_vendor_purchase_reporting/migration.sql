-- QBO vendor/item masters and line-level purchase facts for vendor reporting.
CREATE TABLE "QboVendorMaster" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "vendorName" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "termsName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QboVendorMaster_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "QboItemMaster" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "itemName" TEXT NOT NULL,
    "sku" TEXT,
    "itemType" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "purchaseCost" DOUBLE PRECISION,
    "expenseAccountId" TEXT,
    "expenseAccountName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QboItemMaster_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "QboVendorPurchaseLine" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "transactionType" TEXT NOT NULL,
    "transactionDate" TIMESTAMP(3) NOT NULL,
    "dueDate" TIMESTAMP(3),
    "documentNumber" TEXT,
    "transactionStatus" TEXT,
    "vendorId" TEXT,
    "vendorName" TEXT NOT NULL,
    "itemId" TEXT,
    "itemName" TEXT,
    "quantity" DOUBLE PRECISION,
    "unitPrice" DOUBLE PRECISION,
    "amount" DOUBLE PRECISION NOT NULL,
    "currencyCode" TEXT,
    "expenseAccountId" TEXT,
    "expenseAccountName" TEXT,
    "className" TEXT,
    "departmentName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QboVendorPurchaseLine_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "QboVendorMaster_companyId_vendorId_key" ON "QboVendorMaster"("companyId", "vendorId");
CREATE INDEX "QboVendorMaster_companyId_vendorName_idx" ON "QboVendorMaster"("companyId", "vendorName");
CREATE UNIQUE INDEX "QboItemMaster_companyId_itemId_key" ON "QboItemMaster"("companyId", "itemId");
CREATE INDEX "QboItemMaster_companyId_itemName_idx" ON "QboItemMaster"("companyId", "itemName");
CREATE UNIQUE INDEX "QboVendorPurchaseLine_companyId_transactionId_lineId_key" ON "QboVendorPurchaseLine"("companyId", "transactionId", "lineId");
CREATE INDEX "QboVendorPurchaseLine_companyId_transactionDate_idx" ON "QboVendorPurchaseLine"("companyId", "transactionDate" DESC);
CREATE INDEX "QboVendorPurchaseLine_companyId_transactionType_transactionDate_idx" ON "QboVendorPurchaseLine"("companyId", "transactionType", "transactionDate" DESC);
CREATE INDEX "QboVendorPurchaseLine_companyId_vendorId_transactionDate_idx" ON "QboVendorPurchaseLine"("companyId", "vendorId", "transactionDate" DESC);
CREATE INDEX "QboVendorPurchaseLine_companyId_itemId_transactionDate_idx" ON "QboVendorPurchaseLine"("companyId", "itemId", "transactionDate" DESC);
