/**
 * BGAH Operating Agreement Article VIII distribution waterfall for Net Cash Available for Distribution.
 *
 * Tier order (§8.1 / §8.2): member loans (§7.2(c)) → Land Contributor Preferred Return → Land Contributor
 * Even-Up Amount (Investor Group = every Owner other than the Land Contributors) → residual by Ownership Percentage.
 * The preferred return is 6% per annum (365-day year) on each Land Contributor's Deemed Capital Contribution,
 * accruing from the Stabilization Date, cumulative and non-compounding. Each Investor Group owner's even-up accrues
 * at its Ownership Percentage × the Land Contributor Preferred Return ÷ the Land Contributors' Ownership Percentage.
 *
 * Residual applied forward: a residual is still paid out by Ownership Percentage, but when the distribution is marked
 * Carry Forward each member's residual share is also a prepayment. It is applied to that member's next preferred
 * return or even-up due before any of that later distribution's cash is.
 */

export type WaterfallInvestor = {
  id: string;
  legalName: string;
  memberGroup: string | null;
  ownershipPercentage: number;
};

export type WaterfallEntry = {
  investorId: string;
  entryType: string;
  effectiveDate: string;
  amount: number;
};

/** Per-distribution inputs. A distribution without one has no member loan repayment and carries its residual forward. */
export type WaterfallDistributionInput = {
  effectiveDate: string;
  memberLoan: number;
  carryForward: boolean;
};

export type WaterfallSettings = {
  stabilizationDate: string | null;
  preferredReturnRate: number;
  distributionInputs?: WaterfallDistributionInput[];
};

export type MemberAllocation = {
  investorId: string;
  preferredReturnDue: number;
  evenUpDue: number;
  preferredReturnCovered: number;
  evenUpCovered: number;
  preferredReturn: number;
  evenUp: number;
  residual: number;
  unappliedResidual: number;
  expected: number;
  actual: number;
  variance: number;
};

/** Class totals for one accrual step: a distribution, or the as-of roll-forward after the last distribution. */
export type WaterfallStep = {
  effectiveDate: string;
  daysAccrued: number;
  preferredReturnAccrued: number;
  evenUpAccrued: number;
  preferredReturnDue: number;
  evenUpDue: number;
  preferredReturnCovered: number;
  evenUpCovered: number;
  unappliedResidual: number;
  preferredReturnUnpaid: number;
  evenUpUnpaid: number;
};

export type DistributionEvent = WaterfallStep & {
  total: number;
  memberLoan: number;
  carryForward: boolean;
  /** Paid from this distribution's cash. */
  preferredReturn: number;
  evenUp: number;
  residual: number;
  members: MemberAllocation[];
};

export type MemberWaterfallBalance = {
  investorId: string;
  isLandContributor: boolean;
  preferredReturnBase: number;
  preferredReturnAccrued: number;
  preferredReturnPaid: number;
  preferredReturnCovered: number;
  preferredReturnUnpaid: number;
  evenUpAccrued: number;
  evenUpPaid: number;
  evenUpCovered: number;
  evenUpUnpaid: number;
  residualPaid: number;
  unappliedResidual: number;
  distributions: number;
};

export type WaterfallResult = {
  asOfDate: string;
  ready: boolean;
  issues: string[];
  landOwnershipPercentage: number;
  preferredReturnBase: number;
  evenUpMultiple: number;
  annualPreferredReturn: number;
  annualEvenUp: number;
  events: DistributionEvent[];
  /** Accrual from the last distribution through the as-of date, with prior residual applied. Null when nothing accrues. */
  asOf: WaterfallStep | null;
  unappliedResidual: number;
  balances: MemberWaterfallBalance[];
};

const DAY_MS = 86_400_000;
const round2 = (value: number) => Math.round(value * 100) / 100;
const dayNumber = (ymd: string) => Math.floor(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10))) / DAY_MS);
const sum = (values: Iterable<number>) => round2([...values].reduce((total, value) => total + value, 0));

export const isLandContributor = (investor: Pick<WaterfallInvestor, 'memberGroup'>) => /land/i.test(String(investor.memberGroup || ''));

/** Splits `amount` across keys in proportion to `weights`, rounded to cents with the remainder on the largest weight. */
function prorate(amount: number, weights: Map<string, number>): Map<string, number> {
  const result = new Map<string, number>();
  const total = [...weights.values()].reduce((sum, weight) => sum + weight, 0);
  if (amount <= 0 || total <= 0) return result;
  let assigned = 0;
  let largestKey = '';
  let largestWeight = -Infinity;
  weights.forEach((weight, key) => {
    const share = round2((amount * weight) / total);
    result.set(key, share);
    assigned += share;
    if (weight > largestWeight) { largestWeight = weight; largestKey = key; }
  });
  if (largestKey) result.set(largestKey, round2((result.get(largestKey) || 0) + amount - assigned));
  return result;
}

/**
 * Allocates a distribution of `total` on `effectiveDate` through the tiers, given unpaid balances.
 * Does not mutate inputs; callers apply the returned payments.
 */
export function allocateDistribution(
  total: number,
  investors: WaterfallInvestor[],
  unpaidPreferred: Map<string, number>,
  unpaidEvenUp: Map<string, number>,
) {
  let remaining = round2(total);
  const preferredOwed = [...unpaidPreferred.values()].reduce((sum, value) => sum + value, 0);
  const preferredPool = round2(Math.min(remaining, Math.max(0, preferredOwed)));
  const preferred = prorate(preferredPool, new Map([...unpaidPreferred].filter(([, value]) => value > 0)));
  remaining = round2(remaining - preferredPool);
  const evenUpOwed = [...unpaidEvenUp.values()].reduce((sum, value) => sum + value, 0);
  const evenUpPool = round2(Math.min(remaining, Math.max(0, evenUpOwed)));
  const evenUp = prorate(evenUpPool, new Map([...unpaidEvenUp].filter(([, value]) => value > 0)));
  remaining = round2(remaining - evenUpPool);
  const residual = prorate(remaining, new Map(investors.map((investor) => [investor.id, investor.ownershipPercentage])));
  return { preferred, evenUp, residual, preferredPool, evenUpPool, residualPool: remaining };
}

export function computeWaterfall(
  investors: WaterfallInvestor[],
  entries: WaterfallEntry[],
  settings: WaterfallSettings,
  asOfDate: string,
): WaterfallResult {
  const issues: string[] = [];
  const land = investors.filter(isLandContributor);
  const landOwnershipPercentage = land.reduce((sum, investor) => sum + investor.ownershipPercentage, 0);
  const rate = settings.preferredReturnRate / 100;

  const base = new Map<string, number>();
  land.forEach((investor) => {
    const own = entries.filter((entry) => entry.investorId === investor.id);
    const deemed = own.filter((entry) => entry.entryType === 'DEEMED_CONTRIBUTION').reduce((sum, entry) => sum + entry.amount, 0);
    const cash = own.filter((entry) => entry.entryType === 'CONTRIBUTION').reduce((sum, entry) => sum + entry.amount, 0);
    base.set(investor.id, deemed || cash);
    if (!(deemed || cash)) issues.push(`${investor.legalName} has no Deemed Capital Contribution, so no preferred return accrues for them.`);
  });
  const preferredReturnBase = [...base.values()].reduce((sum, value) => sum + value, 0);
  const annualPreferredReturn = preferredReturnBase * rate;
  const nonLand = investors.filter((investor) => !isLandContributor(investor));
  const nonLandOwnership = nonLand.reduce((sum, investor) => sum + investor.ownershipPercentage, 0);
  const evenUpMultiple = landOwnershipPercentage > 0 ? nonLandOwnership / landOwnershipPercentage : 0;
  const annualEvenUp = annualPreferredReturn * evenUpMultiple;

  if (!land.length) issues.push('No Land Contributors are set up (member group containing "Land").');
  if (landOwnershipPercentage <= 0 && land.length) issues.push('Land Contributor ownership percentages are missing.');
  const ownershipTotal = investors.reduce((sum, investor) => sum + investor.ownershipPercentage, 0);
  if (Math.abs(ownershipTotal - 100) > 0.001) issues.push(`Ownership percentages total ${ownershipTotal.toFixed(4)}%, not 100%.`);
  if (!settings.stabilizationDate) issues.push('Enter the Stabilization Date to start the preferred return and even-up accruals.');

  const balances = new Map<string, MemberWaterfallBalance>(investors.map((investor) => [investor.id, {
    investorId: investor.id,
    isLandContributor: isLandContributor(investor),
    preferredReturnBase: base.get(investor.id) || 0,
    preferredReturnAccrued: 0,
    preferredReturnPaid: 0,
    preferredReturnCovered: 0,
    preferredReturnUnpaid: 0,
    evenUpAccrued: 0,
    evenUpPaid: 0,
    evenUpCovered: 0,
    evenUpUnpaid: 0,
    residualPaid: 0,
    unappliedResidual: 0,
    distributions: 0,
  }]));
  const preferredWeights = new Map(land.map((investor) => [investor.id, base.get(investor.id) || 0]));
  const evenUpWeights = new Map(nonLand.map((investor) => [investor.id, investor.ownershipPercentage]));

  const ready = Boolean(settings.stabilizationDate) && land.length > 0 && landOwnershipPercentage > 0;
  const stabilizationDay = settings.stabilizationDate ? dayNumber(settings.stabilizationDate) : null;
  // The first period counts both the Stabilization Date and the distribution date.
  let accruedThroughDay = stabilizationDay === null ? null : stabilizationDay - 1;

  /** Accrues each class to `ymd` (rounded to the cent per period), then applies each member's carried residual to what is due. */
  const accrueAndApplyCredit = (ymd: string) => {
    let days = 0;
    let preferredAccrued = 0;
    let evenUpAccrued = 0;
    if (ready && accruedThroughDay !== null && dayNumber(ymd) > accruedThroughDay) {
      days = dayNumber(ymd) - accruedThroughDay;
      accruedThroughDay += days;
      preferredAccrued = round2((annualPreferredReturn * days) / 365);
      evenUpAccrued = round2((annualEvenUp * days) / 365);
      prorate(preferredAccrued, preferredWeights).forEach((amount, id) => { balances.get(id)!.preferredReturnAccrued += amount; });
      prorate(evenUpAccrued, evenUpWeights).forEach((amount, id) => { balances.get(id)!.evenUpAccrued += amount; });
    }
    const preferredDue = new Map<string, number>();
    const evenUpDue = new Map<string, number>();
    const preferredCovered = new Map<string, number>();
    const evenUpCovered = new Map<string, number>();
    balances.forEach((balance, id) => {
      const due = balance.isLandContributor
        ? round2(balance.preferredReturnAccrued - balance.preferredReturnPaid - balance.preferredReturnCovered)
        : round2(balance.evenUpAccrued - balance.evenUpPaid - balance.evenUpCovered);
      const covered = round2(Math.max(0, Math.min(due, balance.unappliedResidual)));
      balance.unappliedResidual = round2(balance.unappliedResidual - covered);
      if (balance.isLandContributor) {
        preferredDue.set(id, due);
        preferredCovered.set(id, covered);
        balance.preferredReturnCovered = round2(balance.preferredReturnCovered + covered);
      } else {
        evenUpDue.set(id, due);
        evenUpCovered.set(id, covered);
        balance.evenUpCovered = round2(balance.evenUpCovered + covered);
      }
    });
    return { days, preferredAccrued, evenUpAccrued, preferredDue, evenUpDue, preferredCovered, evenUpCovered };
  };

  const unpaid = () => ({
    preferred: new Map([...balances].filter(([, b]) => b.isLandContributor).map(([id, b]) => [id, round2(b.preferredReturnAccrued - b.preferredReturnPaid - b.preferredReturnCovered)])),
    evenUp: new Map([...balances].filter(([, b]) => !b.isLandContributor).map(([id, b]) => [id, round2(b.evenUpAccrued - b.evenUpPaid - b.evenUpCovered)])),
  });

  const stepTotals = (effectiveDate: string, applied: ReturnType<typeof accrueAndApplyCredit>): WaterfallStep => {
    const after = unpaid();
    return {
      effectiveDate,
      daysAccrued: applied.days,
      preferredReturnAccrued: applied.preferredAccrued,
      evenUpAccrued: applied.evenUpAccrued,
      preferredReturnDue: sum(applied.preferredDue.values()),
      evenUpDue: sum(applied.evenUpDue.values()),
      preferredReturnCovered: sum(applied.preferredCovered.values()),
      evenUpCovered: sum(applied.evenUpCovered.values()),
      unappliedResidual: sum([...balances.values()].map((balance) => balance.unappliedResidual)),
      preferredReturnUnpaid: sum(after.preferred.values()),
      evenUpUnpaid: sum(after.evenUp.values()),
    };
  };

  const inputByDate = new Map((settings.distributionInputs || []).map((input) => [input.effectiveDate, input]));
  const distributionEntries = entries.filter((entry) => entry.entryType === 'DISTRIBUTION' && entry.effectiveDate <= asOfDate);
  const byDate = new Map<string, WaterfallEntry[]>();
  distributionEntries.forEach((entry) => byDate.set(entry.effectiveDate, [...(byDate.get(entry.effectiveDate) || []), entry]));
  const events: DistributionEvent[] = [];

  [...byDate.keys()].sort().forEach((effectiveDate) => {
    const dated = byDate.get(effectiveDate)!;
    const input = inputByDate.get(effectiveDate);
    const carryForward = input?.carryForward ?? true;
    const total = round2(dated.reduce((sum, entry) => sum + entry.amount, 0));
    const memberLoan = round2(Math.min(total, Math.max(0, input?.memberLoan || 0)));
    const applied = accrueAndApplyCredit(effectiveDate);
    const owed = unpaid();
    const allocation = ready
      ? allocateDistribution(total - memberLoan, investors, owed.preferred, owed.evenUp)
      : allocateDistribution(total - memberLoan, investors, new Map(), new Map());
    const members = investors.map((investor) => {
      const preferredReturn = allocation.preferred.get(investor.id) || 0;
      const evenUp = allocation.evenUp.get(investor.id) || 0;
      const residual = allocation.residual.get(investor.id) || 0;
      const actual = round2(dated.filter((entry) => entry.investorId === investor.id).reduce((sum, entry) => sum + entry.amount, 0));
      const balance = balances.get(investor.id)!;
      balance.preferredReturnPaid = round2(balance.preferredReturnPaid + preferredReturn);
      balance.evenUpPaid = round2(balance.evenUpPaid + evenUp);
      balance.residualPaid = round2(balance.residualPaid + residual);
      if (carryForward) balance.unappliedResidual = round2(balance.unappliedResidual + residual);
      balance.distributions = round2(balance.distributions + actual);
      const expected = round2(preferredReturn + evenUp + residual);
      return {
        investorId: investor.id,
        preferredReturnDue: applied.preferredDue.get(investor.id) || 0,
        evenUpDue: applied.evenUpDue.get(investor.id) || 0,
        preferredReturnCovered: applied.preferredCovered.get(investor.id) || 0,
        evenUpCovered: applied.evenUpCovered.get(investor.id) || 0,
        preferredReturn,
        evenUp,
        residual,
        unappliedResidual: balance.unappliedResidual,
        expected,
        actual,
        variance: round2(actual - expected),
      };
    });
    events.push({
      ...stepTotals(effectiveDate, applied),
      total,
      memberLoan,
      carryForward,
      preferredReturn: allocation.preferredPool,
      evenUp: allocation.evenUpPool,
      residual: allocation.residualPool,
      members,
    });
  });

  const lastEventDate = events.at(-1)?.effectiveDate;
  const asOf = ready && asOfDate !== lastEventDate ? stepTotals(asOfDate, accrueAndApplyCredit(asOfDate)) : null;
  balances.forEach((balance) => {
    balance.preferredReturnAccrued = round2(balance.preferredReturnAccrued);
    balance.preferredReturnUnpaid = round2(balance.preferredReturnAccrued - balance.preferredReturnPaid - balance.preferredReturnCovered);
    balance.evenUpAccrued = round2(balance.evenUpAccrued);
    balance.evenUpUnpaid = round2(balance.evenUpAccrued - balance.evenUpPaid - balance.evenUpCovered);
  });

  return {
    asOfDate,
    ready,
    issues,
    landOwnershipPercentage,
    preferredReturnBase: round2(preferredReturnBase),
    evenUpMultiple,
    annualPreferredReturn: round2(annualPreferredReturn),
    annualEvenUp: round2(annualEvenUp),
    events,
    asOf,
    unappliedResidual: sum([...balances.values()].map((balance) => balance.unappliedResidual)),
    balances: [...balances.values()],
  };
}
