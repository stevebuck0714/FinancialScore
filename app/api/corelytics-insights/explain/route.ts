import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/tenant-security';
import { presentCompanyJson } from '@/lib/currency/api-response';
import { assertInsightsAccess } from '@/lib/corelytics-insights/access';
import {
  ExplainInputError,
  explainSpec,
  resolveExplainSpec,
  saveReportExplanation,
} from '@/lib/corelytics-insights/explain';

export async function POST(request: NextRequest) {
  try {
    const context = await requireAuth();
    const body = await request.json();
    const companyId = String(body?.companyId || '').trim();
    const accessError = await assertInsightsAccess(companyId, 'EXPLAIN');
    if (accessError) return accessError;

    const { spec, reportId } = await resolveExplainSpec(companyId, { reportId: body?.reportId, spec: body?.spec });
    const explanation = await explainSpec({
      companyId,
      userId: context.userId === 'dev-bypass-user' ? null : context.userId,
      spec,
      present: (payload) => presentCompanyJson(request, companyId, payload),
    });
    if (reportId) await saveReportExplanation(companyId, reportId, explanation);
    return NextResponse.json({ explanation });
  } catch (error: any) {
    if (error instanceof ExplainInputError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    const message = String(error?.message || '');
    if (message.toLowerCase().includes('unauthorized')) {
      return NextResponse.json({ error: message }, { status: 401 });
    }
    console.error('Corelytics Insights explain error:', error);
    return NextResponse.json({ error: 'Something went wrong writing the explanation. Please try again.' }, { status: 500 });
  }
}
