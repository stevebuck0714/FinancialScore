/**
 * Re-pulls posted CSI invoice lines by invoice date and upserts them into
 * ProductInvoiceLineFact, recovering invoices entered after their date's
 * nightly pull.
 *
 * Usage: tsx scripts/backfill-infor-invoice-lines.ts <envFile> <companyId> <startDay> <endDay>
 */
import dotenv from 'dotenv';

const [envFile, companyId, startArg, endArg] = process.argv.slice(2);
if (!envFile || !companyId || !/^\d{4}-\d{2}-\d{2}$/.test(startArg || '') || !/^\d{4}-\d{2}-\d{2}$/.test(endArg || '')) {
  console.error('Usage: tsx scripts/backfill-infor-invoice-lines.ts <envFile> <companyId> <YYYY-MM-DD> <YYYY-MM-DD>');
  process.exit(1);
}
dotenv.config({ path: envFile, override: true });

async function main() {
  const { default: prisma } = await import('../lib/prisma');
  const { backfillInvoiceLinesFromCsi } = await import('../lib/infor-m3/operational-sync');
  try {
    const connection = await prisma.accountingConnection.findFirst({
      where: { companyId, platform: 'INFOR_M3' },
      select: { connectionMetadata: true },
    });
    const metadata = (connection?.connectionMetadata || {}) as Record<string, unknown>;
    const programs = Array.isArray(metadata.accountingPrograms)
      ? (metadata.accountingPrograms as Array<Record<string, unknown>>)
      : [];
    const program = programs.find((row) => String(row.miProgram || '').toUpperCase() === 'SLINVITEMALLS');
    const mongooseConfig = String(program?.mongooseConfig || '').trim();
    const site =
      String(program?.site || metadata.site || metadata.inforSite || metadata.defaultSite || '').trim() || undefined;
    if (!mongooseConfig) throw new Error('SLInvItemAlls has no mongooseConfig on the Infor connection.');
    const result = await backfillInvoiceLinesFromCsi({
      companyId,
      startDay: new Date(`${startArg}T00:00:00.000Z`),
      endDay: new Date(`${endArg}T00:00:00.000Z`),
      mongooseConfig,
      site,
    });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
