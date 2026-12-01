import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { auditForbiddenAccess } from '@/lib/audit-logger';
import { requireAuth, validateCompanyAccess } from '@/lib/tenant-security';
import { presentCompanyJson } from '@/lib/currency/api-response';
import { answerQuestion, AskInputError, loadAskSuggestions } from '@/lib/corelytics-insights/ask';

async function assertInsightsAccess(companyId: string, action: string): Promise<NextResponse | null> {
  if (!companyId) return NextResponse.json({ error: 'companyId is required' }, { status: 400 });
  const hasAccess = await validateCompanyAccess(companyId);
  if (!hasAccess) {
    await auditForbiddenAccess('CorelyticsInsights', companyId, action);
    return NextResponse.json({ error: 'Forbidden: Access to this company denied' }, { status: 403 });
  }
  const company = await prisma.company.findUnique({
    where: { id: companyId },
    select: { userDefinedAllocations: true },
  });
  if ((company?.userDefinedAllocations as any)?.customReports?.enabledByAdmin !== true) {
    return NextResponse.json({ error: 'Corelytics Insights is disabled for this company.' }, { status: 403 });
  }
  return null;
}

function errorResponse(error: any, fallback: string) {
  const message = String(error?.message || fallback);
  const status = error instanceof AskInputError ? 400 : message.toLowerCase().includes('unauthorized') ? 401 : 500;
  if (status === 500) console.error('Corelytics Insights ask error:', error);
  return NextResponse.json({ error: status === 500 ? fallback : message }, { status });
}

export async function GET(request: NextRequest) {
  try {
    await requireAuth();
    const companyId = String(new URL(request.url).searchParams.get('companyId') || '').trim();
    const accessError = await assertInsightsAccess(companyId, 'ASK_SUGGESTIONS');
    if (accessError) return accessError;
    return NextResponse.json({ suggestions: await loadAskSuggestions(companyId) });
  } catch (error: any) {
    return errorResponse(error, 'Failed to load suggested questions');
  }
}

export async function POST(request: NextRequest) {
  try {
    const context = await requireAuth();
    const body = await request.json();
    const companyId = String(body?.companyId || '').trim();
    const accessError = await assertInsightsAccess(companyId, 'ASK');
    if (accessError) return accessError;

    const answer = await answerQuestion({
      companyId,
      userId: context.userId === 'dev-bypass-user' ? null : context.userId,
      question: body?.question,
      history: body?.history,
      previousSpec: body?.previousSpec,
      preferredChartType: body?.preferredChartType,
    });
    return NextResponse.json(await presentCompanyJson(request, companyId, answer));
  } catch (error: any) {
    return errorResponse(error, 'Something went wrong building that chart. Please try again.');
  }
}
