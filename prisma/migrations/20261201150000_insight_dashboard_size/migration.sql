-- Widget size moves from each widget to the dashboard.
ALTER TABLE "InsightDashboard" ADD COLUMN "size" TEXT NOT NULL DEFAULT 'medium';

ALTER TABLE "InsightDashboardWidget" DROP COLUMN "size";
