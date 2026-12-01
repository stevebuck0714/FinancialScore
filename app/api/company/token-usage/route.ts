import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireAuth, validateCompanyAccess } from '@/lib/tenant-security';
import { computeOverage, currentEstMonth, readAiUsagePricing } from '@/lib/ai-usage/summary';
import { CUSTOMER_BILLABLE_FEATURES, ensureAiUsageTable } from '@/lib/ai-usage/record';
import { APP_TIME_ZONE } from '@/lib/time/eastern';

export const dynamic = 'force-dynamic';

const BILLABLE_FEATURES: string[] = [...CUSTOMER_BILLABLE_FEATURES];

export async function GET(request: NextRequest) {
  try {
    await requireAuth();
    const companyId = String(request.nextUrl.searchParams.get('companyId') || '').trim();
    if (!companyId) return NextResponse.json({ error: 'companyId is required' }, { status: 400 });
    if (!(await validateCompanyAccess(companyId))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const company = await prisma.company.findUnique({
      where: { id: companyId },
      select: { userDefinedAllocations: true },
    });
    if (!company) return NextResponse.json({ error: 'Company not found' }, { status: 404 });

    await ensureAiUsageTable();
    const month = currentEstMonth();
    const rows = await prisma.$queryRaw<Array<{
      month: string; interactions: number; promptTokens: number; completionTokens: number; inputCostUsd: number; outputCostUsd: number; totalTokens: number; costUsd: number;
    }>>`
      SELECT to_char("createdAt" AT TIME ZONE ${APP_TIME_ZONE}, 'YYYY-MM') AS month,
        COUNT(*)::int AS interactions,
        COALESCE(SUM("promptTokens"), 0)::float8 AS "promptTokens",
        COALESCE(SUM("completionTokens"), 0)::float8 AS "completionTokens",
        COALESCE(SUM(COALESCE("inputCostUsd", CASE WHEN "totalTokens" > 0 THEN "costUsd" * "promptTokens" / "totalTokens" ELSE 0 END)), 0)::float8 AS "inputCostUsd",
        COALESCE(SUM(COALESCE("outputCostUsd", CASE WHEN "totalTokens" > 0 THEN "costUsd" * "completionTokens" / "totalTokens" ELSE 0 END)), 0)::float8 AS "outputCostUsd",
        COALESCE(SUM("totalTokens"), 0)::float8 AS "totalTokens",
        COALESCE(SUM("costUsd"), 0)::float8 AS "costUsd"
      FROM "AiUsageEvent"
      WHERE "companyId" = ${companyId}
        AND "billable"
        AND "feature" = ANY(${BILLABLE_FEATURES}::text[])
        AND ("createdAt" AT TIME ZONE ${APP_TIME_ZONE}) >= ${`${month}-01`}::timestamp - INTERVAL '6 months'
      GROUP BY 1
      ORDER BY 1 DESC
    `;
    const pricing = readAiUsagePricing(company.userDefinedAllocations);
    const months = rows.map((row) => {
      const tokens = Number(row.totalTokens || 0);
      return {
        month: row.month,
        interactions: Number(row.interactions || 0),
        promptTokens: Number(row.promptTokens || 0),
        completionTokens: Number(row.completionTokens || 0),
        inputCostUsd: Number(row.inputCostUsd || 0),
        outputCostUsd: Number(row.outputCostUsd || 0),
        billableTokens: tokens,
        totalTokens: tokens,
        costUsd: Number(row.costUsd || 0),
        ...computeOverage(tokens, pricing),
      };
    });
    return NextResponse.json({ pricing, months, current: months.find((row) => row.month === month) || null });
  } catch (error: any) {
    const message = String(error?.message || 'Failed to load token usage');
    return NextResponse.json({ error: message }, { status: message.toLowerCase().includes('unauthorized') ? 401 : 500 });
  }
}
