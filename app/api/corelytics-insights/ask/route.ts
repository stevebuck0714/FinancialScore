import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/tenant-security';
import { presentCompanyJson } from '@/lib/currency/api-response';
import { assertInsightsAccess } from '@/lib/corelytics-insights/access';
import { answerEditedSpec, answerQuestion, AskInputError, loadAskSuggestions } from '@/lib/corelytics-insights/ask';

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

    if (body?.spec) {
      return NextResponse.json(await presentCompanyJson(request, companyId, await answerEditedSpec(companyId, body.spec)));
    }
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
