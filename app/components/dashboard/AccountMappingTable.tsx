'use client';

import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { getTargetFieldOptions } from '@/lib/constants/sector-target-fields';

interface AccountMapping {
  accountName: string;
  accountCode?: string;
  accountId?: string;
  accountClassification?: string;
  targetField: string;
  confidence?: string;
  lobAllocations?: { [lobName: string]: number };
  allocationMethod?: string;
  sourceStatus?: 'mapped' | 'new' | 'changed' | 'inactive';
}

interface LOBData {
  name: string;
  headcountPercentage: number;
  customPercentage?: number;
}

interface AccountMappingTableProps {
  mappings: AccountMapping[];
  linesOfBusiness: LOBData[];
  userDefinedAllocations?: { lobName: string; percentage: number }[];
  industrySectorCategory?: string | null;
  showOnlyActionable?: boolean;
  includeSectorStatementLines?: boolean;
  onMappingChange: (index: number, updates: Partial<AccountMapping>) => void;
}

export default function AccountMappingTable({
  mappings,
  linesOfBusiness,
  userDefinedAllocations = [],
  industrySectorCategory,
  showOnlyActionable = false,
  includeSectorStatementLines = false,
  onMappingChange
}: AccountMappingTableProps) {
  const canonicalizeTargetField = (value?: string): string => {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const normalized = raw.toLowerCase();
    const compact = normalized.replace(/[^a-z0-9]+/g, '');
    const canonicalAliases: Record<string, string> = {
      nonopertingincome: 'nonOperatingIncome',
      nonoperatingincome: 'nonOperatingIncome',
      nonopertingexpense: 'nonOperatingExpense',
      nonoperatingexpense: 'nonOperatingExpense',
      trainingcert: 'trainingCert',
      trainingcertification: 'trainingCert',
      educationalexpense: 'trainingCert',
      educationexpense: 'trainingCert',
      otherexpense: 'otherExpense',
      otherexpenses: 'otherExpense',
      officesupplies: 'otherExpense',
      bankscharges: 'otherExpense',
      bankcharges: 'otherExpense',
      miscellaneous: 'otherExpense',
      miscellaneousexpense: 'otherExpense',
      interestexpense: 'interestExpense',
    };
    if (canonicalAliases[compact]) return canonicalAliases[compact];
    if (normalized === 'ignored' || normalized === 'ignore' || normalized === 'do not process') return 'ignored';
    return raw;
  };

  const nonOperatingDefaults = [
    { value: 'nonOperatingIncome', label: 'Non-Operating Income' },
    { value: 'nonOperatingExpense', label: 'Non-Operating Expense' },
  ];
  const ignoredOption = { value: 'ignored', label: 'Ignore / Do Not Process' };
  const isExcludedTargetField = (value?: string): boolean => {
    const normalized = canonicalizeTargetField(value).toLowerCase();
    const compact = normalized.replace(/[^a-z0-9]+/g, '');
    return !compact || compact === 'unmapped' || compact === 'ignored';
  };

  const [collapsedSections, setCollapsedSections] = useState<{[key: string]: boolean}>({
    revenue: false,
    cogs: false,
    expense: false,
    nonOperating: false,
    asset: false,
    liability: false,
    equity: false,
    other: false
  });

  const [openTargetFieldDropdown, setOpenTargetFieldDropdown] = useState<number | null>(null);
  const [isClient, setIsClient] = useState(false);

  // Set isClient to true on mount to avoid SSR issues with createPortal
  React.useEffect(() => {
    setIsClient(true);
  }, []);

  const normalizeClassification = (
    value?: string,
    accountName?: string,
    targetField?: string,
    accountCodeRaw?: string
  ): 'revenue' | 'cogs' | 'expense' | 'nonOperating' | 'asset' | 'liability' | 'equity' | 'other' => {
    const stripManualPrefix = (input?: string): string => {
      const raw = String(input || '').trim();
      if (!raw) return '';
      return raw.toLowerCase().startsWith('manual:') ? raw.slice('manual:'.length).trim() : raw;
    };
    const hasManualPrefix = String(value || '').trim().toLowerCase().startsWith('manual:');
    const normalized = stripManualPrefix(value).trim().toLowerCase();
    const compact = normalized.replace(/[\s_-]+/g, '');
    if (hasManualPrefix) {
      if (normalized.includes('non-operating') || normalized.includes('non operating') || compact.includes('nonoperating')) {
        return 'nonOperating';
      }
      if (normalized === 'revenue' || normalized === 'income' || normalized.includes('revenue') || normalized.includes('income')) {
        return 'revenue';
      }
      if (
        normalized === 'cost of goods sold' ||
        compact === 'costofgoodssold' ||
        normalized === 'cogs' ||
        normalized.includes('cost of goods sold') ||
        normalized.includes('cogs')
      ) {
        return 'cogs';
      }
      if (normalized === 'expense' || normalized.includes('expense')) return 'expense';
      if (normalized === 'asset' || normalized.includes('asset')) return 'asset';
      if (normalized === 'liability' || normalized.includes('liabil')) return 'liability';
      if (normalized === 'equity' || normalized.includes('equity')) return 'equity';
      return 'other';
    }

    // When the accounting source provides a recognized account type, it is
    // authoritative. Account-number ranges are only a fallback for sources
    // that omit a usable type. For example, Essi Acoustical's 5700 Taxes is
    // typed Expense by its source system and must not be moved to COGS merely
    // because its account number falls in the 5000 range.
    if (normalized === 'r' || normalized === 'revenue' || normalized === 'income' || normalized === 'other income') {
      return 'revenue';
    }
    if (
      normalized === 'c' ||
      normalized === 'cogs' ||
      normalized === 'cost of goods sold' ||
      normalized === 'cost of sales'
    ) {
      return 'cogs';
    }
    if (normalized === 'e' || normalized === 'expense' || normalized === 'expenses' || normalized === 'other expense') {
      return 'expense';
    }
    if (
      normalized === 'a' ||
      normalized === 'asset' ||
      normalized === 'assets' ||
      normalized === 'bank' ||
      normalized === 'accounts receivable' ||
      normalized === 'accountsreceivable' ||
      normalized === 'other current asset' ||
      normalized === 'othercurrentasset' ||
      normalized === 'fixed asset' ||
      normalized === 'fixedasset' ||
      normalized === 'other asset' ||
      normalized === 'otherasset'
    ) {
      return 'asset';
    }
    if (
      normalized === 'l' ||
      normalized === 'liability' ||
      normalized === 'liabilities' ||
      normalized === 'accounts payable' ||
      normalized === 'accountspayable' ||
      normalized === 'credit card' ||
      normalized === 'creditcard' ||
      normalized === 'other current liability' ||
      normalized === 'othercurrentliability' ||
      normalized === 'long term liability' ||
      normalized === 'longtermliability'
    ) {
      return 'liability';
    }
    if (
      normalized === 'q' ||
      normalized === 'equity' ||
      normalized === 'retained earnings' ||
      normalized === 'retainedearnings' ||
      normalized === 'opening balance equity' ||
      normalized === 'openingbalanceequity'
    ) {
      return 'equity';
    }
    const accountCodeSource = `${String(accountCodeRaw || '').trim()} ${String(accountName || '').trim()}`;
    const accountCodeMatch = accountCodeSource.match(/(\d{4,})/);
    const accountCode = accountCodeMatch ? Number(accountCodeMatch[1]) : NaN;
    const codeCandidates = Number.isFinite(accountCode) ? [accountCode] : [];
    const isLikelyCogsCode = codeCandidates.some((n) => (n >= 5000 && n < 6000) || (n >= 50000 && n < 60000));
    const isLikelyEquityCode = codeCandidates.some((n) => (n >= 3000 && n < 4000) || (n >= 30000 && n < 40000));
    const normalizedTarget = (targetField || '').trim().toLowerCase();
    const compactTarget = normalizedTarget.replace(/[\s_-]+/g, '');
    if (normalizedTarget && normalizedTarget !== 'unmapped' && normalizedTarget !== 'ignored') {
      if (compactTarget === 'nonoperatingincome' || compactTarget === 'nonoperatingexpense') return 'nonOperating';
      if (compactTarget === 'revenue' || compactTarget === 'otherrevenue' || normalizedTarget.startsWith('rev_')) return 'revenue';
      if (
        compactTarget === 'cogstotal' ||
        compactTarget === 'costofgoodssold' ||
        normalizedTarget.startsWith('cogs_') ||
        compactTarget.startsWith('cogs')
      ) return 'cogs';
      if (compactTarget === 'subcontractors' && isLikelyCogsCode) return 'cogs';
      if (
        [
          'payroll',
          'ownerbasepay',
          'ownersretirement',
          'benefits',
          'insurance',
          'professionalfees',
          'subcontractors',
          'rent',
          'taxlicense',
          'stateincometaxes',
          'federalincometaxes',
          'phonecomm',
          'infrastructure',
          'autotravel',
          'salesexpense',
          'marketing',
          'trainingcert',
          'mealsentertainment',
          'interestexpense',
          'depreciationamortization',
          'otherexpense',
          'expense',
          'operatingexpensetotal',
        ].includes(compactTarget)
        || normalizedTarget.startsWith('opex_')
      ) return 'expense';
      if (
        [
          'cash',
          'escrowaccounts',
          'ar',
          'retainagereceivables',
          'contractassets',
          'inventory',
          'otherca',
          'tca',
          'fixedassets',
          'constructionequipment',
          'officeequipment',
          'shopequipment',
          'investments',
          'rightofuseleases',
          'otherassets',
          'totalassets',
        ].includes(compactTarget)
      ) return 'asset';
      if (['ap', 'loc', 'contractliabilities', 'othercl', 'tcl', 'ltd', 'totalliab'].includes(compactTarget)) return 'liability';
      if (
        [
          'ownerscapital',
          'ownersdraw',
          'commonstock',
          'preferredstock',
          'retainedearnings',
          'additionalpaidincapital',
          'treasurystock',
          'totalequity',
          'totallande',
        ].includes(compactTarget)
      ) return 'equity';
    }

    const normalizedAccountName = (accountName || '').trim().toLowerCase();
    const compactAccountName = normalizedAccountName.replace(/[\s_-]+/g, '');
    // Balance-sheet classifications are authoritative source metadata. Do not
    // let a number embedded in an account name (for example, "x5290") or a
    // 9xxxx account code override a liability, asset, or equity classification
    // selected in Account Review.
    if (
      normalized === 'bank' ||
      normalized === 'accountsreceivable' ||
      normalized === 'accounts receivable' ||
      normalized === 'othercurrentasset' ||
      normalized === 'other current asset' ||
      normalized === 'fixedasset' ||
      normalized === 'fixed asset' ||
      normalized === 'otherasset' ||
      normalized === 'other asset' ||
      compact === 'bank' ||
      compact === 'accountsreceivable' ||
      compact === 'othercurrentasset' ||
      compact === 'fixedasset' ||
      compact === 'otherasset' ||
      normalized.includes('asset')
    ) {
      return 'asset';
    }
    if (
      normalized === 'accountspayable' ||
      normalized === 'accounts payable' ||
      normalized === 'creditcard' ||
      normalized === 'credit card' ||
      normalized === 'othercurrentliability' ||
      normalized === 'other current liability' ||
      normalized === 'longtermliability' ||
      normalized === 'long term liability' ||
      compact === 'accountspayable' ||
      compact === 'creditcard' ||
      compact === 'othercurrentliability' ||
      compact === 'longtermliability' ||
      normalized.includes('liabil')
    ) {
      return 'liability';
    }
    if (
      normalized === 'retained earnings' ||
      normalized === 'retainedearnings' ||
      normalized === 'opening balance equity' ||
      normalized === 'openingbalanceequity' ||
      normalized === "owner's capital" ||
      normalized === 'owners capital' ||
      normalized === 'ownerscapital' ||
      normalized === "owner's draw" ||
      normalized === 'owners draw' ||
      normalized === 'ownersdraw' ||
      normalized === 'net assets' ||
      normalized === 'netassets' ||
      compact.includes('retainedearnings') ||
      compact.includes('openingbalanceequity') ||
      compact.includes('ownerscapital') ||
      compact.includes('ownersdraw') ||
      compact.includes('netassets') ||
      normalized.includes('equity')
    ) {
      return 'equity';
    }
    if (normalized.includes('non-operating') || normalized.includes('non operating') || compact.includes('nonoperating')) {
      return 'nonOperating';
    }
    const isLineOfCreditAccount =
      normalizedAccountName.includes('line of credit') ||
      normalizedAccountName.includes('credit line') ||
      normalizedAccountName.includes('revolver') ||
      compactAccountName.includes('lineofcredit') ||
      compactAccountName.includes('creditline');
    if (isLineOfCreditAccount) return 'liability';
    // Support compact accounting-system codes used by some connectors.
    if (normalized === 'r') return 'revenue';
    if (normalized === 'e') return 'expense';
    if (normalized === 'a') return 'asset';
    if (normalized === 'l') return 'liability';
    if (normalized === 'q') return 'equity';
    if (normalized === 'c') return 'cogs';
    const isLikelyNonOperatingCode = codeCandidates.some((n) => (n >= 9000 && n < 10000) || (n >= 90000 && n < 100000));
    if (isLikelyEquityCode) return 'equity';
    const isLikelyCogsLabel =
      normalizedAccountName.includes('cost of sales') ||
      normalizedAccountName.includes('cost of goods sold') ||
      normalizedAccountName.includes('cost of goods') ||
      normalizedAccountName.includes('cogs') ||
      normalizedAccountName.includes('direct cost') ||
      normalizedAccountName.includes('costs of sales') ||
      compactAccountName.includes('costofsales') ||
      compactAccountName.includes('costofgoodssold') ||
      compactAccountName.includes('costofgoods') ||
      compactAccountName.includes('directcost');
    if (isLikelyCogsCode || isLikelyCogsLabel) return 'cogs';
    const isNonOperatingLabel =
      normalized.includes('non-operating') ||
      normalized.includes('non operating') ||
      normalized.includes('other income') ||
      compact.includes('nonoperating') ||
      compact.includes('otherincome') ||
      normalizedAccountName.includes('non-operating') ||
      normalizedAccountName.includes('non operating') ||
      normalizedAccountName.includes('other income') ||
      compactAccountName.includes('nonoperating') ||
      compactAccountName.includes('otherincome');
    if (isLikelyNonOperatingCode || isNonOperatingLabel) return 'nonOperating';
    if (!normalized) return 'other';
    if (normalized === 'revenue' || normalized === 'income' || normalized.includes('revenue') || normalized.includes('income')) {
      return 'revenue';
    }
    if (
      normalized === 'cost of goods sold' ||
      normalized === 'costofgoodssold' ||
      normalized === 'cogs' ||
      normalized.includes('cost of goods sold') ||
      normalized.includes('cogs')
    ) {
      return 'cogs';
    }
    if (
      normalized === 'bank' ||
      normalized === 'accountsreceivable' ||
      normalized === 'accounts receivable' ||
      normalized === 'othercurrentasset' ||
      normalized === 'other current asset' ||
      normalized === 'fixedasset' ||
      normalized === 'fixed asset' ||
      normalized === 'otherasset' ||
      normalized === 'other asset' ||
      compact === 'bank' ||
      compact === 'accountsreceivable' ||
      compact === 'othercurrentasset' ||
      compact === 'fixedasset' ||
      compact === 'otherasset'
    ) {
      return 'asset';
    }
    if (
      normalized === 'accountspayable' ||
      normalized === 'accounts payable' ||
      normalized === 'creditcard' ||
      normalized === 'credit card' ||
      normalized === 'othercurrentliability' ||
      normalized === 'other current liability' ||
      normalized === 'longtermliability' ||
      normalized === 'long term liability' ||
      compact === 'accountspayable' ||
      compact === 'creditcard' ||
      compact === 'othercurrentliability' ||
      compact === 'longtermliability'
    ) {
      return 'liability';
    }
    // Handle common accounting-system equity labels that do not explicitly include "equity".
    if (
      normalized === 'retained earnings' ||
      normalized === 'retainedearnings' ||
      normalized === 'opening balance equity' ||
      normalized === 'openingbalanceequity' ||
      normalized === "owner's capital" ||
      normalized === 'owners capital' ||
      normalized === 'ownerscapital' ||
      normalized === "owner's draw" ||
      normalized === 'owners draw' ||
      normalized === 'ownersdraw' ||
      normalized === 'net assets' ||
      normalized === 'netassets' ||
      compact.includes('retainedearnings') ||
      compact.includes('openingbalanceequity') ||
      compact.includes('ownerscapital') ||
      compact.includes('ownersdraw') ||
      compact.includes('netassets')
    ) {
      return 'equity';
    }
    if (normalized === 'expense' || normalized.includes('expense')) return 'expense';
    if (normalized === 'asset' || normalized.includes('asset')) return 'asset';
    if (normalized === 'liability' || normalized.includes('liabil')) return 'liability';
    if (normalized === 'equity' || normalized.includes('equity')) return 'equity';
    return 'other';
  };

  const isActionable = (mapping: AccountMapping): boolean => {
    if (!showOnlyActionable) return true;
    if (canonicalizeTargetField(mapping.targetField) === 'ignored') return false;
    const needsMapping = isExcludedTargetField(mapping.targetField) && canonicalizeTargetField(mapping.targetField) !== 'ignored';
    return needsMapping || mapping.sourceStatus === 'new' || mapping.sourceStatus === 'changed';
  };

  const getGroupingClassification = (mapping: AccountMapping) => {
    const canonicalTarget = canonicalizeTargetField(mapping.targetField);
    const manualClassification = String(mapping.accountClassification || '')
      .trim()
      .toLowerCase()
      .startsWith('manual:')
      ? normalizeClassification(
          mapping.accountClassification,
          mapping.accountName,
          undefined,
          String(mapping.accountCode || mapping.accountId || ''),
        )
      : 'other';
    if (manualClassification !== 'other') return manualClassification;

    if (!isExcludedTargetField(canonicalTarget)) {
      return normalizeClassification(
        undefined,
        mapping.accountName,
        canonicalTarget,
        String(mapping.accountCode || mapping.accountId || ''),
      );
    }

    // When there is no usable Account Review target, fall back to source
    // account metadata so unmapped/new rows still land in a sensible section.
    return normalizeClassification(
      mapping.accountClassification,
      mapping.accountName,
      undefined,
      String(mapping.accountCode || mapping.accountId || ''),
    );
  };

  const getAccountIdentity = (mapping: AccountMapping): string => {
    const rawMapping = mapping as any;
    const accountId = String(mapping.accountId || rawMapping.accountId || '').trim();
    if (accountId) return accountId;
    const extractNumericCode = (...values: unknown[]): string => {
      for (const value of values) {
        const raw = String(value || '').trim();
        if (!raw) continue;
        const directMatch = raw.match(/\b(\d{4,})\b/);
        if (directMatch?.[1]) return directMatch[1];
        const digitsOnly = raw.replace(/\D/g, '');
        if (digitsOnly.length >= 4) return digitsOnly;
      }
      return '';
    };
    return extractNumericCode(
      mapping.accountCode,
      mapping.accountName,
      rawMapping.accountCode,
      rawMapping.accountName,
      rawMapping.acctId,
    );
  };

  const sortMappingsByAccountIdentity = (rows: AccountMapping[]): AccountMapping[] =>
    [...rows].sort((a, b) => {
      const aId = getAccountIdentity(a);
      const bId = getAccountIdentity(b);
      const aNum = Number(aId);
      const bNum = Number(bId);
      const aHasNum = Number.isFinite(aNum) && aId.length > 0;
      const bHasNum = Number.isFinite(bNum) && bId.length > 0;
      if (aHasNum && bHasNum && aNum !== bNum) return aNum - bNum;
      if (aHasNum !== bHasNum) return aHasNum ? -1 : 1;
      const idCompare = aId.localeCompare(bId, undefined, { numeric: true, sensitivity: 'base' });
      if (idCompare !== 0) return idCompare;
      return String(a.accountName || '').localeCompare(String(b.accountName || ''), undefined, { sensitivity: 'base' });
    });

  // Group mappings by normalized classification
  const groupedMappings = {
    revenue: sortMappingsByAccountIdentity(mappings.filter(m => getGroupingClassification(m) === 'revenue' && isActionable(m))),
    cogs: sortMappingsByAccountIdentity(mappings.filter(m => getGroupingClassification(m) === 'cogs' && isActionable(m))),
    expense: sortMappingsByAccountIdentity(mappings.filter(m => getGroupingClassification(m) === 'expense' && isActionable(m))),
    nonOperating: sortMappingsByAccountIdentity(mappings.filter(m => getGroupingClassification(m) === 'nonOperating' && isActionable(m))),
    asset: sortMappingsByAccountIdentity(mappings.filter(m => getGroupingClassification(m) === 'asset' && isActionable(m))),
    liability: sortMappingsByAccountIdentity(mappings.filter(m => getGroupingClassification(m) === 'liability' && isActionable(m))),
    equity: sortMappingsByAccountIdentity(mappings.filter(m => getGroupingClassification(m) === 'equity' && isActionable(m))),
    other: sortMappingsByAccountIdentity(mappings.filter(m => getGroupingClassification(m) === 'other' && isActionable(m)))
  };

  const sections = [
    { key: 'revenue', title: 'Revenue', icon: '💰', color: '#10b981', bgColor: '#f0fdf4', statementType: 'income' },
    { key: 'cogs', title: 'Cost of Goods Sold', icon: '📦', color: '#f59e0b', bgColor: '#fffbeb', statementType: 'income' },
    { key: 'expense', title: 'Operating Expenses', icon: '💳', color: '#ef4444', bgColor: '#fef2f2', statementType: 'income' },
    { key: 'nonOperating', title: 'Non-Operating Income & Expense', icon: '🏷️', color: '#7c3aed', bgColor: '#f5f3ff', statementType: 'income' },
    { key: 'asset', title: 'Assets', icon: '🏦', color: '#3b82f6', bgColor: '#eff6ff', statementType: 'balance' },
    { key: 'liability', title: 'Liabilities', icon: '📊', color: '#8b5cf6', bgColor: '#faf5ff', statementType: 'balance' },
    { key: 'equity', title: 'Equity', icon: '💎', color: '#6366f1', bgColor: '#eef2ff', statementType: 'balance' },
    { key: 'other', title: 'Other / Needs Review', icon: '⚠️', color: '#64748b', bgColor: '#f8fafc', statementType: 'balance' }
  ];

  const toggleSection = (key: string) => {
    setCollapsedSections(prev => ({ ...prev, [key]: !prev[key] }));
  };

  const targetFieldOptions = getTargetFieldOptions(industrySectorCategory || undefined, {
    includeExtraOptions: includeSectorStatementLines,
  });
  const labelTargetFieldOptions = getTargetFieldOptions(industrySectorCategory || undefined);

  const getTargetFieldOptionsForSection = (sectionKey: string) => {
    const options = targetFieldOptions[sectionKey as keyof typeof targetFieldOptions] || [];
    if (sectionKey === 'nonOperating') {
      return [...options, ...nonOperatingDefaults, ignoredOption].filter((opt, idx, arr) => arr.findIndex(o => o.value === opt.value) === idx);
    }
    if (sectionKey === 'other') {
      return [ignoredOption];
    }
    return [...options, ignoredOption].filter((opt, idx, arr) => arr.findIndex(o => o.value === opt.value) === idx);
  };

  const getFieldLabel = (value: string): string => {
    const canonicalValue = canonicalizeTargetField(value);
    if (canonicalValue === 'nonOperatingIncome') return 'Non-Operating Income';
    if (canonicalValue === 'nonOperatingExpense') return 'Non-Operating Expense';
    if (canonicalValue === 'ignored') return ignoredOption.label;
    const allOptions = Object.values(labelTargetFieldOptions).flat();
    const option = allOptions.find(opt => opt.value === canonicalValue);
    return option ? option.label : canonicalValue;
  };

  const renderMappingRow = (mapping: AccountMapping, sectionKey: string) => {
    const globalIdx = mappings.indexOf(mapping);
    const lobAllocations = mapping.lobAllocations || {};
    const total = Math.round(Object.values(lobAllocations).reduce((sum: number, val: any) => sum + (val || 0), 0));
    const isOverAllocated = total > 100;
    const isUnderAllocated = total < 100 && total > 0;
    const activeLOBs = linesOfBusiness.filter(lob => lob && lob.name && lob.name.trim() !== '');
    const sectionTargetOptions = getTargetFieldOptionsForSection(sectionKey);
    const canonicalTarget = canonicalizeTargetField(mapping.targetField);
    const hasSavedTarget = !!canonicalTarget && !isExcludedTargetField(canonicalTarget);
    const targetBelongsToSection =
      canonicalTarget === 'ignored' ||
      sectionTargetOptions.some((option) => option.value === canonicalTarget);
    const displayTargetField = targetBelongsToSection || hasSavedTarget ? canonicalTarget : '';
    const targetOutsideSection = hasSavedTarget && !targetBelongsToSection;

    return (
      <tr key={globalIdx} style={{ borderBottom: '1px solid #f1f5f9' }}>
        <td style={{ padding: '8px 10px', color: '#1e293b', fontWeight: '500', fontSize: '13px' }}>
          {mapping.accountName}
          {mapping.sourceStatus && mapping.sourceStatus !== 'mapped' && (
            <span
              style={{
                marginLeft: '8px',
                padding: '2px 6px',
                borderRadius: '999px',
                fontSize: '10px',
                fontWeight: '700',
                textTransform: 'uppercase',
                letterSpacing: '0.3px',
                background:
                  mapping.sourceStatus === 'new'
                    ? '#dcfce7'
                    : mapping.sourceStatus === 'changed'
                      ? '#fef3c7'
                      : '#fee2e2',
                color:
                  mapping.sourceStatus === 'new'
                    ? '#166534'
                    : mapping.sourceStatus === 'changed'
                      ? '#92400e'
                      : '#991b1b',
              }}
            >
              {mapping.sourceStatus}
            </span>
          )}
        </td>
        <td style={{ padding: '8px 10px', color: '#64748b', fontSize: '12px', fontFamily: 'monospace' }}>
          {getAccountIdentity(mapping) || 'N/A'}
        </td>
        <td style={{ padding: '8px 10px', position: 'relative' }}>
          {/* Target Field Dropdown */}
          <div style={{ position: 'relative' }}>
            <button
              onClick={() => setOpenTargetFieldDropdown(openTargetFieldDropdown === globalIdx ? null : globalIdx)}
              style={{
                width: '100%',
                padding: '6px 10px',
                border: '1px solid #cbd5e1',
                borderRadius: '4px',
                fontSize: '13px',
                background: targetOutsideSection
                  ? '#fff7ed'
                  : displayTargetField === 'ignored'
                  ? '#f8fafc'
                  : displayTargetField ? '#f0fdf4' : '#fef2f2',
                cursor: 'pointer',
                textAlign: 'left',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center'
              }}
            >
              <span style={{ color: displayTargetField ? '#1e293b' : '#94a3b8' }}>
                {displayTargetField ? getFieldLabel(displayTargetField) : '-- Select Field --'}
              </span>
              <span style={{ fontSize: '10px', color: '#64748b' }}>{openTargetFieldDropdown === globalIdx ? '▲' : '▼'}</span>
            </button>
            
            {openTargetFieldDropdown === globalIdx && isClient && createPortal(
              <>
                {/* Backdrop */}
                <div
                  onClick={() => setOpenTargetFieldDropdown(null)}
                  style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 9998 }}
                />
                {/* Dropdown */}
                <div style={{
                  position: 'fixed',
                  top: '50%',
                  left: '50%',
                  transform: 'translate(-50%, -50%)',
                  zIndex: 9999,
                  background: 'white',
                  border: '1px solid #e2e8f0',
                  borderRadius: '6px',
                  boxShadow: '0 20px 40px rgba(0,0,0,0.2)',
                  minWidth: '250px',
                  maxHeight: '400px',
                  overflowY: 'auto'
                }}>
                  <div style={{ padding: '12px 16px', borderBottom: '1px solid #e2e8f0', fontWeight: '600', color: '#374151' }}>
                    Select Target Field
                  </div>
                  {sectionTargetOptions.length === 0 ? (
                    <div style={{ padding: '10px 16px', fontSize: '13px', color: '#64748b' }}>
                      No target fields for this category.
                    </div>
                  ) : sectionTargetOptions.map(opt => (
                    <div
                      key={opt.value}
                      onClick={() => {
                        onMappingChange(globalIdx, { targetField: opt.value });
                        setOpenTargetFieldDropdown(null);
                      }}
                      style={{
                        padding: '10px 16px',
                        cursor: 'pointer',
                        fontSize: '14px',
                        color: '#1e293b',
                        background: displayTargetField === opt.value ? '#dbeafe' : 'transparent',
                        borderBottom: '1px solid #f3f4f6'
                      }}
                      onMouseOver={(e) => e.currentTarget.style.background = '#f9fafb'}
                      onMouseOut={(e) => e.currentTarget.style.background = displayTargetField === opt.value ? '#dbeafe' : 'transparent'}
                    >
                      {opt.label}
                    </div>
                  ))}
                </div>
              </>,
              document.body
            )}
          </div>
        </td>

        {/* Allocation Method Dropdown */}
        <td style={{ padding: '8px 10px', textAlign: 'center' }}>
          <select
            value={mapping.allocationMethod || 'manual'}
            onChange={(e) => {
              const newMethod = e.target.value;
              let updates: Partial<AccountMapping> = { allocationMethod: newMethod };

              // Auto-apply allocations based on method
              if (newMethod === 'headcount' && linesOfBusiness.length > 0) {
                // Apply headcount-based allocations
                const headcountAllocations: { [lobName: string]: number } = {};
                linesOfBusiness.forEach((lob) => {
                  if (lob.name && lob.name.trim() !== '') {
                    headcountAllocations[lob.name] = lob.headcountPercentage || 0;
                  }
                });
                updates.lobAllocations = headcountAllocations;
              } else if (newMethod === 'custom' && linesOfBusiness.length > 0) {
                // Apply custom-based allocations
                const customAllocations: { [lobName: string]: number } = {};
                linesOfBusiness.forEach((lob) => {
                  if (lob.name && lob.name.trim() !== '') {
                    customAllocations[lob.name] = lob.customPercentage || 0;
                  }
                });
                updates.lobAllocations = customAllocations;
              } else if (newMethod === 'equal') {
                // Apply equal distribution across all LOBs
                const equalAllocations: { [lobName: string]: number } = {};
                const activeLOBs = linesOfBusiness.filter(lob => lob.name && lob.name.trim() !== '');
                const equalPercent = activeLOBs.length > 0 ? Math.round((100 / activeLOBs.length) * 10) / 10 : 0;
                activeLOBs.forEach((lob) => {
                  equalAllocations[lob.name] = equalPercent;
                });
                updates.lobAllocations = equalAllocations;
              }

              onMappingChange(globalIdx, updates);
            }}
            style={{
              width: '120px',
              padding: '6px 8px',
              border: '1px solid #cbd5e1',
              borderRadius: '4px',
              fontSize: '12px',
              background: 'white'
            }}
          >
            <option value="manual">Manual Entry</option>
            <option value="headcount">Headcount Based</option>
            <option value="custom">Custom %</option>
            <option value="equal">Equal Distribution</option>
          </select>
        </td>

        {/* LOB Allocation Columns */}
        {activeLOBs.length > 0 && (
          <>
            {activeLOBs.map((lob, lobIdx) => {
              const currentPercent = lobAllocations[lob.name] !== undefined ? lobAllocations[lob.name] : 0;
              const isHeadcountBased = mapping.allocationMethod === 'headcount';
              const isCustomBased = mapping.allocationMethod === 'custom';
              const headcountValue = lob.headcountPercentage || 0;
              const customValue = lob.customPercentage || 0;
              const displayValue = isHeadcountBased ? headcountValue : isCustomBased ? customValue : currentPercent;

              return (
                <td key={lobIdx} style={{
                  padding: '6px 4px',
                  borderLeft: lobIdx === 0 ? '2px solid #e2e8f0' : '1px solid #f1f5f9',
                  borderRight: lobIdx === activeLOBs.length - 1 ? '2px solid #e2e8f0' : 'none',
                  background: '#fafafa'
                }}>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={displayValue}
                    disabled={isHeadcountBased || isCustomBased}
                    onChange={(e) => {
                      if (isHeadcountBased || isCustomBased) return; // Don't allow changes when headcount-based or custom-based
                      const newValue = parseInt(e.target.value) || 0;
                      const newAllocations = { ...lobAllocations, [lob.name]: newValue };
                      onMappingChange(globalIdx, { lobAllocations: newAllocations });
                    }}
                    style={{
                      width: '100%',
                      padding: '4px',
                      border: (isHeadcountBased || isCustomBased) ? '1px solid #d1d5db' : '1px solid #cbd5e1',
                      borderRadius: '3px',
                      fontSize: '12px',
                      textAlign: 'center',
                      background: (isHeadcountBased || isCustomBased) ? '#f9fafb' : 'white',
                      color: (isHeadcountBased || isCustomBased) ? '#6b7280' : '#1e293b'
                    }}
                  />
                </td>
              );
            })}
            <td style={{ 
              padding: '6px', 
              textAlign: 'center', 
              fontWeight: '600', 
              fontSize: '12px',
              color: isOverAllocated ? '#dc2626' : isUnderAllocated ? '#f59e0b' : total === 100 ? '#10b981' : '#64748b',
              background: isOverAllocated ? '#fef2f2' : isUnderAllocated ? '#fffbeb' : total === 100 ? '#f0fdf4' : 'transparent'
            }}>
              {total}%
            </td>
          </>
        )}
        
        {/* Confidence */}
        <td style={{ padding: '8px 10px', textAlign: 'center' }}>
          <span style={{
            padding: '4px 8px',
            borderRadius: '4px',
            fontSize: '11px',
            fontWeight: '600',
            background: mapping.confidence === 'high' ? '#dcfce7' : mapping.confidence === 'medium' ? '#fef3c7' : '#fee2e2',
            color: mapping.confidence === 'high' ? '#166534' : mapping.confidence === 'medium' ? '#92400e' : '#991b1b'
          }}>
            {mapping.confidence || 'low'}
          </span>
        </td>
      </tr>
    );
  };

  return (
    <div>
      {/* Income Statement Sections */}
      <div style={{ marginBottom: '12px', padding: '8px', background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)', borderRadius: '8px' }}>
        <h3 style={{ margin: 0, color: 'white', fontSize: '16px', fontWeight: '600', letterSpacing: '0.5px' }}>
          📈 INCOME STATEMENT
        </h3>
      </div>

      {sections.filter(s => s.statementType === 'income').map(section => {
        const sectionMappings = groupedMappings[section.key as keyof typeof groupedMappings];
        if (sectionMappings.length === 0) return null;
        
        const isCollapsed = collapsedSections[section.key];
        const activeLOBs = linesOfBusiness.filter(lob => lob && lob.name && lob.name.trim() !== '');

        return (
          <div key={section.key} style={{ marginBottom: '12px' }}>
            {/* Section Header */}
            <div 
              onClick={() => toggleSection(section.key)}
              style={{ 
                display: 'flex', 
                alignItems: 'center', 
                justifyContent: 'space-between',
                padding: '10px 12px', 
                background: section.bgColor,
                borderLeft: `4px solid ${section.color}`,
                borderRadius: '6px',
                cursor: 'pointer',
                marginBottom: isCollapsed ? '0' : '6px',
                transition: 'all 0.2s'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '20px' }}>{section.icon}</span>
                <span style={{ fontSize: '14px', fontWeight: '600', color: section.color }}>
                  {section.title}
                </span>
                <span style={{ fontSize: '12px', color: '#64748b', background: 'white', padding: '2px 8px', borderRadius: '12px' }}>
                  {sectionMappings.length} {sectionMappings.length === 1 ? 'account' : 'accounts'}
                </span>
              </div>
              <span style={{ fontSize: '12px', color: '#64748b', fontWeight: '600' }}>
                {isCollapsed ? '▼' : '▲'}
              </span>
            </div>

            {/* Section Content */}
            {!isCollapsed && (
              <div style={{ marginLeft: '20px', marginTop: '8px', overflowX: 'auto' }}>
                <table style={{ width: '100%', fontSize: '13px', borderCollapse: 'collapse' }}>
                  <thead style={{ background: '#f8fafc', position: 'sticky', top: 0 }}>
                    <tr style={{ borderBottom: '2px solid #e2e8f0' }}>
                      <th style={{ textAlign: 'left', padding: '8px', fontWeight: '600', color: '#475569' }}>Account Name</th>
                      <th style={{ textAlign: 'left', padding: '8px', fontWeight: '600', color: '#475569' }}>Account ID</th>
                      <th style={{ textAlign: 'left', padding: '8px', fontWeight: '600', color: '#475569' }}>→ Target Field</th>
                      <th style={{ textAlign: 'center', padding: '8px', fontWeight: '600', color: '#475569' }}>Allocation Method</th>
                      {activeLOBs.length > 0 && (
                        <>
                          {activeLOBs.map((lob, idx) => (
                            <th key={idx} style={{ textAlign: 'center', padding: '8px 4px', fontWeight: '600', color: '#7c3aed', fontSize: '11px', background: '#f5f3ff', borderLeft: idx === 0 ? '2px solid #e2e8f0' : '1px solid #f1f5f9', borderRight: idx === activeLOBs.length - 1 ? '2px solid #e2e8f0' : 'none' }}>
                              {lob.name} %
                            </th>
                          ))}
                          <th style={{ textAlign: 'center', padding: '8px', fontWeight: '600', color: '#475569', fontSize: '11px' }}>Total %</th>
                        </>
                      )}
                      <th style={{ textAlign: 'center', padding: '8px', fontWeight: '600', color: '#475569' }}>Confidence</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sectionMappings.map(mapping => renderMappingRow(mapping, section.key))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })}

      {/* Balance Sheet Sections */}
      <div style={{ marginBottom: '12px', marginTop: '16px', padding: '8px', background: 'linear-gradient(135deg, #3b82f6 0%, #1e40af 100%)', borderRadius: '8px' }}>
        <h3 style={{ margin: 0, color: 'white', fontSize: '16px', fontWeight: '600', letterSpacing: '0.5px' }}>
          📊 BALANCE SHEET
        </h3>
      </div>

      {sections.filter(s => s.statementType === 'balance').map(section => {
        const sectionMappings = groupedMappings[section.key as keyof typeof groupedMappings];
        if (sectionMappings.length === 0) return null;
        
        const isCollapsed = collapsedSections[section.key];
        const activeLOBs = linesOfBusiness.filter(lob => lob && lob.name && lob.name.trim() !== '');

        return (
          <div key={section.key} style={{ marginBottom: '12px' }}>
            {/* Section Header */}
            <div 
              onClick={() => toggleSection(section.key)}
              style={{ 
                display: 'flex', 
                alignItems: 'center', 
                justifyContent: 'space-between',
                padding: '10px 12px', 
                background: section.bgColor,
                borderLeft: `4px solid ${section.color}`,
                borderRadius: '6px',
                cursor: 'pointer',
                marginBottom: isCollapsed ? '0' : '6px',
                transition: 'all 0.2s'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '20px' }}>{section.icon}</span>
                <span style={{ fontSize: '14px', fontWeight: '600', color: section.color }}>
                  {section.title}
                </span>
                <span style={{ fontSize: '12px', color: '#64748b', background: 'white', padding: '2px 8px', borderRadius: '12px' }}>
                  {sectionMappings.length} {sectionMappings.length === 1 ? 'account' : 'accounts'}
                </span>
              </div>
              <span style={{ fontSize: '12px', color: '#64748b', fontWeight: '600' }}>
                {isCollapsed ? '▼' : '▲'}
              </span>
            </div>

            {/* Section Content */}
            {!isCollapsed && (
              <div style={{ marginLeft: '20px', marginTop: '8px', overflowX: 'auto' }}>
                <table style={{ width: '100%', fontSize: '13px', borderCollapse: 'collapse' }}>
                  <thead style={{ background: '#f8fafc', position: 'sticky', top: 0 }}>
                    <tr style={{ borderBottom: '2px solid #e2e8f0' }}>
                      <th style={{ textAlign: 'left', padding: '8px', fontWeight: '600', color: '#475569' }}>Account Name</th>
                      <th style={{ textAlign: 'left', padding: '8px', fontWeight: '600', color: '#475569' }}>Account ID</th>
                      <th style={{ textAlign: 'left', padding: '8px', fontWeight: '600', color: '#475569' }}>→ Target Field</th>
                      <th style={{ textAlign: 'center', padding: '8px', fontWeight: '600', color: '#475569' }}>Allocation Method</th>
                      {activeLOBs.length > 0 && (
                        <>
                          {activeLOBs.map((lob, idx) => (
                            <th key={idx} style={{ textAlign: 'center', padding: '8px 4px', fontWeight: '600', color: '#7c3aed', fontSize: '11px', background: '#f5f3ff', borderLeft: idx === 0 ? '2px solid #e2e8f0' : '1px solid #f1f5f9', borderRight: idx === activeLOBs.length - 1 ? '2px solid #e2e8f0' : 'none' }}>
                              {lob.name} %
                            </th>
                          ))}
                          <th style={{ textAlign: 'center', padding: '8px', fontWeight: '600', color: '#475569', fontSize: '11px' }}>Total %</th>
                        </>
                      )}
                      <th style={{ textAlign: 'center', padding: '8px', fontWeight: '600', color: '#475569' }}>Confidence</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sectionMappings.map(mapping => renderMappingRow(mapping, section.key))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

