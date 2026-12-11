'use client';

import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { APP_TIME_ZONE, formatEstDateTime } from '@/lib/time/eastern';
import { SAMPLE_STATUS_LABELS } from '@/lib/cash-proof/tie-out';
import {
  REVENUE_ADJUSTMENT_CATEGORIES,
  REVENUE_ADJUSTMENT_CATEGORY_ORDER,
  REVENUE_STATUS_LABELS,
} from '@/lib/cash-proof/revenue-reconciliation';
import { EXPENSE_ADJUSTMENT_CATEGORIES, EXPENSE_ADJUSTMENT_CATEGORY_ORDER } from '@/lib/cash-proof/expense-reconciliation';
import { ACCOUNT_LEVEL_EXCEPTIONS, TRANSACTION_EXCEPTION_ORDER, TRANSACTION_EXCEPTION_TYPES } from '@/lib/cash-proof/transaction-match';
import { TAX_RETURN_BASIS_LABELS, TAX_RETURN_FORMS, TAX_RETURN_STATUS_LABELS, taxReturnConclusion } from '@/lib/cash-proof/tax-return';
import {
  REVENUE_STATUS_COLORS,
  SEVERITY_COLORS,
  SEVERITY_LABELS,
  SCAN_STATUS,
  STATUS_COLORS,
  TAX_SCAN_STATUS,
  TAX_RETURN_STATUS_COLORS,
  TRANSACTION_EXCEPTION_STATUS_LABELS,
  fetchCashProof,
  formatMonthLabel,
  formatPercent,
  makeMoneyFormatter,
  expenseReconciliationRows,
  reconciliationRows,
  type CashProofResponse,
} from './cashProofClient';

type Selections = {
  summary: boolean;
  tieOutDetail: boolean;
  exceptions: boolean;
  depositsToRevenue: boolean;
  disbursementsToExpenses: boolean;
  taxReturns: boolean;
  methodology: boolean;
};

const badge = (c: { bg: string; fg: string; border: string }): CSSProperties => ({
  padding: '1px 6px',
  borderRadius: '999px',
  fontSize: '10px',
  fontWeight: 700,
  background: c.bg,
  color: c.fg,
  border: `1px solid ${c.border}`,
  whiteSpace: 'nowrap',
});

const sectionTitle: CSSProperties = {
  fontSize: '14px',
  fontWeight: 800,
  color: '#1e293b',
  margin: '0 0 8px 0',
  borderBottom: '1px solid #e2e8f0',
  paddingBottom: '6px',
};
const th: CSSProperties = {
  padding: '6px 8px',
  fontSize: '11px',
  fontWeight: 700,
  color: '#475569',
  background: '#f8fafc',
  borderBottom: '2px solid #e2e8f0',
  textAlign: 'right',
  whiteSpace: 'nowrap',
};
const td: CSSProperties = {
  padding: '5px 8px',
  fontSize: '11px',
  color: '#1e293b',
  borderBottom: '1px solid #f1f5f9',
  textAlign: 'right',
};
const FISCAL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export default function CashProofReportSection({
  companyId,
  companyName,
  reportTitle,
  selections,
}: {
  companyId: string | null;
  companyName: string;
  reportTitle: string;
  selections: Selections;
}) {
  const [result, setResult] = useState<{ companyId: string; data?: CashProofResponse; error?: string } | null>(null);
  const current = result && result.companyId === companyId ? result : null;
  const data = current?.data ?? null;
  const error = current?.error ?? null;

  useEffect(() => {
    if (!companyId) return;
    let cancelled = false;
    fetchCashProof(companyId)
      .then((json) => {
        if (!cancelled) setResult({ companyId, data: json });
      })
      .catch((e) => {
        if (!cancelled) setResult({ companyId, error: e instanceof Error ? e.message : String(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [companyId]);

  const money = useMemo(() => makeMoneyFormatter(data), [data]);
  const engagement = data?.engagement ?? null;
  const includedAccounts = useMemo(() => (data?.accounts || []).filter((a) => a.included), [data]);
  const accountName = (id: string) => {
    const a = data?.accounts.find((x) => x.id === id);
    if (!a) return '';
    return [a.bankName, a.accountName, a.accountLast4 ? `x${a.accountLast4}` : null].filter(Boolean).join(' · ');
  };
  const reportedSamples = useMemo(
    () => (data?.samples || []).filter((s) => includedAccounts.some((a) => a.id === s.bankAccountId)),
    [data, includedAccounts],
  );
  const exceptions = reportedSamples.filter((s) => s.status === 'EXCEPTION' || s.status === 'CLEARED');
  const excludedAccounts = (data?.accounts || []).filter((a) => !a.included);
  const transactionMatch = data?.transactionMatch ?? null;
  const transactionExceptions = (data?.transactionExceptions || []).filter((e) => e.status !== 'AUTO_RESOLVED');
  const openTransactionExceptions = transactionExceptions.filter((e) => e.status === 'OPEN');
  const transactionTypeTotals = TRANSACTION_EXCEPTION_ORDER.map((type) => {
    const ofType = transactionExceptions.filter((e) => e.type === type);
    return {
      type,
      count: ofType.length,
      open: ofType.filter((e) => e.status === 'OPEN').length,
      dollars: Math.round(ofType.reduce((sum, e) => sum + Math.abs(e.amount), 0) * 100) / 100,
    };
  }).filter((t) => t.count > 0);
  const transactionConclusion = (() => {
    if (!transactionMatch) return '';
    const t = transactionMatch.totals;
    const pct = t.bankDollars > 0 ? `${((t.matchedBankDollars / t.bankDollars) * 100).toFixed(1)}%` : null;
    const coverage = `Every book entry to the bank accounts was matched to the client's bank transactions for ${t.lineLevelAccountMonths} account-month${t.lineLevelAccountMonths === 1 ? '' : 's'}${pct ? `; ${pct} of bank dollars agree to the books` : ''}${t.totalsTestedAccountMonths ? `, and monthly totals were compared for ${t.totalsTestedAccountMonths} more account-month${t.totalsTestedAccountMonths === 1 ? '' : 's'} with statements only` : ''}.`;
    if (openTransactionExceptions.length > 0) {
      const critical = openTransactionExceptions.filter((e) => e.severity === 'CRITICAL').length;
      return `${coverage} ${openTransactionExceptions.length} transaction exception${openTransactionExceptions.length === 1 ? ' remains' : 's remain'} open${critical ? `, ${critical} of them critical` : ''}.`;
    }
    return `${coverage} ${transactionExceptions.length ? `All ${transactionExceptions.length} transaction exceptions were cleared with documented explanations.` : 'No transaction exceptions were found.'}`;
  })();

  const conclusion = (() => {
    if (!engagement || !data) return '';
    const s = data.summary;
    const done = s.tied + s.cleared;
    if (s.accountMonths === 0) return 'No months have been sampled yet.';
    if (s.exceptions > 0) {
      return `${s.exceptions} of ${s.accountMonths} sampled account-months have unresolved differences between book cash and the bank statement. Cash cannot be considered verified until these are resolved.`;
    }
    if (s.requested + s.received > 0) {
      return `${done} of ${s.accountMonths} sampled account-months are tied or cleared; ${s.requested + s.received} are still awaiting statements or entry.`;
    }
    return `All ${s.accountMonths} sampled account-months across ${includedAccounts.length} bank account${includedAccounts.length === 1 ? '' : 's'} agree to bank statements${s.cleared ? ` (${s.cleared} after documented reconciling explanations)` : ''}. Book cash reported in the accounting system is supported by bank records for the review period.`;
  })();

  const recon = data?.revenueReconciliation ?? null;
  const reconColumns = recon ? [...recon.periods, recon.total] : [];
  const reconRows = recon ? reconciliationRows(reconColumns) : [];
  const usedCategories = REVENUE_ADJUSTMENT_CATEGORY_ORDER.filter((c) => reconColumns.some((p) => (p.byCategory[c] || 0) !== 0));
  const reportMonths = [...(data?.months || [])].reverse();
  const depositMonthGroups = Array.from({ length: Math.ceil(reportMonths.length / 12) }, (_, index) => reportMonths.slice(index * 12, index * 12 + 12));
  const statementScanRows = data?.statementScan?.results || [];
  const transactionAccounts = (transactionMatch?.accounts || []).filter((account) =>
    includedAccounts.some((included) => included.id === account.bankAccountId),
  );
  const revenueConclusion = (() => {
    if (!recon || recon.periods.length === 0) return '';
    const missing = recon.total.missingDeposits;
    if (missing > 0) {
      return `Deposits have not yet been entered for ${missing} bank statement${missing === 1 ? '' : 's'} in the review period, so the deposits-to-revenue proof is incomplete.`;
    }
    const variances = recon.periods.filter((p) => p.status === 'VARIANCE');
    const explained = recon.periods.filter((p) => p.status === 'EXPLAINED');
    const incomplete = recon.periods.filter((p) => p.status === 'INCOMPLETE');
    if (variances.length > 0) {
      return `Reported revenue differs from bank deposits by more than ${recon.tolerancePct}% in ${variances.map((p) => p.label).join(', ')} with no explanation. Revenue cannot be considered supported by bank records for ${variances.length === 1 ? 'that period' : 'those periods'}.`;
    }
    if (incomplete.length > 0) {
      return `${incomplete.map((p) => p.label).join(', ')} could not be reconciled because reported revenue or opening balances are missing from the books.`;
    }
    return `Bank deposits, after removing non-revenue deposits and adjusting for the change in receivables, support reported revenue within ${recon.tolerancePct}% for every fiscal period reviewed${explained.length ? ` (${explained.map((p) => p.label).join(', ')} after documented explanations)` : ''}. Across the review period, implied revenue of ${money(recon.total.impliedRevenue)} compares with reported revenue of ${money(recon.total.reportedRevenue)}.`;
  })();

  const expenseRecon = data?.expenseReconciliation ?? null;
  const expenseColumns = expenseRecon ? [...expenseRecon.periods, expenseRecon.total] : [];
  const expenseRows = expenseRecon ? expenseReconciliationRows(expenseColumns) : [];
  const usedExpenseCategories = EXPENSE_ADJUSTMENT_CATEGORY_ORDER.filter((c) => expenseColumns.some((p) => (p.byCategory[c] || 0) !== 0));
  const expenseConclusion = (() => {
    if (!expenseRecon || expenseRecon.periods.length === 0) return '';
    if (expenseRecon.total.missingDeposits > 0) {
      return 'The disbursements-to-expenses proof is incomplete until deposits are entered for every bank statement.';
    }
    const variances = expenseRecon.periods.filter((p) => p.status === 'VARIANCE');
    const explained = expenseRecon.periods.filter((p) => p.status === 'EXPLAINED');
    const incomplete = expenseRecon.periods.filter((p) => p.status === 'INCOMPLETE');
    if (variances.length > 0) {
      const understated = variances.filter((p) => (p.difference ?? 0) < 0);
      return `Reported operating costs differ from bank payments by more than ${expenseRecon.tolerancePct}% in ${variances.map((p) => p.label).join(', ')} with no explanation${
        understated.length ? `; in ${understated.map((p) => p.label).join(', ')} the books show less cost than the bank payments support, which may mean expenses are missing or understated` : ''
      }.`;
    }
    if (incomplete.length > 0) {
      return `${incomplete.map((p) => p.label).join(', ')} could not be reconciled because reported costs, payables, or month-end cash are missing from the books.`;
    }
    return `Cash paid out of the bank, after removing transfers, debt service, owner draws, asset purchases, and taxes and adjusting for payables${expenseRows.some((r) => r.key === 'inventory') ? ' and inventory' : ''}, supports reported operating costs within ${expenseRecon.tolerancePct}% for every fiscal period reviewed${explained.length ? ` (${explained.map((p) => p.label).join(', ')} after documented explanations)` : ''}. Across the review period, implied operating costs of ${money(expenseRecon.total.impliedCosts)} compare with reported operating costs of ${money(expenseRecon.total.reportedCosts)}.`;
  })();

  /** The lender's question: does bank activity support the revenue and expenses the seller reported, and what does any gap do to earnings? */
  const bottomLine = (() => {
    if (!recon || recon.periods.length === 0) return null;
    const periodsOk = (periods: Array<{ status: string }>) => periods.every((p) => p.status === 'RECONCILED' || p.status === 'EXPLAINED');
    const revenueOk = periodsOk(recon.periods);
    const expensesOk = expenseRecon ? periodsOk(expenseRecon.periods) : false;
    const unresolved = [...recon.periods, ...(expenseRecon?.periods || [])].some((p) => p.status === 'VARIANCE');
    const tone: 'good' | 'bad' | 'pending' = revenueOk && expensesOk ? 'good' : unresolved ? 'bad' : 'pending';
    const headline =
      tone === 'good'
        ? 'Bank activity supports the revenue and expenses reported by the seller.'
        : tone === 'bad'
          ? 'Bank activity does not fully support the revenue and expenses reported by the seller.'
          : 'The cash proof is not complete, so it cannot yet confirm that bank activity supports reported revenue and expenses.';
    const pctOf = (amount: number, base: number | null) => (base ? ` (${formatPercent((Math.abs(amount) / Math.abs(base)) * 100)})` : '');
    const parts: string[] = [];
    const rev = recon.total;
    if (rev.difference !== null && rev.reportedRevenue !== null) {
      parts.push(
        Math.abs(rev.difference) < 0.5
          ? `Reported revenue of ${money(rev.reportedRevenue)} agrees to verified customer collections.`
          : `Reported revenue of ${money(rev.reportedRevenue)} is ${money(Math.abs(rev.difference))}${pctOf(rev.difference, rev.reportedRevenue)} ${rev.difference > 0 ? 'more' : 'less'} than verified customer collections support${rev.difference > 0 ? '' : ', which is conservative for the lender'}.`,
      );
    }
    const exp = expenseRecon?.total;
    if (exp && exp.difference !== null && exp.reportedCosts !== null) {
      parts.push(
        Math.abs(exp.difference) < 0.5
          ? `Reported operating costs of ${money(exp.reportedCosts)} agree to operating payments out of the bank.`
          : `Reported operating costs of ${money(exp.reportedCosts)} are ${money(Math.abs(exp.difference))}${pctOf(exp.difference, exp.reportedCosts)} ${exp.difference < 0 ? 'less than the operating payments out of the bank, so some costs may be missing or understated' : 'more than the operating payments out of the bank'}.`,
      );
    }
    if (rev.difference !== null && exp && exp.difference !== null && rev.reportedRevenue) {
      const earningsGap = rev.difference - exp.difference;
      const material = Math.abs(earningsGap) > (Math.abs(rev.reportedRevenue) * recon.tolerancePct) / 100;
      parts.push(
        !material
          ? `Taken together, reported earnings are within ${recon.tolerancePct}% of revenue of what bank activity supports for the review period.`
          : earningsGap > 0
            ? `Taken together, the books show earnings about ${money(earningsGap)} higher than bank activity supports for the review period. Unless explained, that amount should not be relied on to size the loan.`
            : `Taken together, the books show earnings about ${money(-earningsGap)} lower than bank activity supports for the review period, so reported earnings are not overstated.`,
      );
    }
    return { tone, headline, detail: parts.join(' ') };
  })();

  const taxYears = data?.taxReturns ?? [];
  const taxConclusion = taxReturnConclusion(taxYears, recon?.tolerancePct ?? engagement?.revenueTolerancePct ?? 0);

  const isLoading = Boolean(companyId) && !data && !error;

  return (
    <div className="cash-proof-report" style={{ border: '1px solid #e2e8f0', borderRadius: '10px', overflow: 'hidden', background: '#fff' }}>
      <style>{`
        @media print {
          @page { size: letter landscape; margin: 0.4in; }
          .cash-proof-report { border: none !important; border-radius: 0 !important; overflow: visible !important; }
          .cash-proof-report * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          .cash-proof-report-content { display: block !important; }
          .cash-proof-report-section { margin-bottom: 20px; break-inside: auto; page-break-inside: auto; }
          .cash-proof-section-title { break-after: avoid; page-break-after: avoid; }
          .cash-proof-report p { orphans: 3; widows: 3; }
          .cash-proof-report table { max-width: 100% !important; }
          .cash-proof-report table thead { display: table-header-group; }
          .cash-proof-report table tr { break-inside: avoid; page-break-inside: avoid; }
          .cash-proof-report table th,
          .cash-proof-report table td { overflow-wrap: anywhere; vertical-align: top; }
          .cash-proof-report table th { white-space: normal !important; }
          .cash-proof-report [style*="overflow"] { overflow: visible !important; }
          .cash-proof-transaction-exception-card { break-inside: avoid; page-break-inside: avoid; }
          .cash-proof-tie-out-sample { break-inside: avoid; page-break-inside: avoid; }
        }
      `}</style>
      <div style={{ padding: '18px 20px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
        <div style={{ fontSize: '20px', color: '#0f172a', fontWeight: 800, letterSpacing: '-0.02em' }}>{reportTitle}</div>
        <div style={{ fontSize: '18px', color: '#1e293b', fontWeight: 800, marginTop: '6px' }}>Cash Proof</div>
        <div style={{ fontSize: '16px', color: '#475569', marginTop: '4px', lineHeight: 1.45 }}>
          Prepared for: <strong>{companyName}</strong> | Generated: {new Date().toLocaleDateString('en-US', { timeZone: APP_TIME_ZONE })}
        </div>
      </div>
      <div className="cash-proof-report-content" style={{ padding: '16px 18px', display: 'grid', gap: '20px' }}>
        {error && <div style={{ color: '#b91c1c', fontSize: '13px' }}>{error}</div>}
        {isLoading ? (
          <div data-report-loading="true" style={{ fontSize: '13px', color: '#64748b' }}>Loading cash proof…</div>
        ) : !engagement ? (
          <div style={{ fontSize: '13px', color: '#64748b' }}>
            The cash proof has not been started for this company. Start it from Valuation › SDE › Cash Proof.
          </div>
        ) : (
          <>
            {selections.summary && (
              <div className="cash-proof-report-section">
                <div className="cash-proof-section-title" style={sectionTitle}>Summary</div>
                {bottomLine && (
                  <div
                    style={{
                      border: `1px solid ${bottomLine.tone === 'good' ? '#6ee7b7' : bottomLine.tone === 'bad' ? '#fca5a5' : '#cbd5e1'}`,
                      borderLeft: `4px solid ${bottomLine.tone === 'good' ? '#047857' : bottomLine.tone === 'bad' ? '#b91c1c' : '#64748b'}`,
                      background: bottomLine.tone === 'good' ? '#ecfdf5' : bottomLine.tone === 'bad' ? '#fef2f2' : '#f8fafc',
                      borderRadius: '8px',
                      padding: '10px 12px',
                      marginBottom: '10px',
                    }}
                  >
                    <div style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a' }}>{bottomLine.headline}</div>
                    {bottomLine.detail && <p style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, margin: '4px 0 0' }}>{bottomLine.detail}</p>}
                  </div>
                )}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: '8px', marginBottom: '10px' }}>
                  {[
                    ['Review Period', `${formatMonthLabel(engagement.periodStartMonth)} – ${formatMonthLabel(engagement.periodEndMonth)}`],
                    ['Bank Accounts', String(includedAccounts.length)],
                    ['Statements Tested', String(data!.summary.accountMonths)],
                    ['Tied / Cleared', `${data!.summary.tied} / ${data!.summary.cleared}`],
                    ['Open Exceptions', String(data!.summary.exceptions + data!.summary.transactionExceptionsOpen)],
                    [
                      'Revenue Supported',
                      recon
                        ? `${recon.periods.filter((p) => p.status === 'RECONCILED' || p.status === 'EXPLAINED').length} of ${recon.periods.length} years`
                        : '—',
                    ],
                    [
                      'Expenses Supported',
                      expenseRecon
                        ? `${expenseRecon.periods.filter((p) => p.status === 'RECONCILED' || p.status === 'EXPLAINED').length} of ${expenseRecon.periods.length} years`
                        : '—',
                    ],
                  ].map(([label, value]) => (
                    <div key={label} style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '8px 10px', background: '#f8fafc' }}>
                      <div style={{ fontSize: '10px', color: '#64748b', fontWeight: 600 }}>{label}</div>
                      <div style={{ fontSize: '14px', color: '#1e293b', fontWeight: 700, marginTop: '2px' }}>{value}</div>
                    </div>
                  ))}
                </div>
                <p style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, margin: 0 }}>{conclusion}</p>
                {transactionConclusion && (
                  <p style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, margin: '6px 0 0' }}>{transactionConclusion}</p>
                )}
                {revenueConclusion && (
                  <p style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, margin: '6px 0 0' }}>{revenueConclusion}</p>
                )}
                {expenseConclusion && (
                  <p style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, margin: '6px 0 0' }}>{expenseConclusion}</p>
                )}
                {taxConclusion && (
                  <p style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, margin: '6px 0 0' }}>{taxConclusion}</p>
                )}
                {engagement.status === 'LOCKED' && engagement.lockedAt && (
                  <p style={{ fontSize: '11px', color: '#64748b', margin: '6px 0 0' }}>Cash proof locked {formatEstDateTime(engagement.lockedAt)}.</p>
                )}
                {excludedAccounts.length > 0 && (
                  <p style={{ fontSize: '11px', color: '#64748b', margin: '6px 0 0' }}>
                    Excluded accounts: {excludedAccounts.map((a) => `${a.accountName} (${a.exclusionReason || 'no reason given'})`).join('; ')}.
                  </p>
                )}
              </div>
            )}

            {selections.tieOutDetail && (
              <div className="cash-proof-report-section">
                <div className="cash-proof-section-title" style={sectionTitle}>Tie-Out Detail</div>
                {reportedSamples.length === 0 ? (
                  <div style={{ fontSize: '12px', color: '#64748b' }}>No months sampled yet.</div>
                ) : (
                  <table className="cash-proof-tie-out-table" style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
                    <colgroup>
                      <col style={{ width: '22%' }} />
                      <col style={{ width: '8%' }} />
                      {Array.from({ length: 7 }, (_, index) => <col key={index} style={{ width: '8.5%' }} />)}
                      <col style={{ width: '10.5%' }} />
                    </colgroup>
                    <thead>
                      <tr>
                        <th style={{ ...th, textAlign: 'left' }}>Account</th>
                        <th style={{ ...th, textAlign: 'left' }}>Month</th>
                        {[
                          'Statement Beginning',
                          'Statement Deposits',
                          'Statement Withdrawals',
                          'Statement Ending',
                          'Reconciling Items',
                          'Book Balance',
                          'Difference',
                        ].map((label) => (
                          <th key={label} style={{ ...th, whiteSpace: 'normal', lineHeight: 1.2 }}>{label}</th>
                        ))}
                        <th style={{ ...th, textAlign: 'center' }}>Status</th>
                      </tr>
                    </thead>
                    {reportedSamples.map((s) => {
                      const note = s.status === 'CLEARED' ? s.resolutionNote : s.exceptionNote;
                      return (
                        <tbody key={s.id} className="cash-proof-tie-out-sample">
                          <tr>
                            <td style={{ ...td, textAlign: 'left' }}>{accountName(s.bankAccountId)}</td>
                            <td style={{ ...td, textAlign: 'left', whiteSpace: 'nowrap' }}>{formatMonthLabel(s.month)}</td>
                            <td style={td}>{money(s.statementBeginning)}</td>
                            <td style={td}>{money(s.statementDeposits)}</td>
                            <td style={td}>{money(s.statementWithdrawals)}</td>
                            <td style={td}>{money(s.statementEnding)}</td>
                            <td style={td}>{money(s.reconcilingItems)}</td>
                            <td style={td}>{money(s.tieOut.bookBalance)}</td>
                            <td style={{ ...td, fontWeight: 700 }}>{money(s.tieOut.difference)}</td>
                            <td style={{ ...td, textAlign: 'center' }}>
                              <span style={badge(STATUS_COLORS[s.status])}>{SAMPLE_STATUS_LABELS[s.status]}</span>
                            </td>
                          </tr>
                          {note && (
                            <tr>
                              <td colSpan={10} style={{ ...td, textAlign: 'left', color: '#475569' }}>
                                <strong>{s.status === 'CLEARED' ? 'Resolution:' : 'Exception:'}</strong> {note}
                              </td>
                            </tr>
                          )}
                        </tbody>
                      );
                    })}
                  </table>
                )}

                <div style={{ fontSize: '12px', fontWeight: 700, color: '#1e293b', margin: '16px 0 6px' }}>Month-End Book Cash by Account</div>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      <th style={{ ...th, textAlign: 'left' }}>Month</th>
                      {includedAccounts.map((account) => {
                        const name = accountName(account.id);
                        return (
                          <th key={account.id} title={name} style={{ ...th, whiteSpace: 'normal', lineHeight: 1.15, verticalAlign: 'middle' }}>
                            <div
                              style={{
                                display: '-webkit-box',
                                WebkitBoxOrient: 'vertical',
                                WebkitLineClamp: 2,
                                overflow: 'hidden',
                                overflowWrap: 'anywhere',
                              }}
                            >
                              {name}
                            </div>
                          </th>
                        );
                      })}
                      <th style={th}>Total Book Cash</th>
                      <th style={th}>Balance Sheet Cash</th>
                      <th style={th}>Difference</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportMonths.map((month) => (
                      <tr key={month}>
                        <td style={{ ...td, textAlign: 'left', fontWeight: 600, whiteSpace: 'nowrap' }}>{formatMonthLabel(month)}</td>
                        {includedAccounts.map((account) => <td key={account.id} style={td}>{money(account.balances[month]?.value)}</td>)}
                        <td style={{ ...td, fontWeight: 700 }}>{money(data!.completeness[month]?.bookTotal)}</td>
                        <td style={{ ...td, fontWeight: 700 }}>{money(data!.completeness[month]?.balanceSheetCash)}</td>
                        <td style={{ ...td, fontWeight: 700 }}>{money(data!.completeness[month]?.difference)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                {statementScanRows.length > 0 && (
                  <>
                    <div style={{ fontSize: '12px', fontWeight: 700, color: '#1e293b', margin: '16px 0 6px' }}>Statement Reading</div>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                      <thead>
                        <tr>
                          <th style={{ ...th, textAlign: 'left' }}>Account</th>
                          <th style={{ ...th, textAlign: 'left' }}>Month</th>
                          <th style={th}>Beginning</th>
                          <th style={th}>Deposits</th>
                          <th style={th}>Withdrawals</th>
                          <th style={th}>Ending</th>
                          <th style={{ ...th, textAlign: 'center' }}>Result</th>
                          <th style={{ ...th, textAlign: 'left' }}>Detail</th>
                        </tr>
                      </thead>
                      <tbody>
                        {statementScanRows.map((result) => (
                          <tr key={result.documentId}>
                            <td style={{ ...td, textAlign: 'left' }}>{result.bankAccountId ? accountName(result.bankAccountId) : '—'}</td>
                            <td style={{ ...td, textAlign: 'left' }}>{result.month ? formatMonthLabel(result.month) : '—'}</td>
                            <td style={td}>{money(result.parsed?.beginning)}</td>
                            <td style={td}>{money(result.parsed?.deposits)}</td>
                            <td style={td}>{money(result.parsed?.withdrawals)}</td>
                            <td style={td}>{money(result.parsed?.ending)}</td>
                            <td style={{ ...td, textAlign: 'center' }}><span style={badge(SCAN_STATUS[result.status].colors)}>{SCAN_STATUS[result.status].label}</span></td>
                            <td style={{ ...td, textAlign: 'left' }}>{result.message}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                )}
              </div>
            )}

            {selections.exceptions && (
              <div className="cash-proof-report-section">
                <div className="cash-proof-section-title" style={sectionTitle}>Exceptions</div>
                {exceptions.length === 0 ? (
                  <div style={{ fontSize: '12px', color: '#64748b' }}>No exceptions were identified in the sampled months.</div>
                ) : (
                  <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                    <thead>
                      <tr>
                        <th style={{ ...th, textAlign: 'left' }}>Account</th>
                        <th style={{ ...th, textAlign: 'left' }}>Month</th>
                        <th style={th}>Difference</th>
                        <th style={{ ...th, textAlign: 'left' }}>Exception</th>
                        <th style={{ ...th, textAlign: 'left' }}>Resolution</th>
                      </tr>
                    </thead>
                    <tbody>
                      {exceptions.map((s) => (
                        <tr key={s.id}>
                          <td style={{ ...td, textAlign: 'left' }}>{accountName(s.bankAccountId)}</td>
                          <td style={{ ...td, textAlign: 'left' }}>{formatMonthLabel(s.month)}</td>
                          <td style={td}>{money(s.tieOut.difference)}</td>
                          <td style={{ ...td, textAlign: 'left' }}>{s.exceptionNote || '—'}</td>
                          <td style={{ ...td, textAlign: 'left' }}>{s.status === 'CLEARED' ? s.resolutionNote : 'Open'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {transactionMatch && (
                  <>
                    <div style={{ fontSize: '12px', fontWeight: 700, color: '#1e293b', margin: '14px 0 6px' }}>Transaction Testing</div>
                    <p style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, margin: '0 0 8px' }}>{transactionConclusion}</p>
                    {transactionAccounts.length > 0 && (
                      <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '10px' }}>
                        <thead>
                          <tr>
                            <th style={{ ...th, textAlign: 'left' }}>Account</th>
                            <th style={th}>Months With Bank Detail</th>
                            <th style={th}>Bank Transactions</th>
                            <th style={th}>Matched</th>
                            <th style={th}>Bank Dollars Matched</th>
                            <th style={th}>Not Yet Cleared</th>
                            <th style={th}>Months Totals-Tested</th>
                          </tr>
                        </thead>
                        <tbody>
                          {transactionAccounts.map((account) => (
                            <tr key={account.bankAccountId}>
                              <td style={{ ...td, textAlign: 'left', fontWeight: 600 }}>{accountName(account.bankAccountId)}</td>
                              <td style={td}>{account.bankMonths.length}</td>
                              <td style={td}>{account.bankLines.toLocaleString()}</td>
                              <td style={td}>{account.matchedBankLines.toLocaleString()}</td>
                              <td style={td}>{account.bankDollars > 0 ? `${((account.matchedBankDollars / account.bankDollars) * 100).toFixed(1)}%` : '—'}</td>
                              <td style={td}>{account.outstandingBookLines.toLocaleString()}</td>
                              <td style={td}>{account.totalsTestedMonths}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {transactionTypeTotals.length > 0 && (
                      <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '10px' }}>
                        <thead>
                          <tr>
                            <th style={{ ...th, textAlign: 'left' }}>Exception Type</th>
                            <th style={th}>Found</th>
                            <th style={th}>Open</th>
                            <th style={th}>Dollars</th>
                          </tr>
                        </thead>
                        <tbody>
                          {transactionTypeTotals.map((t) => (
                            <tr key={t.type}>
                              <td style={{ ...td, textAlign: 'left' }}>{TRANSACTION_EXCEPTION_TYPES[t.type].label}</td>
                              <td style={td}>{t.count}</td>
                              <td style={{ ...td, fontWeight: t.open ? 700 : 400 }}>{t.open}</td>
                              <td style={td}>{ACCOUNT_LEVEL_EXCEPTIONS.has(t.type) ? '—' : money(t.dollars)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    <div style={{ fontSize: '12px', fontWeight: 700, color: '#1e293b', margin: '6px 0 6px' }}>Transaction Exceptions</div>
                    {transactionExceptions.length === 0 ? (
                      <div style={{ fontSize: '12px', color: '#64748b' }}>No differences were found between the books and the bank transactions.</div>
                    ) : (
                      <div style={{ display: 'grid', gap: '7px' }}>
                        {transactionExceptions.map((e) => (
                          <div key={e.id} className="cash-proof-transaction-exception-card" style={{ border: '1px solid #e2e8f0', borderRadius: '6px', padding: '8px 10px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px 12px', flexWrap: 'wrap' }}>
                              <span style={badge(SEVERITY_COLORS[e.severity])}>{SEVERITY_LABELS[e.severity]}</span>
                              <span style={{ fontSize: '11px', color: '#334155', fontWeight: 600 }}>{e.bankAccountId ? accountName(e.bankAccountId) : 'Not in the books'}</span>
                              <span style={{ fontSize: '11px', color: '#64748b' }}>
                                {e.date ? `${Number(e.date.slice(5, 7))}/${Number(e.date.slice(8, 10))}/${e.date.slice(0, 4)}` : '—'}
                              </span>
                              <span style={{ fontSize: '11px', color: '#1e293b', fontWeight: 700, marginLeft: 'auto' }}>
                                {ACCOUNT_LEVEL_EXCEPTIONS.has(e.type) ? '—' : money(e.amount)}
                              </span>
                              <span style={{ fontSize: '10px', color: e.status === 'OPEN' ? '#b45309' : '#047857', fontWeight: 700 }}>
                                {TRANSACTION_EXCEPTION_STATUS_LABELS[e.status]}
                              </span>
                            </div>
                            <div style={{ fontSize: '11px', color: '#1e293b', lineHeight: 1.45, marginTop: '6px' }}>
                              <strong>{TRANSACTION_EXCEPTION_TYPES[e.type]?.label || e.type}.</strong> {e.description}
                            </div>
                            {e.status === 'CLEARED' && (
                              <div style={{ borderTop: '1px solid #f1f5f9', color: '#475569', fontSize: '11px', lineHeight: 1.45, marginTop: '6px', paddingTop: '6px' }}>
                                <strong>Resolution:</strong> {e.resolutionNote || 'Cleared'}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {selections.depositsToRevenue && recon && (
              <div className="cash-proof-report-section">
                <div className="cash-proof-section-title" style={sectionTitle}>Deposits to Revenue</div>
                <div style={{ fontSize: '12px', fontWeight: 700, color: '#1e293b', margin: '0 0 6px' }}>Statement Deposits by Account</div>
                {depositMonthGroups.map((months) => (
                  <div key={months[0]} style={{ marginBottom: '14px' }}>
                    {depositMonthGroups.length > 1 && (
                      <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 700, margin: '0 0 5px' }}>
                        {formatMonthLabel(months[0])} – {formatMonthLabel(months[months.length - 1])}
                      </div>
                    )}
                    <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
                      <colgroup>
                        <col style={{ width: '24%' }} />
                        {months.map((month) => <col key={month} style={{ width: `${76 / months.length}%` }} />)}
                      </colgroup>
                      <thead>
                        <tr>
                          <th style={{ ...th, textAlign: 'left', whiteSpace: 'normal' }}>Account</th>
                          {months.map((month) => <th key={month} style={{ ...th, whiteSpace: 'normal' }}>{formatMonthLabel(month)}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {includedAccounts.map((account) => (
                          <tr key={account.id}>
                            <td style={{ ...td, textAlign: 'left', fontWeight: 600 }}>
                              {accountName(account.id)}
                              {account.depositsCategory ? ` — all deposits treated as ${REVENUE_ADJUSTMENT_CATEGORIES[account.depositsCategory].label.toLowerCase()}` : ''}
                            </td>
                            {months.map((month) => <td key={month} style={{ ...td, padding: '5px 3px', fontSize: '10px' }}>{money(account.deposits[month]?.value)}</td>)}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      <th style={{ ...th, textAlign: 'left' }} />
                      {reconColumns.map((p) => (
                        <th key={p.key} style={th}>
                          {p.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {reconRows.map((row) => (
                      <tr key={row.key}>
                        <td
                          style={{
                            ...td,
                            textAlign: 'left',
                            fontWeight: row.emphasis ? 700 : 400,
                            borderTop: row.topBorder && row.key !== 'bankDeposits' ? '2px solid #e2e8f0' : undefined,
                          }}
                        >
                          {row.label}
                        </td>
                        {reconColumns.map((p) => (
                          <td
                            key={p.key}
                            style={{
                              ...td,
                              fontWeight: row.emphasis ? 700 : 400,
                              borderTop: row.topBorder && row.key !== 'bankDeposits' ? '2px solid #e2e8f0' : undefined,
                            }}
                          >
                            {money(row.value(p))}
                          </td>
                        ))}
                      </tr>
                    ))}
                    <tr>
                      <td style={{ ...td, textAlign: 'left' }}>Variance</td>
                      {reconColumns.map((p) => (
                        <td key={p.key} style={td}>
                          {formatPercent(p.variancePct)}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td style={{ ...td, textAlign: 'left' }}>Status</td>
                      {reconColumns.map((p) => (
                        <td key={p.key} style={td}>
                          <span style={badge(REVENUE_STATUS_COLORS[p.status])}>{REVENUE_STATUS_LABELS[p.status]}</span>
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>

                {usedCategories.length > 0 && (
                  <>
                    <div style={{ fontSize: '12px', fontWeight: 700, color: '#1e293b', margin: '14px 0 6px' }}>
                      Non-Revenue Deposits and Adjustments
                    </div>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                      <thead>
                        <tr>
                          <th style={{ ...th, textAlign: 'left' }}>Category</th>
                          {reconColumns.map((p) => (
                            <th key={p.key} style={th}>
                              {p.label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {usedCategories.map((c) => (
                          <tr key={c}>
                            <td style={{ ...td, textAlign: 'left' }}>{REVENUE_ADJUSTMENT_CATEGORIES[c].label}</td>
                            {reconColumns.map((p) => {
                              const amount = p.byCategory[c];
                              return (
                                <td key={p.key} style={td}>
                                  {amount ? money(REVENUE_ADJUSTMENT_CATEGORIES[c].sign * amount) : '—'}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                )}

                {includedAccounts.some((a) => a.depositsCategory) && (
                  <p style={{ fontSize: '11px', color: '#64748b', margin: '6px 0 0' }}>
                    All deposits to these accounts were treated as non-revenue:{' '}
                    {includedAccounts
                      .filter((a) => a.depositsCategory)
                      .map((a) => `${accountName(a.id)} (${REVENUE_ADJUSTMENT_CATEGORIES[a.depositsCategory!].label.toLowerCase()})`)
                      .join('; ')}
                    .
                  </p>
                )}

                {recon.periods.some((p) => p.note) && (
                  <div style={{ marginTop: '12px', display: 'grid', gap: '6px' }}>
                    {recon.periods
                      .filter((p) => p.note)
                      .map((p) => (
                        <p key={p.key} style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, margin: 0 }}>
                          <strong>{p.label}:</strong> {p.note}
                        </p>
                      ))}
                  </div>
                )}
                <p style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, margin: '10px 0 0' }}>{revenueConclusion}</p>
              </div>
            )}

            {selections.disbursementsToExpenses && expenseRecon && (
              <div className="cash-proof-report-section">
                <div className="cash-proof-section-title" style={sectionTitle}>Disbursements to Expenses</div>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      <th style={{ ...th, textAlign: 'left' }} />
                      {expenseColumns.map((p) => (
                        <th key={p.key} style={th}>
                          {p.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {expenseRows.map((row) => (
                      <tr key={row.key}>
                        <td
                          style={{
                            ...td,
                            textAlign: 'left',
                            fontWeight: row.emphasis ? 700 : 400,
                            borderTop: row.topBorder && row.key !== 'openingCash' ? '2px solid #e2e8f0' : undefined,
                          }}
                        >
                          {row.label}
                        </td>
                        {expenseColumns.map((p) => (
                          <td
                            key={p.key}
                            style={{
                              ...td,
                              fontWeight: row.emphasis ? 700 : 400,
                              borderTop: row.topBorder && row.key !== 'openingCash' ? '2px solid #e2e8f0' : undefined,
                            }}
                          >
                            {money(row.value(p))}
                          </td>
                        ))}
                      </tr>
                    ))}
                    <tr>
                      <td style={{ ...td, textAlign: 'left' }}>Variance</td>
                      {expenseColumns.map((p) => (
                        <td key={p.key} style={td}>
                          {formatPercent(p.variancePct)}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td style={{ ...td, textAlign: 'left' }}>Status</td>
                      {expenseColumns.map((p) => (
                        <td key={p.key} style={td}>
                          <span style={badge(REVENUE_STATUS_COLORS[p.status])}>{REVENUE_STATUS_LABELS[p.status]}</span>
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>

                {usedExpenseCategories.length > 0 && (
                  <>
                    <div style={{ fontSize: '12px', fontWeight: 700, color: '#1e293b', margin: '14px 0 6px' }}>
                      Non-Operating Payments and Adjustments
                    </div>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                      <thead>
                        <tr>
                          <th style={{ ...th, textAlign: 'left' }}>Category</th>
                          {expenseColumns.map((p) => (
                            <th key={p.key} style={th}>
                              {p.label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {usedExpenseCategories.map((c) => (
                          <tr key={c}>
                            <td style={{ ...td, textAlign: 'left' }}>{EXPENSE_ADJUSTMENT_CATEGORIES[c].label}</td>
                            {expenseColumns.map((p) => {
                              const amount = p.byCategory[c];
                              return (
                                <td key={p.key} style={td}>
                                  {amount ? money(EXPENSE_ADJUSTMENT_CATEGORIES[c].sign * amount) : '—'}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                )}

                {expenseRecon.periods.some((p) => p.note) && (
                  <div style={{ marginTop: '12px', display: 'grid', gap: '6px' }}>
                    {expenseRecon.periods
                      .filter((p) => p.note)
                      .map((p) => (
                        <p key={p.key} style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, margin: 0 }}>
                          <strong>{p.label}:</strong> {p.note}
                        </p>
                      ))}
                  </div>
                )}
                <p style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, margin: '10px 0 0' }}>{expenseConclusion}</p>
              </div>
            )}

            {selections.taxReturns && taxYears.length > 0 && (
              <div className="cash-proof-report-section">
                <div className="cash-proof-section-title" style={sectionTitle}>Tax Return Revenue</div>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      <th style={{ ...th, textAlign: 'left' }} />
                      {taxYears.map((y) => (
                        <th key={y.key} style={th}>
                          {y.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {(
                      [
                        ['Form', (y) => (y.entry?.form ? TAX_RETURN_FORMS[y.entry.form].label : '—'), false],
                        ['Accounting Method', (y) => (y.entry ? TAX_RETURN_BASIS_LABELS[y.entry.basis] : '—'), false],
                        ['Gross Receipts or Sales', (y) => money(y.entry?.grossReceipts), false],
                        ['Less: Returns and Allowances', (y) => money(y.entry?.returnsAllowances === null || y.entry?.returnsAllowances === undefined ? null : -y.entry.returnsAllowances), false],
                        ['Tax Return Revenue', (y) => money(y.taxRevenue), true],
                        ['Reported Revenue (Books)', (y) => money(y.reportedRevenue), false],
                        ['Difference (Books − Tax Return)', (y) => money(y.bookDifference), true],
                        ['Customer Receipts (Bank Deposits)', (y) => money(y.customerReceipts), false],
                        ['Difference (Deposits − Tax Return)', (y) => money(y.depositsDifference), true],
                        [
                          'Variance (Tested)',
                          (y) => formatPercent(y.comparedTo === 'DEPOSITS' ? y.depositsVariancePct : y.bookVariancePct),
                          false,
                        ],
                      ] as Array<[string, (y: (typeof taxYears)[number]) => string, boolean]>
                    ).map(([label, value, emphasis]) => (
                      <tr key={label}>
                        <td style={{ ...td, textAlign: 'left', fontWeight: emphasis ? 700 : 400 }}>{label}</td>
                        {taxYears.map((y) => (
                          <td key={y.key} style={{ ...td, fontWeight: emphasis ? 700 : 400 }}>
                            {y.status === 'NOT_PROVIDED' && label !== 'Reported Revenue (Books)' && label !== 'Customer Receipts (Bank Deposits)'
                              ? '—'
                              : value(y)}
                          </td>
                        ))}
                      </tr>
                    ))}
                    <tr>
                      <td style={{ ...td, textAlign: 'left' }}>Status</td>
                      {taxYears.map((y) => (
                        <td key={y.key} style={td}>
                          <span style={badge(TAX_RETURN_STATUS_COLORS[y.status])}>{TAX_RETURN_STATUS_LABELS[y.status]}</span>
                          {y.status === 'INCOMPLETE' && (
                            <div style={{ fontSize: '10px', color: '#64748b', marginTop: '4px', lineHeight: 1.4 }}>
                              {y.comparedTo === 'DEPOSITS'
                                ? `${y.missingDeposits} statement${y.missingDeposits === 1 ? '' : 's'} still missing deposits.`
                                : 'Reported revenue is missing from the books.'}
                            </div>
                          )}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td style={{ ...td, textAlign: 'left' }}>Return</td>
                      {taxYears.map((y) => (
                        <td key={y.key} style={{ ...td, textAlign: 'left' }}>
                          {data!.taxReturnDocuments.find((document) => document.id === y.entry?.dataRoomDocumentId)?.originalFileName || '—'}
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
                {taxYears.some((y) => y.entry?.note && y.status !== 'NOT_PROVIDED') && (
                  <div style={{ marginTop: '10px', display: 'grid', gap: '6px' }}>
                    {taxYears
                      .filter((y) => y.entry?.note && y.status !== 'NOT_PROVIDED')
                      .map((y) => (
                        <p key={y.key} style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, margin: 0 }}>
                          <strong>{y.label} tax return:</strong> {y.entry!.note}
                        </p>
                      ))}
                  </div>
                )}
                <p style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, margin: '10px 0 0' }}>{taxConclusion}</p>
                {(data!.taxReturnScan?.results || []).length > 0 && (
                  <>
                    <div style={{ fontSize: '12px', fontWeight: 700, color: '#1e293b', margin: '16px 0 6px' }}>Tax Return Reading</div>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                      <thead>
                        <tr>
                          <th style={{ ...th, textAlign: 'left' }}>Fiscal Year</th>
                          <th style={{ ...th, textAlign: 'left' }}>Form Read</th>
                          <th style={th}>Gross Receipts or Sales</th>
                          <th style={th}>Returns and Allowances</th>
                          <th style={{ ...th, textAlign: 'center' }}>Result</th>
                          <th style={{ ...th, textAlign: 'left' }}>Detail</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data!.taxReturnScan!.results.map((result) => (
                          <tr key={result.documentId}>
                            <td style={{ ...td, textAlign: 'left' }}>{result.periodKey ? taxYears.find((year) => year.key === result.periodKey)?.label || result.periodKey : '—'}</td>
                            <td style={{ ...td, textAlign: 'left' }}>{result.parsed?.form ? TAX_RETURN_FORMS[result.parsed.form].label : '—'}</td>
                            <td style={td}>{money(result.parsed?.grossReceipts)}</td>
                            <td style={td}>{result.parsed?.returnsAllowances == null ? '—' : money(-result.parsed.returnsAllowances)}</td>
                            <td style={{ ...td, textAlign: 'center' }}><span style={badge(TAX_SCAN_STATUS[result.status].colors)}>{TAX_SCAN_STATUS[result.status].label}</span></td>
                            <td style={{ ...td, textAlign: 'left' }}>{result.message}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                )}
              </div>
            )}

            {selections.methodology && (
              <div className="cash-proof-report-section">
                <div className="cash-proof-section-title" style={sectionTitle}>Methodology</div>
                <p style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, margin: 0 }}>
                  Month-end cash balances for every bank account were taken from the company&apos;s accounting system for{' '}
                  {formatMonthLabel(engagement.periodStartMonth)} through {formatMonthLabel(engagement.periodEndMonth)} and
                  reconciled in total to balance sheet cash. Bank statements were requested for the latest month, each fiscal
                  year-end ({FISCAL_MONTHS[engagement.fiscalYearEndMonth - 1]}), any month with an unusual balance swing
                  (more than two standard deviations from the account&apos;s average monthly change), and four additional months
                  selected at random from the remaining period. The random draw is seeded and reproducible
                  {engagement.sampledAt ? ` (drawn ${formatEstDateTime(engagement.sampledAt)})` : ''}. Each statement was
                  checked to foot (beginning balance plus deposits less withdrawals equals ending balance), for continuity
                  with the prior month where both were sampled, and agreed to book cash within{' '}
                  {money(engagement.balanceTolerance)} after documented reconciling items. Where a difference could not be
                  explained, the sample was expanded by three further months.
                </p>
                <p style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, margin: '8px 0 0' }}>
                  Revenue was tested against every bank statement in the review period, not a sample. Total deposits for each
                  account and month were reduced by deposits that are not customer payments (transfers between company accounts,
                  loan proceeds, owner contributions, customer funds held, sales tax, and other non-operating receipts), increased
                  by processor fees netted from deposits and customer receipts held outside the tested accounts, and adjusted for
                  the change in receivables
                  {reconRows.some((r) => r.key === 'contractAssets' || r.key === 'contractLiabilities')
                    ? ', contract assets, and deferred revenue'
                    : ''}{' '}
                  to arrive at implied revenue. Implied revenue was compared with revenue reported in the books for each fiscal
                  year, with differences over {recon?.tolerancePct ?? engagement.revenueTolerancePct}% of reported revenue
                  requiring a documented explanation.
                </p>
                {expenseRecon && (
                  <p style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, margin: '8px 0 0' }}>
                    Expenses were tested the same way. Cash paid out of the tested accounts each month was calculated as opening
                    book cash plus statement deposits less closing book cash. Payments that are not operating costs (transfers
                    between company accounts, loan principal and interest, owner draws, asset purchases, income and sales tax,
                    customer funds, and refunds) were removed, operating costs paid from outside the tested accounts were added,
                    and the result was adjusted for the change in accounts payable
                    {expenseRows.some((r) => r.key === 'inventory') ? ' and inventory' : ''} to arrive at implied operating costs.
                    Implied operating costs were compared with cost of goods sold plus operating expenses reported in the books,
                    excluding interest and depreciation, for each fiscal year, with differences over{' '}
                    {expenseRecon.tolerancePct}% of reported costs requiring a documented explanation. Reported costs below the
                    bank payments point to expenses that may be missing or understated, which would overstate earnings.
                  </p>
                )}
                {taxYears.some((y) => y.status !== 'NOT_PROVIDED') && (
                  <p style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, margin: '8px 0 0' }}>
                    For each complete fiscal year, gross receipts less returns and allowances from the business income tax
                    return (Form 1120-S, 1120, or 1065 lines 1a through 1c, or Schedule C lines 1 through 3) were compared with
                    both revenue reported in the books and customer receipts from the bank statements. Returns filed on the
                    cash method were tested against customer receipts and returns filed on the accrual method against book
                    revenue, with differences over {recon?.tolerancePct ?? engagement.revenueTolerancePct}% of tax return
                    revenue requiring a documented explanation.
                  </p>
                )}
                {transactionMatch && (
                  <p style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, margin: '8px 0 0' }}>
                    Where the client provided bank transaction detail (a bank connection report or a reviewed transaction
                    export), every General Ledger entry to each bank account was matched to the bank&apos;s transactions: by check
                    number, then by amount within {transactionMatch.settings.exactWindowDays} days, then payments clearing up to{' '}
                    {transactionMatch.settings.lateClearingDays} days later, and finally batched deposits and split payments.
                    Bank activity with no book entry, book deposits that never reached the bank, payments outstanding more than{' '}
                    {transactionMatch.settings.staleCheckDays} days, and check amounts that differ were reported as exceptions;
                    bank fees and interest of {money(transactionMatch.settings.feeGroupMax)} or less were grouped by month. For
                    sampled months, uncleared items were used as the reconciling items. Months with statements only were tested by
                    comparing book and statement deposit and withdrawal totals, allowing for timing differences that reverse the
                    following month. Bank accounts with statements in the Data Room but no account in the books were reported as
                    exceptions.
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
