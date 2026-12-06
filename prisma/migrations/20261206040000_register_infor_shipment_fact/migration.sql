-- InforShipmentFact was created at runtime by ensureCsiShipmentTables; register it without changing existing data.
CREATE TABLE IF NOT EXISTS "InforShipmentFact" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "orderId" TEXT NOT NULL DEFAULT '',
    "orderLine" TEXT NOT NULL DEFAULT '',
    "orderRelease" TEXT NOT NULL DEFAULT '',
    "dateSeq" TEXT NOT NULL DEFAULT '',
    "shipDate" DATE NOT NULL,
    "customerId" TEXT,
    "customerSeq" TEXT,
    "customerName" TEXT NOT NULL DEFAULT '',
    "itemSku" TEXT NOT NULL DEFAULT '',
    "customerPartNumber" TEXT NOT NULL DEFAULT '',
    "qtyShipped" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "qtyReturned" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "price" DOUBLE PRECISION,
    "packNum" TEXT,
    "recordDate" TIMESTAMP(3),
    "pulledAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InforShipmentFact_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "InforShipmentFact_source_key" ON "InforShipmentFact"("companyId", "sourceKey");

CREATE INDEX IF NOT EXISTS "InforShipmentFact_company_shipDate_idx" ON "InforShipmentFact"("companyId", "shipDate");
