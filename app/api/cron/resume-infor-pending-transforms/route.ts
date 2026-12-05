import { NextRequest, NextResponse } from 'next/server';
import { resumeStalledPendingTransformReplays } from '@/lib/infor-m3/pending-transform-watchdog';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const cronSecret = String(process.env.CRON_SECRET || '').trim();
  if (cronSecret && request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const resumedCompanyIds = await resumeStalledPendingTransformReplays(request.url);
    return NextResponse.json({ ok: true, resumedCompanyIds });
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: 'Failed to resume stalled Infor pending transform replays.',
        details: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    );
  }
}
