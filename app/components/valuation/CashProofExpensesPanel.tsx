'use client';

import { useMemo, useState, type CSSProperties } from 'react';
import {
  EXPENSE_ADJUSTMENT_CATEGORIES,
  EXPENSE_ADJUSTMENT_CATEGORY_ORDER,
  type ExpenseAdjustmentCategory,
} from '@/lib/cash-proof/expense-reconciliation';
import { AutoAdjustmentsTable, RevenueStatusBadge } from './CashProofDepositsPanel';
import { expenseReconciliationRows, formatMonthLabel, formatPercent, type CashProofResponse } from './cashProofClient';
import { buttonStyle, cardStyle, cardTitleStyle, inputStyle, stickyCol, tdStyle, thStyle } from './cashProofStyles';

type Money = (value: number | null | undefined) => string;
type Run = (label: string, body: Record<string, unknown>) => Promise<boolean>;

const sectionHeading: CSSProperties = cardTitleStyle;
const subHeading: CSSProperties = { ...cardTitleStyle, fontSize: '15px', marginBottom: '6px' };
const emptyAdjustment = { month: '', bankAccountId: '', category: '' as ExpenseAdjustmentCategory | '', amount: '', description: '' };

export default function CashProofExpensesPanel({
  data,
  canEdit,
  busy,
  run,
  money,
}: {
  data: CashProofResponse;
  canEdit: boolean;
  busy: string | null;
  run: Run;
  money: Money;
}) {
  const engagement = data.engagement!;
  const recon = data.expenseReconciliation;
  const months = useMemo(() => [...data.months].reverse(), [data.months]);
  const accounts = useMemo(() => data.accounts.filter((a) => a.included), [data]);
  const accountLabel = (id: string | null) => {
    const a = id ? data.accounts.find((x) => x.id === id) : null;
    return a ? a.accountName : 'All accounts';
  };

  const [adjustment, setAdjustment] = useState(emptyAdjustment);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});

  if (!recon) return null;
  const monthLines = months.map((m) => recon.months[m]);
  const monthHasDeposits = months.map((m) => accounts.some((a) => a.deposits[m]));
  const rows = expenseReconciliationRows([...monthLines, ...recon.periods, recon.total]);
  const notePeriods = recon.periods.filter(
    (p) => p.status === 'VARIANCE' || p.status === 'EXPLAINED' || (p.status === 'INCOMPLETE' && p.missingDeposits === 0),
  );
  const customerFundsAccounts = accounts.filter((a) => a.depositsCategory === 'CUSTOMER_FUNDS');
  const canAddAdjustment =
    canEdit && adjustment.month && adjustment.category && Number(adjustment.amount.replace(/[$,\s]/g, '')) > 0 && !busy;

  return (
    <>
      <div style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap' }}>
          <div>
            <div style={sectionHeading}>Disbursements to Expenses</div>
            <p style={{ fontSize: '14px', color: '#475569', margin: '6px 0 0', lineHeight: 1.5, maxWidth: 820 }}>
              Do the payments out of the bank support the costs in the books? Cash paid out each month is opening cash plus
              deposits less closing cash. Payments that are not operating costs (transfers between company accounts, loan
              payments, owner draws, asset purchases, taxes) are removed in Non-Operating Payments and Adjustments below. A
              fiscal year passes when the remaining operating payments, adjusted for payables and inventory, are within{' '}
              {recon.tolerancePct}% of reported cost of goods sold plus operating expenses (excluding interest and
              depreciation). Reported costs well below the payments suggest missing or understated expenses.
            </p>
            <div style={{ display: 'flex', gap: '14px', flexWrap: 'wrap', marginTop: '8px', fontSize: '14px', color: '#334155' }}>
              {recon.periods.map((p) => (
                <span key={p.key} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <strong>{p.label}</strong>
                  <RevenueStatusBadge status={p.status} />
                  <span style={{ color: '#64748b' }}>
                    {p.missingDeposits > 0
                      ? `${p.missingDeposits} statement(s) missing`
                      : p.variancePct !== null
                        ? `${formatPercent(p.variancePct)} difference`
                        : ''}
                  </span>
                </span>
              ))}
            </div>
          </div>
          <div style={{ fontSize: '13px', color: '#64748b', whiteSpace: 'nowrap' }}>
            Tolerance {recon.tolerancePct}% of reported costs per fiscal year.
          </div>
        </div>

        <div style={{ ...sectionHeading, fontSize: '15px', marginTop: '14px', marginBottom: '8px' }}>Cash Paid Out by Month</div>
        <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '8px' }}>
          <table style={{ borderCollapse: 'separate', borderSpacing: 0, width: '100%' }}>
            <thead>
              <tr>
                <th style={{ ...thStyle, ...stickyCol(260), background: '#f8fafc' }} />
                {months.map((m) => (
                  <th key={m} style={thStyle}>
                    {formatMonthLabel(m)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  <td
                    style={{
                      ...tdStyle,
                      ...stickyCol(260),
                      fontWeight: row.emphasis ? 700 : 600,
                      background: '#f8fafc',
                      borderTop: row.topBorder ? '2px solid #e2e8f0' : undefined,
                    }}
                  >
                    {row.label}
                  </td>
                  {monthLines.map((line, i) => (
                    <td
                      key={months[i]}
                      style={{
                        ...tdStyle,
                        fontWeight: row.emphasis ? 700 : 400,
                        borderTop: row.topBorder ? '2px solid #e2e8f0' : undefined,
                      }}
                    >
                      {!monthHasDeposits[i] ? (
                        <span style={{ color: '#94a3b8' }}>—</span>
                      ) : row.key === 'bankDeposits' && line.missingDeposits > 0 ? (
                        <span style={{ color: '#b45309' }} title={`${line.missingDeposits} statement(s) missing`}>
                          {money(line.bankDeposits)}*
                        </span>
                      ) : (
                        money(row.value(line))
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div style={{ fontSize: '14px', color: '#475569', marginTop: '8px', lineHeight: 1.5 }}>
          Deposits are the statement figures entered in Deposits to Revenue. Opening and closing cash are the book balances in
          Month-End Book Cash by Account; the balance before the first month is estimated from the balance sheet. An asterisk
          marks a month with statements still missing. Monthly differences are usually timing; the fiscal year totals below are
          what the proof is judged on.
        </div>
      </div>

      <div style={cardStyle}>
        <div style={sectionHeading}>Non-Operating Payments and Adjustments</div>
        <p style={{ fontSize: '14px', color: '#475569', margin: '6px 0 10px', lineHeight: 1.5, maxWidth: 820 }}>
          {data.bookPayments.supported
            ? 'Every payment out of these accounts is traced in the books to the account it was posted against. Transfers between company accounts, loan payments, owner draws, asset purchases, income and sales tax, and refunds are removed automatically. Enter by hand anything the books do not show, such as business costs paid from a personal card.'
            : 'These books do not show the other side of each payment, so non-operating payments are entered by hand: transfers between company accounts, loan payments, owner draws, asset purchases, income and sales tax, and refunds. Also add business costs paid from outside the tested accounts.'}
          {customerFundsAccounts.length > 0 &&
            ` Every payment out of ${customerFundsAccounts.map((a) => a.accountName).join(', ')} is removed as customer funds, because its deposits are marked as client money.`}
        </p>

        {data.bookPayments.supported && (
          <>
            <div style={subHeading}>Calculated from the Books</div>
            <AutoAdjustmentsTable
              adjustments={data.bookPayments.adjustments}
              categories={EXPENSE_ADJUSTMENT_CATEGORIES}
              emptyText="No transfers, loan payments, owner draws, or other non-operating payments were found in the books for these accounts."
              reasonLabel="Posted Against"
              showType
              accountLabel={accountLabel}
              money={money}
            />
          </>
        )}

        <div style={subHeading}>Entered by Hand</div>
        {canEdit && (
          <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: '10px' }}>
            <label style={{ fontSize: '13px', color: '#475569', width: 120 }}>
              Month
              <select
                value={adjustment.month}
                onChange={(e) => setAdjustment({ ...adjustment, month: e.target.value })}
                style={{ ...inputStyle, marginTop: '4px' }}
              >
                <option value="">Select…</option>
                {months.map((m) => (
                  <option key={m} value={m}>
                    {formatMonthLabel(m)}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ fontSize: '13px', color: '#475569', width: 200 }}>
              Account
              <select
                value={adjustment.bankAccountId}
                onChange={(e) => setAdjustment({ ...adjustment, bankAccountId: e.target.value })}
                style={{ ...inputStyle, marginTop: '4px' }}
              >
                <option value="">All accounts</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.accountName}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ fontSize: '13px', color: '#475569', width: 300 }}>
              Category
              <select
                value={adjustment.category}
                onChange={(e) => setAdjustment({ ...adjustment, category: e.target.value as ExpenseAdjustmentCategory })}
                style={{ ...inputStyle, marginTop: '4px' }}
                title={adjustment.category ? EXPENSE_ADJUSTMENT_CATEGORIES[adjustment.category].help : undefined}
              >
                <option value="">Select…</option>
                {EXPENSE_ADJUSTMENT_CATEGORY_ORDER.map((c) => (
                  <option key={c} value={c}>
                    {EXPENSE_ADJUSTMENT_CATEGORIES[c].sign < 0 ? 'Less: ' : 'Add: '}
                    {EXPENSE_ADJUSTMENT_CATEGORIES[c].label}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ fontSize: '13px', color: '#475569', width: 120 }}>
              Amount
              <input
                value={adjustment.amount}
                inputMode="decimal"
                onChange={(e) => setAdjustment({ ...adjustment, amount: e.target.value })}
                style={{ ...inputStyle, marginTop: '4px', textAlign: 'right' }}
              />
            </label>
            <label style={{ fontSize: '13px', color: '#475569', flex: 1, minWidth: 180 }}>
              Description
              <input
                value={adjustment.description}
                onChange={(e) => setAdjustment({ ...adjustment, description: e.target.value })}
                style={{ ...inputStyle, marginTop: '4px' }}
              />
            </label>
            <button
              style={buttonStyle('primary', !canAddAdjustment)}
              disabled={!canAddAdjustment}
              onClick={async () => {
                const ok = await run('add-expense-adjustment', {
                  action: 'add-expense-adjustment',
                  engagementId: engagement.id,
                  ...adjustment,
                  bankAccountId: adjustment.bankAccountId || null,
                });
                if (ok) setAdjustment({ ...emptyAdjustment, month: adjustment.month, bankAccountId: adjustment.bankAccountId });
              }}
            >
              {busy === 'add-expense-adjustment' ? 'Adding…' : 'Add'}
            </button>
          </div>
        )}
        {data.expenseAdjustments.length === 0 ? (
          <div style={{ fontSize: '14px', color: '#64748b' }}>Nothing entered by hand.</div>
        ) : (
          <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '8px' }}>
            <table style={{ borderCollapse: 'separate', borderSpacing: 0, width: '100%' }}>
              <thead>
                <tr>
                  <th style={{ ...thStyle, textAlign: 'left' }}>Month</th>
                  <th style={{ ...thStyle, textAlign: 'left' }}>Account</th>
                  <th style={{ ...thStyle, textAlign: 'left' }}>Category</th>
                  <th style={thStyle}>Amount</th>
                  <th style={{ ...thStyle, textAlign: 'left' }}>Description</th>
                  {canEdit && <th style={thStyle} />}
                </tr>
              </thead>
              <tbody>
                {data.expenseAdjustments.map((adj) => {
                  const def = EXPENSE_ADJUSTMENT_CATEGORIES[adj.category];
                  return (
                    <tr key={adj.id}>
                      <td style={{ ...tdStyle, textAlign: 'left' }}>{formatMonthLabel(adj.month)}</td>
                      <td style={{ ...tdStyle, textAlign: 'left' }}>{accountLabel(adj.bankAccountId)}</td>
                      <td style={{ ...tdStyle, textAlign: 'left' }}>{def?.label || adj.category}</td>
                      <td style={tdStyle}>{money(def && def.sign < 0 ? -adj.amount : adj.amount)}</td>
                      <td style={{ ...tdStyle, textAlign: 'left', whiteSpace: 'normal' }}>{adj.description || '—'}</td>
                      {canEdit && (
                        <td style={tdStyle}>
                          <button
                            style={{ ...buttonStyle('secondary', !!busy), padding: '2px 8px' }}
                            disabled={!!busy}
                            onClick={() =>
                              run('delete-expense-adjustment', {
                                action: 'delete-revenue-adjustment',
                                engagementId: engagement.id,
                                adjustmentId: adj.id,
                              })
                            }
                          >
                            Remove
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div style={cardStyle}>
        <div style={sectionHeading}>Expense Reconciliation by Fiscal Year</div>
        <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '8px', marginTop: '10px' }}>
          <table style={{ borderCollapse: 'separate', borderSpacing: 0, width: '100%' }}>
            <thead>
              <tr>
                <th style={{ ...thStyle, ...stickyCol(260), background: '#f8fafc' }} />
                {[...recon.periods, recon.total].map((p) => (
                  <th key={p.key} style={thStyle}>
                    {p.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  <td
                    style={{
                      ...tdStyle,
                      ...stickyCol(260),
                      fontWeight: row.emphasis ? 700 : 600,
                      borderTop: row.topBorder && row.key !== 'openingCash' ? '2px solid #e2e8f0' : undefined,
                    }}
                  >
                    {row.label}
                  </td>
                  {[...recon.periods, recon.total].map((p) => (
                    <td
                      key={p.key}
                      style={{
                        ...tdStyle,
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
                <td style={{ ...tdStyle, ...stickyCol(260), fontWeight: 600 }}>Variance</td>
                {[...recon.periods, recon.total].map((p) => (
                  <td key={p.key} style={tdStyle}>
                    {formatPercent(p.variancePct)}
                  </td>
                ))}
              </tr>
              <tr>
                <td style={{ ...tdStyle, ...stickyCol(260), fontWeight: 600 }}>Status</td>
                {[...recon.periods, recon.total].map((p) => (
                  <td key={p.key} style={tdStyle}>
                    <RevenueStatusBadge status={p.status} />
                    {p.missingDeposits > 0 && (
                      <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>{p.missingDeposits} statement(s) missing</div>
                    )}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
        <div style={{ fontSize: '14px', color: '#475569', marginTop: '8px', lineHeight: 1.5 }}>
          A fiscal year reconciles when the difference is within {recon.tolerancePct}% of reported costs. A larger difference
          needs a written explanation before the cash proof can be locked. A negative difference means the books show less cost
          than the bank payments support.
        </div>

        {notePeriods.length > 0 && (
          <div style={{ display: 'grid', gap: '10px', marginTop: '12px' }}>
            {notePeriods.map((p) => {
              const draft = noteDrafts[p.key] ?? p.note ?? '';
              return (
                <div key={p.key} style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px 12px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '14px', fontWeight: 600, color: '#1e293b' }}>
                    {p.label} <RevenueStatusBadge status={p.status} />
                    <span style={{ fontWeight: 400, color: '#64748b' }}>
                      {p.difference === null
                        ? 'Reported costs, payables, or opening cash are missing from the books.'
                        : `Difference ${money(p.difference)} (${formatPercent(p.variancePct)})`}
                    </span>
                  </div>
                  <textarea
                    value={draft}
                    disabled={!canEdit}
                    rows={2}
                    placeholder="Explain the difference (for example: costs paid from the owner's personal card, prepaid expenses, accrued payroll)."
                    onChange={(e) => setNoteDrafts({ ...noteDrafts, [p.key]: e.target.value })}
                    style={{ ...inputStyle, marginTop: '6px', resize: 'vertical' }}
                  />
                  {canEdit && draft !== (p.note ?? '') && (
                    <button
                      style={{ ...buttonStyle('primary', !!busy), marginTop: '6px' }}
                      disabled={!!busy}
                      onClick={async () => {
                        const ok = await run('expense-period-note', {
                          action: 'set-expense-period-note',
                          engagementId: engagement.id,
                          periodKey: p.key,
                          note: draft,
                        });
                        if (ok) {
                          setNoteDrafts((current) => {
                            const next = { ...current };
                            delete next[p.key];
                            return next;
                          });
                        }
                      }}
                    >
                      {busy === 'expense-period-note' ? 'Saving…' : 'Save Explanation'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
