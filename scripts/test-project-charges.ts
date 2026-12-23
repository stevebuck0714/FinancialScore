import assert from 'node:assert/strict';
import dotenv from 'dotenv';
import { parseProjectChargeInput } from '../lib/billing/project-charges';

dotenv.config({ path: '.env.local' });
dotenv.config({ path: '.env' });

assert.equal(parseProjectChargeInput({ projectName: '', amount: 10 }), 'Project name is required.');
assert.equal(parseProjectChargeInput({ projectName: 'X', amount: 0 }), 'Amount must be greater than $0.');
assert.equal(parseProjectChargeInput({ projectName: 'X', amount: 10, dueDate: '12/31/2026' }), 'Due date must be a calendar date.');
assert.deepEqual(parseProjectChargeInput({ projectName: ' Build ', amount: '1234.567', dueDate: '2026-12-31' }), { projectName: 'Build', description: null, amount: 1234.57, dueDate: '2026-12-31' });

async function main() {
  const { default: prisma } = await import('../lib/prisma');
  if (String(process.env.DATABASE_URL || '').includes('aged-snow')) throw new Error('Refusing to run against production.');
  const company = await prisma.company.findFirst({ select: { id: true } });
  if (!company) throw new Error('No company in this database');
  const charge = await prisma.projectCharge.create({ data: { companyId: company.id, projectName: 'Smoke test', amount: 1 } });
  try {
    const first = await prisma.projectCharge.updateMany({ where: { id: charge.id, status: 'UNPAID' }, data: { status: 'PROCESSING' } });
    const second = await prisma.projectCharge.updateMany({ where: { id: charge.id, status: 'UNPAID' }, data: { status: 'PROCESSING' } });
    assert.equal(first.count, 1);
    assert.equal(second.count, 0, 'a second payment claim must be refused');
    await prisma.projectCharge.update({ where: { id: charge.id }, data: { status: 'UNPAID' } });
    const voided = await prisma.projectCharge.updateMany({ where: { id: charge.id, status: 'UNPAID' }, data: { status: 'VOID' } });
    assert.equal(voided.count, 1);
    console.log('project charges: all checks passed');
  } finally {
    await prisma.projectCharge.delete({ where: { id: charge.id } });
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
