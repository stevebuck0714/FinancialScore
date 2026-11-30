'use client';

import { useMemo, useState } from 'react';
import type { EntityScope } from './PropertyIncomeStatementTable';
import StatementTrendPopup from './StatementTrendPopup';
import TopScrollContainer from './TopScrollContainer';

type Props = {
  lines: any[];
  scope: EntityScope;
  /** Ordered period columns and the source month (YYYY-MM) whose balances each column shows. */
  columns: string[];
  balanceMonthByColumn: Record<string, string>;
  /** Combined SLN + BGAH book-basis balance lines; when present, Combined shows these instead of adding the two entities. */
  consolidatedLines?: any[] | null;
};

const ASSET_TYPES = ['bank', 'accountsreceivable', 'othercurrentasset', 'fixedasset', 'otherasset'];
const LIABILITY_TYPES = ['accountspayable', 'creditcard', 'othercurrentliability', 'longtermdebt', 'longtermliability'];
const KNOWN_TYPES = new Set([...ASSET_TYPES, ...LIABILITY_TYPES, 'equity']);

/** Presentation order for Current Liabilities (normalized name fragments); unlisted accounts follow by code. */
const CURRENT_LIABILITY_ORDER = [
  'acctpayablesecuritydep',
  'acctpayableoperating',
  'accountpayableother',
  'securitydeposit',
  'accruedpayroll',
  'prepaidrent',
  'escrowedformorgankeller',
  'accruedmortgageinterest',
  'accruedrealestatetax',
  'duetogeneralcontractor',
  'accountspayable',
];

type Bucket =
  | 'cash' | 'escrow' | 'tenantReceivable' | 'otherCurrentAssets' | 'propertyEquipment' | 'depreciation' | 'otherAssets'
  | 'currentLiabilities' | 'longTermDebt' | 'otherLongTermLiabilities' | 'equity';

/** Balance sheet section for an account; `sign` is -1 when a debit-balance account is presented on the asset side. */
const placeAccount = (type: string, name: string): { bucket: Bucket; sign: 1 | -1 } | null => {
  if (type === 'equity') return { bucket: 'equity', sign: 1 };
  if (ASSET_TYPES.includes(type)) {
    if (type === 'fixedasset') return { bucket: /depreciation/i.test(name) ? 'depreciation' : 'propertyEquipment', sign: 1 };
    if (type === 'otherasset') return { bucket: 'otherAssets', sign: 1 };
    if (/escrow|security deposit|prepaid real estate tax|r\/e tax|replacement reserve/i.test(name)) return { bucket: 'escrow', sign: 1 };
    if (type === 'bank') return { bucket: 'cash', sign: 1 };
    if (type === 'accountsreceivable' || /receivable/i.test(name)) return { bucket: 'tenantReceivable', sign: 1 };
    return { bucket: 'otherCurrentAssets', sign: 1 };
  }
  if (LIABILITY_TYPES.includes(type)) {
    if (/prepaid expense/i.test(name)) return { bucket: 'otherCurrentAssets', sign: -1 };
    if (/accrued/i.test(name)) return { bucket: 'currentLiabilities', sign: 1 };
    if (type === 'longtermdebt' || /\bloan\b|mortgage payable|note payable/i.test(name)) return { bucket: 'longTermDebt', sign: 1 };
    if (['accountspayable', 'creditcard', 'othercurrentliability'].includes(type) || /payable|due to/i.test(name)) return { bucket: 'currentLiabilities', sign: 1 };
    return { bucket: 'otherLongTermLiabilities', sign: 1 };
  }
  return null;
};

const normalizeType = (type: unknown) => String(type || '').toLowerCase().replace(/[^a-z]/g, '');
const canonicalBalanceName = (name: unknown) => {
  const value = String(name || '').trim();
  const normalized = value.toLowerCase().replace(/[^a-z0-9]/g, '');
  const aliases: Record<string, string> = {
    projectoperatingacct: 'Operating/Checking Account',
    mmisecuritydeposits: 'Security Deposit Cash',
    securitydepositescrow: 'Security Deposit',
    acctpayableoperating: 'Acct Payable-Operating',
    accountpayableother: 'Account Payable-Other',
    acctpayablesecuritydep: 'Acct Payable-Security Dep',
    accountsreceivablerentprepaidrent: 'Accounts Receivable Rent / (Prepaid Rent)',
    retaxescacctmortgco: 'R/E Tax Esc Acct/Mortg Co',
  };
  return aliases[normalized] || value;
};
const presentationType = (type: unknown, name: unknown) => {
  if (/replacement reserve|operating acct|money market|petty cash/i.test(String(name || ''))) return 'bank';
  return normalizeType(type);
};
const canonicalDisplayCode = (code: unknown, name: unknown) => {
  const existingCode = String(code || '');
  if (!existingCode.startsWith('sln_')) return existingCode;
  const byName: Record<string, string> = {
    'A/R Other': '1390',
    'R/E Tax Esc Acct/Mortg Co': '1110',
    'Insurance Escrow/Mortg Co': '1120',
    'Capital Improvements': '1530',
    'Mortgage Payable': '2501',
  };
  return byName[String(name || '')] || '';
};

const statementNumber = (value: number | null | undefined) => {
  if (value === null || value === undefined) return '';
  const rounded = Math.round(value);
  const text = Math.abs(rounded).toLocaleString('en-US');
  return rounded < 0 ? `(${text})` : text;
};

type Row = {
  kind: 'heading' | 'subheading' | 'group' | 'section' | 'line' | 'total' | 'grand' | 'warning';
  label: string;
  values: Record<string, number>;
  /** Collapsible equity sub-section the row belongs to (or heads, for `section` rows). */
  section?: string;
  /** Left padding override for rows nested inside a group. */
  indent?: number;
};

const EQUITY_SECTIONS = [
  { key: 'contributions', label: 'Contributions', total: 'Total Contributions', pattern: /contribut/i },
  { key: 'distributions', label: 'Distributions', total: 'Total Distributions', pattern: /distribut/i },
];

export default function PropertyBalanceSheetTable({ lines, scope, columns, balanceMonthByColumn, consolidatedLines }: Props) {
  const consolidated = scope === 'COMBINED' && Array.isArray(consolidatedLines);
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(() => new Set(EQUITY_SECTIONS.map((section) => section.key)));
  const toggleSection = (key: string) => setCollapsedSections((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const { rows, unclassified } = useMemo(() => {
    const accounts = new Map<string, { code: string; name: string; type: string; values: Record<string, number> }>();
    (consolidated ? consolidatedLines! : lines).forEach((line) => {
      if (String(line.reportType).toUpperCase() !== 'BALANCE') return;
      if (scope !== 'COMBINED' && line.sourceEntity !== scope) return;
      const month = String(line.periodEnd).slice(0, 7);
      columns.forEach((column) => {
        if (balanceMonthByColumn[column] !== month) return;
        const name = canonicalBalanceName(line.accountName);
        const type = presentationType(line.accountType, line.accountName);
        const key = `${type}|${name}`;
        const sourceCode = line.canonicalAccountCode || line.accountCode;
        const account = accounts.get(key) || { code: canonicalDisplayCode(sourceCode, name), name, type, values: {} };
        if (/^\d/.test(String(sourceCode)) && !/^\d/.test(account.code)) account.code = sourceCode;
        account.values[column] = (account.values[column] || 0) + Number(line.amount || 0);
        accounts.set(key, account);
      });
    });
    const sorted = [...accounts.values()].sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
    type Account = (typeof sorted)[number];
    const sum = (items: Array<{ values: Record<string, number> }>) =>
      Object.fromEntries(columns.map((column) => [column, items.reduce((total, item) => total + (item.values[column] || 0), 0)]));
    const lineLabel = (account: Account) => {
      if (account.code && account.code !== account.name) return `${account.code} · ${account.name}`;
      // QuickBooks accounts without a unique number use their full name ("Parent:13000.02 Name") as the code.
      const leaf = account.name.split(':').pop()!.replace(/^\d+(\.\d+)*\s+/, '').trim();
      return leaf || account.name;
    };

    const buckets = new Map<Bucket, Account[]>();
    sorted.forEach((account) => {
      if (!columns.some((column) => Math.abs(account.values[column] || 0) >= 0.5)) return;
      const placement = placeAccount(account.type, account.name);
      if (!placement) return;
      const values = placement.sign === 1
        ? account.values
        : Object.fromEntries(Object.entries(account.values).map(([column, value]) => [column, -value]));
      buckets.set(placement.bucket, [...(buckets.get(placement.bucket) || []), { ...account, values }]);
    });
    const property = buckets.get('propertyEquipment') || [];
    const landAdjustmentIndex = property.findIndex((account) => /gaap book value adjustment/i.test(account.name));
    if (landAdjustmentIndex >= 0) {
      const landBasis = property.filter((account, index) => index !== landAdjustmentIndex && /land\s+contributions?\b/i.test(account.name));
      const rest = property.filter((account) => !landBasis.includes(account));
      const insertAt = rest.indexOf(property[landAdjustmentIndex]);
      buckets.set('propertyEquipment', [...rest.slice(0, insertAt), ...landBasis, ...rest.slice(insertAt)]);
    }
    // QuickBooks accumulated depreciation and the line removing it cancel; only book depreciation is shown.
    const depreciationRows = buckets.get('depreciation') || [];
    if (depreciationRows.some((account) => /replaced by book depreciation/i.test(account.name))) {
      const quickBooksRows = depreciationRows.filter((account) => /accumulated depreciation/i.test(account.name) && !/\(book\)/i.test(account.name));
      const residual = sum(quickBooksRows);
      const kept = depreciationRows.filter((account) => !quickBooksRows.includes(account));
      const hasResidual = columns.some((column) => Math.abs(residual[column] || 0) >= 0.5);
      buckets.set('depreciation', hasResidual
        ? [...kept, { code: '', name: 'QuickBooks accumulated depreciation not offset by book depreciation', type: 'fixedasset', values: residual }]
        : kept);
    }
    // Loan fees are presented as a reduction of the loan, so their Other Assets rows cancel.
    const otherAssetRows = buckets.get('otherAssets') || [];
    if (otherAssetRows.some((account) => /reclassified as a reduction of the loan/i.test(account.name))) {
      const loanFeeRows = otherAssetRows.filter((account) => /loan\s+fee/i.test(account.name));
      const residual = sum(loanFeeRows);
      const kept = otherAssetRows.filter((account) => !loanFeeRows.includes(account));
      const hasResidual = columns.some((column) => Math.abs(residual[column] || 0) >= 0.5);
      buckets.set('otherAssets', hasResidual
        ? [...kept, { code: '', name: 'Loan fees not offset by the loan reclassification', type: 'otherasset', values: residual }]
        : kept);
    }
    const currentLiabilityRank = (account: Account) => {
      const name = account.name.toLowerCase().replace(/[^a-z0-9]/g, '');
      const index = CURRENT_LIABILITY_ORDER.findIndex((entry) => name.includes(entry));
      return index < 0 ? CURRENT_LIABILITY_ORDER.length : index;
    };
    buckets.set('currentLiabilities', [...(buckets.get('currentLiabilities') || [])].sort((a, b) => currentLiabilityRank(a) - currentLiabilityRank(b)));
    const inBuckets = (...keys: Bucket[]) => keys.flatMap((key) => buckets.get(key) || []);

    const output: Row[] = [];
    const pushLines = (items: Account[], indent?: number) =>
      items.forEach((account) => output.push({ kind: 'line', label: lineLabel(account), values: account.values, indent }));
    /** Lines for one bucket under an optional heading, closed by a total; skipped when the bucket is empty. */
    const pushBlock = (bucket: Bucket, total: string, heading?: string) => {
      const items = inBuckets(bucket);
      if (!items.length) return;
      if (heading) output.push({ kind: 'group', label: heading, values: {} });
      pushLines(items, heading ? 32 : 20);
      output.push({ kind: 'total', label: total, values: sum(items), indent: heading ? 24 : 14 });
    };
    const pushTotal = (label: string, keys: Bucket[]) => {
      const items = inBuckets(...keys);
      if (items.length) output.push({ kind: 'total', label, values: sum(items) });
    };

    output.push({ kind: 'heading', label: 'ASSETS', values: {} });
    if (inBuckets('cash', 'escrow', 'tenantReceivable', 'otherCurrentAssets').length) {
      output.push({ kind: 'subheading', label: 'Current Assets', values: {} });
      pushBlock('cash', 'Total Cash', 'Cash');
      pushBlock('escrow', 'Total Escrow Accounts', 'Escrow Accounts');
      pushTotal('Total cash and cash equivalents', ['cash', 'escrow']);
      pushBlock('tenantReceivable', 'Net Tenant Receivable');
      pushBlock('otherCurrentAssets', 'Total Other Current Assets', 'Other Current Assets');
      pushTotal('Total Current Assets', ['cash', 'escrow', 'tenantReceivable', 'otherCurrentAssets']);
    }
    if (inBuckets('propertyEquipment', 'depreciation').length) {
      if (inBuckets('propertyEquipment').length) {
        output.push({ kind: 'subheading', label: 'Property & Equipment', values: {} });
        pushLines(inBuckets('propertyEquipment'));
        pushTotal('Total Property & Equipment', ['propertyEquipment']);
      }
      if (inBuckets('depreciation').length) {
        output.push({ kind: 'subheading', label: 'Depreciation', values: {} });
        pushLines(inBuckets('depreciation'));
        pushTotal('Total Depreciation', ['depreciation']);
      }
      pushTotal('Total Fixed Assets', ['propertyEquipment', 'depreciation']);
    }
    if (inBuckets('otherAssets').length) {
      output.push({ kind: 'subheading', label: 'Other Assets', values: {} });
      pushLines(inBuckets('otherAssets'));
      pushTotal('Total Other Assets', ['otherAssets']);
    }
    const assetBuckets: Bucket[] = ['cash', 'escrow', 'tenantReceivable', 'otherCurrentAssets', 'propertyEquipment', 'depreciation', 'otherAssets'];
    const totalAssets = sum(inBuckets(...assetBuckets));
    output.push({ kind: 'grand', label: 'TOTAL ASSETS', values: totalAssets });

    output.push({ kind: 'heading', label: 'LIABILITIES', values: {} });
    ([
      ['currentLiabilities', 'Current Liabilities', 'Total Current Liabilities'],
      ['longTermDebt', 'Long Term Debt', 'Total Long Term Debt'],
      ['otherLongTermLiabilities', 'Other Long Term Liabilities', 'Total Other Long Term Liabilities'],
    ] as const).forEach(([bucket, label, total]) => {
      if (!inBuckets(bucket).length) return;
      output.push({ kind: 'subheading', label, values: {} });
      pushLines(inBuckets(bucket));
      pushTotal(total, [bucket]);
    });
    const totalLiabilities = sum(inBuckets('currentLiabilities', 'longTermDebt', 'otherLongTermLiabilities'));
    output.push({ kind: 'grand', label: 'TOTAL LIABILITIES', values: totalLiabilities });

    output.push({ kind: 'heading', label: 'EQUITY', values: {} });
    let ungroupedEquity = inBuckets('equity');
    EQUITY_SECTIONS.forEach((section) => {
      const sectionAccounts = ungroupedEquity.filter((account) => section.pattern.test(account.name));
      if (!sectionAccounts.length) return;
      ungroupedEquity = ungroupedEquity.filter((account) => !sectionAccounts.includes(account));
      output.push({ kind: 'section', label: section.label, values: {}, section: section.key });
      sectionAccounts.forEach((account) => output.push({ kind: 'line', label: lineLabel(account), values: account.values, section: section.key }));
      output.push({ kind: 'total', label: section.total, values: sum(sectionAccounts) });
    });
    pushLines(ungroupedEquity);
    const totalEquity = sum(inBuckets('equity'));
    output.push({ kind: 'grand', label: 'TOTAL EQUITY', values: totalEquity });

    const liabilitiesAndEquity = Object.fromEntries(columns.map((column) => [column, (totalLiabilities[column] || 0) + (totalEquity[column] || 0)]));
    output.push({ kind: 'grand', label: 'TOTAL LIABILITIES & EQUITY', values: liabilitiesAndEquity });
    const difference = Object.fromEntries(columns.map((column) => [column, (totalAssets[column] || 0) - liabilitiesAndEquity[column]]));
    if (columns.some((column) => Math.abs(difference[column]) >= 1)) {
      output.push({ kind: 'warning', label: 'Out of balance (Assets − Liabilities & Equity)', values: difference });
    }
    return { rows: output, unclassified: sorted.filter((account) => !KNOWN_TYPES.has(account.type)) };
  }, [lines, consolidated, consolidatedLines, scope, columns, balanceMonthByColumn]);

  const [selectedRowIndex, setSelectedRowIndex] = useState<number | null>(null);
  const trendColumns = [...columns].sort();
  const indexedRows = rows.map((row, rowIndex) => ({ row, rowIndex }));
  const visibleRows = indexedRows.filter(({ row }) => {
    if (row.kind !== 'line') return true;
    return !(row.section && collapsedSections.has(row.section));
  });
  const selectedRow = selectedRowIndex === null ? null : rows[selectedRowIndex] || null;
  const cell: React.CSSProperties = { padding: '5px 10px', fontSize: 13, textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' };

  return (
    <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'minmax(0, 1fr)' }}>
      {unclassified.length > 0 && (
        <div style={{ padding: '10px 14px', borderRadius: 8, background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', fontSize: 12 }}>
          <strong>{unclassified.length} balance sheet account{unclassified.length === 1 ? '' : 's'} with an unrecognized account type</strong> excluded: {unclassified.map((account) => `${account.code} · ${account.name} (${account.type})`).join('; ')}
        </div>
      )}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, color: '#64748b' }}>
          {consolidated && 'Consolidated as in Financial Reporting: BGAH’s books plus SLN’s property working capital, with the Due to/from SLN balance and SLN’s own equity eliminated. '}
          Click any line to see its trend.
        </span>
      </div>
      <TopScrollContainer style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12 }}>
        <table style={{ width: 'max-content', borderCollapse: 'collapse', minWidth: 220 + columns.length * 84 }}>
          <thead>
            <tr style={{ background: '#f8fafc' }}>
              <th style={{ ...cell, width: 220, minWidth: 220, textAlign: 'left', fontSize: 11, color: '#475569', textTransform: 'uppercase' }}>Line</th>
              {columns.map((column) => <th key={column} style={{ ...cell, width: 84, minWidth: 84, padding: '5px 7px', fontSize: 11, color: '#475569' }}>{column}</th>)}
            </tr>
          </thead>
          <tbody>
            {visibleRows.map(({ row, rowIndex: index }) => {
              if (row.kind === 'section' && row.section) {
                const sectionKey = row.section;
                const collapsed = collapsedSections.has(sectionKey);
                return (
                  <tr key={`${row.label}-${index}`}>
                    <td colSpan={columns.length + 1} style={{ padding: '8px 10px 2px 14px' }}>
                      <button
                        type="button"
                        aria-expanded={!collapsed}
                        onClick={() => toggleSection(sectionKey)}
                        style={{ border: 0, padding: 0, background: 'transparent', font: 'inherit', fontSize: 12, fontWeight: 700, color: '#334155', cursor: 'pointer' }}
                      >
                        <span style={{ display: 'inline-block', width: 12, color: '#64748b' }}>{collapsed ? '▸' : '▾'}</span>
                        {row.label}
                      </button>
                    </td>
                  </tr>
                );
              }
              if (row.kind === 'heading' || row.kind === 'subheading' || row.kind === 'group') {
                const padding = row.kind === 'heading' ? '14px 10px 4px' : row.kind === 'subheading' ? '8px 10px 2px 16px' : '6px 10px 2px 24px';
                return (
                  <tr key={`${row.label}-${index}`}>
                    <td colSpan={columns.length + 1} style={{ padding, fontSize: 12, fontWeight: row.kind === 'heading' ? 800 : row.kind === 'subheading' ? 700 : 600, color: row.kind === 'heading' ? '#1e3a8a' : '#334155' }}>{row.label}</td>
                  </tr>
                );
              }
              const emphasized = row.kind !== 'line';
              const background = row.kind === 'grand' ? '#eff6ff' : row.kind === 'warning' ? '#fffbeb' : undefined;
              const color = row.kind === 'warning' ? '#92400e' : '#0f172a';
              const isSelected = selectedRowIndex === index;
              return (
                <tr key={`${row.label}-${index}`} style={{ background: isSelected ? '#dbeafe' : background }}>
                  <td style={{ width: 220, maxWidth: 220, padding: '4px 8px', paddingLeft: row.indent ?? (row.kind === 'line' ? 20 : row.kind === 'total' ? 14 : 8), fontSize: 13, borderTop: emphasized ? '1px solid #cbd5e1' : undefined }}>
                    <button
                      type="button"
                      title="Show trend"
                      onClick={() => setSelectedRowIndex(isSelected ? null : index)}
                      style={{ border: 0, padding: 0, background: 'transparent', font: 'inherit', fontWeight: emphasized ? 700 : 400, color: isSelected ? '#1e3a8a' : color, cursor: 'pointer', textAlign: 'left' }}
                    >
                      {row.label}
                    </button>
                  </td>
                  {columns.map((column) => (
                    <td key={column} style={{ ...cell, width: 84, minWidth: 84, padding: '4px 7px', color, fontWeight: emphasized ? 700 : 400, borderTop: emphasized ? '1px solid #cbd5e1' : undefined }}>{statementNumber(row.values[column])}</td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </TopScrollContainer>
      {selectedRow && (
        <StatementTrendPopup
          label={selectedRow.label}
          subtitle={`${scope === 'COMBINED' ? (consolidated ? 'Combined BGAH + SLN · Book basis (GAAP)' : 'Combined BGAH + SLN') : scope} · Balance as of period end · ${trendColumns[0]}${trendColumns.length > 1 ? ` – ${trendColumns[trendColumns.length - 1]}` : ''}`}
          columns={trendColumns}
          values={selectedRow.values}
          onClose={() => setSelectedRowIndex(null)}
        />
      )}
    </div>
  );
}
