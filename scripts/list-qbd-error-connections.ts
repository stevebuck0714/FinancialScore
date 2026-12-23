import dotenv from 'dotenv';

const envFile = process.argv.find((arg) => arg.startsWith('--env='))?.slice(6);
if (envFile) dotenv.config({ path: envFile, override: true });
dotenv.config({ path: '.env.local' });
dotenv.config({ path: '.env' });

async function main() {
  const { default: prisma } = await import('../lib/prisma');
  const rows = await prisma.accountingConnection.findMany({
    where: { platform: 'QUICKBOOKS', status: { not: 'ACTIVE' }, accessToken: null },
    select: { companyId: true, status: true, lastSyncAt: true, updatedAt: true, errorMessage: true, company: { select: { name: true, accountingSystem: true } } },
  });
  console.log(JSON.stringify(rows.map((row) => ({ ...row, errorMessage: row.errorMessage?.slice(0, 120) })), null, 2));
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
