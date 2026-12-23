/**
 * Run: npx tsx scripts/reset-qbd-connection-status.ts <companyId> [--env=.env.prod.local] [--apply]
 * Returns a QuickBooks Desktop connection stuck in ERROR to ACTIVE so the Web Connector can authenticate and auto-queue resumes.
 */
import dotenv from 'dotenv';

const envFile = process.argv.find((arg) => arg.startsWith('--env='))?.slice(6);
if (envFile) dotenv.config({ path: envFile, override: true });
dotenv.config({ path: '.env.local' });
dotenv.config({ path: '.env' });

const companyId = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
const apply = process.argv.includes('--apply');

async function main() {
  if (!companyId) throw new Error('Pass a company id.');
  const { default: prisma } = await import('../lib/prisma');
  const where = { companyId_platform: { companyId, platform: 'QUICKBOOKS' as const } };
  const before = await prisma.accountingConnection.findUnique({ where, select: { status: true, lastSyncAt: true, errorMessage: true, company: { select: { name: true } } } });
  if (!before) throw new Error(`QuickBooks connection not found for ${companyId}`);
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', company: before.company?.name, status: before.status, lastSyncAt: before.lastSyncAt, errorMessage: before.errorMessage?.slice(0, 160) }, null, 2));
  if (apply && before.status !== 'ACTIVE') {
    const after = await prisma.accountingConnection.update({ where, data: { status: 'ACTIVE', errorMessage: null }, select: { status: true, errorMessage: true } });
    console.log(`Updated: ${JSON.stringify(after)}`);
  }
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
