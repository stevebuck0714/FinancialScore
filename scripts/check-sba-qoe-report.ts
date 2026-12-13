/**
 * Prints every SBA QoE Report table for one company (read-only).
 *
 *   npx tsx --env-file=.env.local scripts/check-sba-qoe-report.ts PlatosCloset
 */
import prisma from '../lib/prisma';
import { loadSbaQoeReport } from '../lib/qoe/sba-report-data';

async function main() {
  const search = process.argv[2] || 'PlatosCloset';
  const company = await prisma.company.findFirst({
    where: { OR: [{ id: search }, { name: { contains: search, mode: 'insensitive' } }] },
    select: { id: true, name: true },
  });
  if (!company) throw new Error(`No company matches "${search}"`);
  const started = Date.now();
  const report = await loadSbaQoeReport(company.id);
  console.log(`${report.companyName} — report date ${report.reportDate} — built in ${Date.now() - started} ms`);
  console.log('\n=== Transmittal letter ===');
  console.log(JSON.stringify(report.letter, null, 2));
  for (const section of report.sections) {
    console.log(`\n=== ${section.title} ===`);
    for (const block of section.narrative ?? []) {
      console.log(`\n-- ${block.heading}`);
      for (const s of block.segments) {
        if (s.type === 'table') console.log(s.rows.map((r) => r.join(' | ')).join('\n'));
        else if (s.type === 'label') console.log(`${s.label}: ${s.text}`);
        else console.log(`${s.type === 'bullet' ? '• ' : s.type === 'numbered' ? `${s.marker}. ` : s.type === 'heading' ? '## ' : ''}${s.text}`);
      }
    }
    for (const figure of section.figures ?? []) {
      console.log(`\n-- ${figure.title}${figure.half ? ' (half width)' : ''}`);
      for (const point of figure.points) console.log(JSON.stringify(point));
    }
    for (const group of section.groups ?? []) {
      console.log(`\n-- group: ${group.tableId} + [${group.figureIds.join(', ')}] + ${group.discussion?.title ?? 'no discussion'}`);
      for (const finding of group.discussion?.findings ?? []) console.log(`• ${finding}`);
      for (const p of group.discussion?.paragraphs ?? []) console.log(`${p.text}\n`);
    }
    if (section.discussion) {
      console.log(`\n-- ${section.discussion.title}`);
      for (const p of section.discussion.paragraphs) console.log(`${p.heading}. ${p.text}\n`);
    }
    for (const table of section.tables) {
      console.log(`\n-- ${table.title}`);
      console.log(table.columns.join(' | '));
      for (const row of table.rows) console.log(`${row.tone ? `[${row.tone}] ` : ''}${row.cells.join(' | ')}`);
    }
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
