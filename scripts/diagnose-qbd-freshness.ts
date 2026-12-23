import dotenv from 'dotenv';

const envFile = process.argv.find((arg) => arg.startsWith('--env='))?.slice(6);
if (envFile) dotenv.config({ path: envFile, override: true });
dotenv.config({ path: '.env.local' });
dotenv.config({ path: '.env' });

const companyId = process.argv.slice(2).find((arg) => !arg.startsWith('--')) || 'cmq6pjenb0001l5049udok08d';
const asRecord = (value: unknown): Record<string, any> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : {});
const stamp = (row: Record<string, any>) => String(row.updatedAt || row.completedAt || row.failedAt || row.startedAt || row.createdAt || row.queuedAt || '');

async function main() {
  const { default: prisma } = await import('../lib/prisma');
  const connection = await prisma.accountingConnection.findUnique({
    where: { companyId_platform: { companyId, platform: 'QUICKBOOKS' } },
    select: { status: true, autoSync: true, syncFrequency: true, lastSyncAt: true, errorMessage: true, updatedAt: true, connectionMetadata: true },
  });
  const metadata = asRecord(connection?.connectionMetadata);
  const scalars = Object.fromEntries(Object.entries(metadata).filter(([, value]) => value === null || typeof value !== 'object'));
  const latest = (value: unknown, count = 6) =>
    Object.entries(asRecord(value))
      .map(([id, row]) => ({ id, ...asRecord(row) }))
      .sort((a, b) => stamp(b).localeCompare(stamp(a)))
      .slice(0, count)
      .map((row) => ({ id: row.id, status: row.status, stamp: stamp(row), dateRange: row.dateRange, kind: row.kind || row.type || row.entity, lastError: row.lastError || row.error }));

  console.log(JSON.stringify({
    connection: { ...connection, connectionMetadata: undefined },
    metadataScalars: scalars,
    settings: metadata.quickbooksDesktopSettings,
    queuedDateRange: metadata.quickbooksDesktopQueuedDateRange,
    sessions: latest(metadata.quickbooksDesktopWebConnectorSessions),
    headerJobs: latest(metadata.quickbooksDesktopBackfillJobs),
    detailJobs: latest(metadata.quickbooksDesktopDetailBackfillJobs),
  }, null, 2));

  const [snapshots, runs, logs, pages] = await Promise.all([
    prisma.dailyFinancialSnapshot.findMany({ where: { companyId }, orderBy: { snapshotDate: 'desc' }, take: 3, select: { snapshotDate: true, frequency: true, revenue: true, updatedAt: true, sourcePlatform: true } }),
    prisma.dailyFinancialImportRun.findMany({ where: { companyId }, orderBy: { startedAt: 'desc' }, take: 8, select: { platform: true, runType: true, status: true, snapshotDate: true, recordsIngested: true, errorMessage: true, startedAt: true } }),
    prisma.apiSyncLog.findMany({ where: { companyId }, orderBy: { createdAt: 'desc' }, take: 8, select: { syncType: true, status: true, recordsImported: true, errorCount: true, errorDetails: true, createdAt: true } }),
    prisma.quickBooksDesktopBackfillPage.findMany({ where: { companyId }, orderBy: { createdAt: 'desc' }, take: 5, select: { requestName: true, pageNumber: true, recordCount: true, remainingCount: true, createdAt: true } }).catch((error: unknown) => String(error)),
  ]);
  console.log(JSON.stringify({ snapshots, runs, logs, pages }, null, 2));
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
