import dotenv from 'dotenv';

const envFile = process.argv.find((arg) => arg.startsWith('--env='))?.slice(6);
if (envFile) dotenv.config({ path: envFile, override: true });
dotenv.config({ path: '.env.local' });
dotenv.config({ path: '.env' });

async function main() {
  const { default: prisma } = await import('../lib/prisma');
  const rows = await prisma.$queryRawUnsafe<Array<{ exists: boolean }>>(`SELECT to_regclass('public."ProjectCharge"') IS NOT NULL AS exists`);
  const migration = await prisma.$queryRawUnsafe<Array<{ migration_name: string; finished_at: Date | null }>>(
    `SELECT migration_name, finished_at FROM "_prisma_migrations" WHERE migration_name LIKE '%project_charges%'`,
  );
  const charges = rows[0]?.exists ? await prisma.projectCharge.findMany({ orderBy: { createdAt: 'desc' }, take: 5, select: { companyId: true, projectName: true, amount: true, status: true, createdAt: true } }) : [];
  console.log(JSON.stringify({ tableExists: rows[0]?.exists, migration, charges }, null, 2));
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
