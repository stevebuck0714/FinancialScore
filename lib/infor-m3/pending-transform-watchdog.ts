import prisma from '@/lib/prisma';

const PENDING_TRANSFORM_REPLAY_MODE = 'pending_transform_replay';
const PENDING_TRANSFORM_ROUTE = '/api/infor-m3/operational-transform-pending';
const STALLED_AFTER_MS = 2 * 60_000;
const DISPATCH_WAIT_MS = 10_000;

/**
 * Starts the next pending-transform worker invocation without waiting for it.
 * The worker runs up to ~270s; awaiting it would push the caller past its own
 * maxDuration, and a killed caller can drop the hand-off.
 */
export async function dispatchPendingTransformReplay(baseUrl: string, companyId: string): Promise<boolean> {
  const workerSecret = String(process.env.CRON_SECRET || '').trim();
  if (!workerSecret || !companyId) return false;
  const vercelBypass = String(process.env.VERCEL_AUTOMATION_BYPASS_SECRET || '').trim();
  try {
    await fetch(new URL(PENDING_TRANSFORM_ROUTE, baseUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-infor-sync-worker-secret': workerSecret,
        ...(vercelBypass ? { 'x-vercel-protection-bypass': vercelBypass } : {}),
      },
      body: JSON.stringify({ companyId, maxDaysPerTick: 1, requeueFailed: true }),
      cache: 'no-store',
      signal: AbortSignal.timeout(DISPATCH_WAIT_MS),
    });
    return true;
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return true;
    console.error('Failed to dispatch pending Infor transform replay:', error);
    return false;
  }
}

export async function resumeStalledPendingTransformReplays(baseUrl: string): Promise<string[]> {
  const stalledBefore = new Date(Date.now() - STALLED_AFTER_MS);
  const now = new Date();
  const stalledRuns = await prisma.inforSyncRun.findMany({
    where: {
      platform: 'INFOR_M3',
      mode: PENDING_TRANSFORM_REPLAY_MODE,
      status: 'running',
      OR: [{ lastChunkAt: { lt: stalledBefore } }, { lastChunkAt: null, updatedAt: { lt: stalledBefore } }],
      tasks: {
        some: { status: 'pending' },
        none: { status: 'leased', leaseExpiresAt: { gt: now } },
      },
    },
    select: { companyId: true },
    take: 5,
  });
  const companyIds = Array.from(new Set(stalledRuns.map((run) => run.companyId)));
  const resumed: string[] = [];
  for (const companyId of companyIds) {
    if (await dispatchPendingTransformReplay(baseUrl, companyId)) resumed.push(companyId);
  }
  return resumed;
}
