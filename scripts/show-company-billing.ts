import dotenv from 'dotenv';

const envFile = process.argv.find((arg) => arg.startsWith('--env='))?.slice(6);
if (envFile) dotenv.config({ path: envFile, override: true });
dotenv.config({ path: '.env.local' });
dotenv.config({ path: '.env' });

const nameQuery = process.argv.slice(2).find((arg) => !arg.startsWith('--')) || 'Atlantic Precision';

async function main() {
  const { default: prisma } = await import('../lib/prisma');
  const companies = await prisma.company.findMany({
    where: { name: { contains: nameQuery, mode: 'insensitive' } },
    select: {
      id: true, name: true, consultantId: true, commercialBillingMethod: true, commercialPaymentStatus: true, commercialTermsNotes: true,
      subscriptionMonthlyPrice: true, subscriptionQuarterlyPrice: true, subscriptionAnnualPrice: true, subscriptionSetupFee: true, selectedSubscriptionPlan: true,
    },
  });
  for (const company of companies) {
    const subscription = await prisma.subscription.findUnique({ where: { companyId: company.id }, select: { status: true, plan: true, amount: true, cardLast4: true, usaepayCustomerId: true } });
    console.log(JSON.stringify({ ...company, subscription: subscription ? { ...subscription, usaepayCustomerId: Boolean(subscription.usaepayCustomerId) } : null }, null, 2));
  }
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
