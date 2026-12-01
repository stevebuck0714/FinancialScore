-- CreateTable
CREATE TABLE "InsightDashboard" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "createdByUserId" TEXT,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InsightDashboard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InsightDashboardWidget" (
    "id" TEXT NOT NULL,
    "dashboardId" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "size" TEXT NOT NULL DEFAULT 'medium',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InsightDashboardWidget_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "InsightDashboard_companyId_updatedAt_idx" ON "InsightDashboard"("companyId", "updatedAt" DESC);

-- CreateIndex
CREATE INDEX "InsightDashboardWidget_reportId_idx" ON "InsightDashboardWidget"("reportId");

-- CreateIndex
CREATE UNIQUE INDEX "InsightDashboardWidget_dashboardId_reportId_key" ON "InsightDashboardWidget"("dashboardId", "reportId");

-- AddForeignKey
ALTER TABLE "InsightDashboard" ADD CONSTRAINT "InsightDashboard_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InsightDashboard" ADD CONSTRAINT "InsightDashboard_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InsightDashboardWidget" ADD CONSTRAINT "InsightDashboardWidget_dashboardId_fkey" FOREIGN KEY ("dashboardId") REFERENCES "InsightDashboard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InsightDashboardWidget" ADD CONSTRAINT "InsightDashboardWidget_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "CustomReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;
