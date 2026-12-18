// @ts-nocheck
'use client';

import React, { useState, useEffect } from 'react';
import { CheckCircle, AlertTriangle, XCircle, TrendingUp, Settings, Target, Building2 } from 'lucide-react';
import type { MonthlyDataRow, User } from '../../types';
import LoansManagement from './LoansManagement';
import { useCompanyMoneyFormatter } from '@/app/hooks/useCompanyMoneyFormatter';
import { isLocByMappingAndName } from '@/lib/loans/classify-loc';
import { calculateEbitda } from '@/lib/financial/ebitda';
import { cashAndEquivalents } from '@/lib/financial/cash-equivalents';

interface Loan {
  id: string;
  companyId: string;
  loanName: string;
  loanIdNumber?: string;
  lenderName: string;
  loanAmount: number;
  interestRate?: number;
  termMonths?: number;
  startDate: Date | string;
  endDate?: Date | string;
  loanType: string;
  status: string;
  notes?: string;
}

const DEFAULT_COVENANT_THRESHOLDS: Record<string, number> = {
  '1': 4.0, '2': 3.5, '3': 2.0, '4': 3.0, '5': 1.5, '6': 1.5, '7': 1.0, '8': 250000, '9': 2000000,
  '10': 4.0, '11': 1.5, '12': 4000000, '16': 1000000, '24': 3.5, '25': 3.0
};

const DEFAULT_COVENANT_APPLICABILITY: Record<string, boolean> = {
  '1': true, '2': true, '3': true, '4': true, '5': true, '6': true, '7': true, '8': true, '9': true,
  '10': true, '11': true, '12': true, '13': true, '14': true, '15': true, '16': true, '17': true, '18': true,
  '19': true, '20': true, '21': true, '22': true, '23': true, '24': false, '25': false, '26': false
};

const DEFAULT_COVENANT_ALERT_LEVELS: Record<string, 'none' | 'warning' | 'critical'> = {
  '1': 'warning', '2': 'warning', '3': 'warning', '4': 'warning', '5': 'warning', '6': 'warning', '7': 'warning', '8': 'warning', '9': 'warning',
  '10': 'warning', '11': 'warning', '12': 'warning', '13': 'warning', '14': 'warning', '15': 'warning', '16': 'warning', '17': 'warning', '18': 'warning',
  '19': 'warning', '20': 'warning', '21': 'warning', '22': 'warning', '23': 'warning', '24': 'none', '25': 'none', '26': 'none'
};

interface CovenantsTabProps {
  selectedCompanyId: string;
  currentUser: User | null;
  monthly: MonthlyDataRow[];
  companyName: string;
}

type CovenantAlert = {
  id: string;
  title: string;
  description: string;
  severity: 'critical' | 'warning';
  status: 'active' | 'resolved';
  covenantName: string;
  timestamp: string;
};

// Mock data for demonstration - All Comprehensive Covenants
const mockCovenantData = [
  // Financial Covenants - Leverage Based
  {
    id: '1',
    name: 'Total Leverage Ratio',
    category: 'Financial',
    subCategory: 'Leverage-Based',
    currentValue: 3.2,
    threshold: 4.0,
    status: 'compliant',
    description: 'Total Debt ÷ EBITDA',
    covenantType: 'maximum',
    applicable: true
  },
  {
    id: '2',
    name: 'Net Leverage Ratio',
    category: 'Financial',
    subCategory: 'Leverage-Based',
    currentValue: 2.8,
    threshold: 3.5,
    status: 'compliant',
    description: '(Total Debt - Cash) ÷ EBITDA',
    covenantType: 'maximum',
    applicable: true
  },
  {
    id: '3',
    name: 'Debt-to-Equity Ratio',
    category: 'Financial',
    subCategory: 'Leverage-Based',
    currentValue: 1.5,
    threshold: 2.0,
    status: 'compliant',
    description: 'Total Debt ÷ Shareholders Equity',
    covenantType: 'maximum',
    applicable: true
  },

  // Financial Covenants - Coverage Based
  {
    id: '4',
    name: 'Interest Coverage Ratio',
    category: 'Financial',
    subCategory: 'Coverage-Based',
    currentValue: 4.5,
    threshold: 3.0,
    status: 'compliant',
    description: 'EBITDA ÷ Interest Expense',
    covenantType: 'minimum',
    applicable: true
  },
  {
    id: '5',
    name: 'Debt Service Coverage Ratio',
    category: 'Financial',
    subCategory: 'Coverage-Based',
    currentValue: 2.2,
    threshold: 1.5,
    status: 'compliant',
    description: 'Net Operating Income ÷ Debt Service',
    covenantType: 'minimum',
    applicable: true
  },

  // Financial Covenants - Liquidity Based
  {
    id: '6',
    name: 'Current Ratio',
    category: 'Financial',
    subCategory: 'Liquidity-Based',
    currentValue: 1.8,
    threshold: 1.5,
    status: 'compliant',
    description: 'Current Assets ÷ Current Liabilities',
    covenantType: 'minimum',
    applicable: true
  },
  {
    id: '7',
    name: 'Quick Ratio',
    category: 'Financial',
    subCategory: 'Liquidity-Based',
    currentValue: 1.2,
    threshold: 1.0,
    status: 'compliant',
    description: '(Cash + AR + Marketable Securities) ÷ Current Liabilities',
    covenantType: 'minimum',
    applicable: true
  },
  {
    id: '8',
    name: 'Minimum Liquidity',
    category: 'Financial',
    subCategory: 'Liquidity-Based',
    currentValue: 500000,
    threshold: 250000,
    status: 'compliant',
    description: 'Cash + Available Revolver ≥ threshold',
    covenantType: 'minimum',
    applicable: true
  },

  // Financial Covenants - Profitability
  {
    id: '9',
    name: 'Minimum EBITDA',
    category: 'Financial',
    subCategory: 'Profitability',
    currentValue: 2500000,
    threshold: 2000000,
    status: 'compliant',
    description: 'Minimum Operating Performance',
    covenantType: 'minimum',
    applicable: true
  },

  // Maintenance Covenants
  {
    id: '10',
    name: 'Maximum Leverage',
    category: 'Maintenance',
    subCategory: 'Leverage',
    currentValue: 3.2,
    threshold: 4.0,
    status: 'compliant',
    description: 'Ongoing leverage ratio ≤ threshold',
    covenantType: 'maximum',
    applicable: true
  },
  {
    id: '11',
    name: 'Minimum DSCR',
    category: 'Maintenance',
    subCategory: 'Coverage',
    currentValue: 2.2,
    threshold: 1.5,
    status: 'compliant',
    description: 'Ongoing DSCR ≥ threshold',
    covenantType: 'minimum',
    applicable: true
  },
  {
    id: '12',
    name: 'Minimum Net Worth',
    category: 'Maintenance',
    subCategory: 'Capital',
    currentValue: 5000000,
    threshold: 4000000,
    status: 'compliant',
    description: 'Tangible Net Worth ≥ threshold',
    covenantType: 'minimum',
    applicable: true
  },

  // Negative Covenants
  {
    id: '13',
    name: 'Debt Incurrence Covenant',
    category: 'Negative',
    subCategory: 'Debt Restrictions',
    currentValue: null,
    threshold: null,
    status: 'compliant',
    description: 'Limits taking on additional debt - New debt allowed only if leverage ratio ≤ set level',
    covenantType: 'qualitative',
    applicable: true
  },
  {
    id: '14',
    name: 'Lien Covenant',
    category: 'Negative',
    subCategory: 'Security',
    currentValue: null,
    threshold: null,
    status: 'compliant',
    description: 'Limits granting collateral to others - Cannot create liens unless permitted basket',
    covenantType: 'qualitative',
    applicable: true
  },
  {
    id: '15',
    name: 'Dividend/Distribution Covenant',
    category: 'Negative',
    subCategory: 'Distributions',
    currentValue: null,
    threshold: null,
    status: 'compliant',
    description: 'Limits paying dividends - Dividends allowed only if leverage < threshold or fixed dollar basket',
    covenantType: 'qualitative',
    applicable: true
  },
  {
    id: '16',
    name: 'Capital Expenditure Covenant',
    category: 'Negative',
    subCategory: 'Capital Expenditures',
    currentValue: null,
    threshold: 1000000,
    status: 'compliant',
    description: 'Caps capex spending - Annual Capex ≤ budget or limit',
    covenantType: 'maximum',
    applicable: true
  },
  {
    id: '17',
    name: 'Asset Sale Covenant',
    category: 'Negative',
    subCategory: 'Asset Sales',
    currentValue: null,
    threshold: null,
    status: 'compliant',
    description: 'Limits selling assets - Sale proceeds must reduce debt or reinvest',
    covenantType: 'qualitative',
    applicable: true
  },
  {
    id: '18',
    name: 'M&A/Investment Covenant',
    category: 'Negative',
    subCategory: 'Investments',
    currentValue: null,
    threshold: null,
    status: 'compliant',
    description: 'Limits acquisitions, JV, equity investments - Only allowed within dollar baskets or leverage tests',
    covenantType: 'qualitative',
    applicable: true
  },

  // Affirmative Covenants
  {
    id: '19',
    name: 'Financial Reporting Covenant',
    category: 'Affirmative',
    subCategory: 'Reporting',
    currentValue: null,
    threshold: null,
    status: 'compliant',
    description: 'Provide financials regularly - Timely delivery (quarterly/annual reports)',
    covenantType: 'qualitative',
    applicable: true
  },
  {
    id: '20',
    name: 'Insurance Covenant',
    category: 'Affirmative',
    subCategory: 'Insurance',
    currentValue: null,
    threshold: null,
    status: 'compliant',
    description: 'Maintain adequate insurance - Evidence of coverage; limits per policy',
    covenantType: 'qualitative',
    applicable: true
  },
  {
    id: '21',
    name: 'Taxes Covenant',
    category: 'Affirmative',
    subCategory: 'Compliance',
    currentValue: null,
    threshold: null,
    status: 'compliant',
    description: 'Pay taxes on time - Certification / no tax liens',
    covenantType: 'qualitative',
    applicable: true
  },
  {
    id: '22',
    name: 'Compliance Certificate',
    category: 'Affirmative',
    subCategory: 'Reporting',
    currentValue: null,
    threshold: null,
    status: 'compliant',
    description: 'Annual/Q compliance reporting - Signed officer certificate',
    covenantType: 'qualitative',
    applicable: true
  },
  {
    id: '23',
    name: 'Collateral Maintenance',
    category: 'Affirmative',
    subCategory: 'Security',
    currentValue: null,
    threshold: null,
    status: 'compliant',
    description: 'Protect and maintain pledged assets - Inspections; asset condition thresholds',
    covenantType: 'qualitative',
    applicable: true
  },

  // Incurrence Covenants
  {
    id: '24',
    name: 'Incurrence Leverage Test',
    category: 'Incurrence',
    subCategory: 'Leverage',
    currentValue: null,
    threshold: 3.5,
    status: 'compliant',
    description: 'Leverage ratio must be below limit after transaction',
    covenantType: 'maximum',
    applicable: false
  },
  {
    id: '25',
    name: 'Interest Coverage Incurrence Test',
    category: 'Incurrence',
    subCategory: 'Coverage',
    currentValue: null,
    threshold: 3.0,
    status: 'compliant',
    description: 'Coverage must stay above threshold after action',
    covenantType: 'minimum',
    applicable: false
  },
  {
    id: '26',
    name: 'Restricted Payments Builder Basket',
    category: 'Incurrence',
    subCategory: 'Distributions',
    currentValue: null,
    threshold: null,
    status: 'compliant',
    description: 'Dividends allowed only if EBITDA grows and leverage is low',
    covenantType: 'qualitative',
    applicable: false
  }
];

const getStatusColor = (status: string) => {
  switch (status) {
    case 'compliant': return '#10B981';
    case 'warning': return '#F59E0B';
    case 'breached': return '#EF4444';
    default: return '#6B7280';
  }
};

const getStatusIcon = (status: string) => {
  switch (status) {
    case 'compliant': return <CheckCircle size={14} color="#10B981" />;
    case 'warning': return <AlertTriangle size={14} color="#F59E0B" />;
    case 'breached': return <XCircle size={14} color="#EF4444" />;
    default: return <Target size={14} color="#6B7280" />;
  }
};

const normalizeCovenantType = (value?: string | null) => {
  const normalized = String(value || '').toUpperCase();
  if (normalized === 'MINIMUM') return 'minimum';
  if (normalized === 'MAXIMUM') return 'maximum';
  if (normalized === 'RANGE') return 'range';
  if (normalized === 'QUALITATIVE') return 'qualitative';
  if (normalized === 'FINANCIAL') return 'financial';
  if (normalized === 'AFFIRMATIVE') return 'affirmative';
  if (normalized === 'NEGATIVE') return 'negative';
  if (normalized === 'INCURRENCE') return 'incurrence';
  return 'minimum';
};

const normalizeCovenantStatus = (value?: string | null, applicable = true) => {
  if (!applicable) return 'compliant';
  const normalized = String(value || '').toUpperCase();
  if (normalized === 'BREACHED' || normalized === 'BREACH' || normalized === 'CRITICAL') return 'breached';
  if (normalized === 'WARNING') return 'warning';
  return 'compliant';
};

const mapServerCovenant = (covenant: any) => {
  const type = normalizeCovenantType(covenant?.covenantType);
  const applicable = covenant?.isApplicable ?? covenant?.applicable ?? true;
  const status = normalizeCovenantStatus(covenant?.status ?? covenant?.alertLevel, applicable);
  const category =
    type === 'affirmative'
      ? 'Affirmative'
      : type === 'negative'
        ? 'Negative'
        : type === 'incurrence'
          ? 'Incurrence'
          : 'Financial';
  const subCategory =
    type === 'minimum'
      ? 'Minimum'
      : type === 'maximum'
        ? 'Maximum'
        : type === 'range'
          ? 'Range'
          : type === 'financial'
            ? 'Financial'
            : 'Qualitative';

  return {
    id: String(covenant.id),
    name: covenant.covenantName || 'Covenant',
    category,
    subCategory,
    currentValue: covenant.currentValue ?? null,
    threshold: covenant.threshold ?? null,
    status,
    description: covenant.description || covenant.notes || `${covenant.loan?.loanName || 'Loan'}${covenant.loan?.lenderName ? ` • ${covenant.loan?.lenderName}` : ''}`,
    covenantType: type,
    applicable,
  };
};

// Calculate real financial ratios from monthly data
// Generate historical data for a covenant (36 months) - uses real data when available
const generateHistoricalData = (covenant: any, covenantThresholds: Record<string, number>) => {
  const data = [];
  const currentValue = covenant.currentValue;
  const threshold = covenantThresholds[covenant.id] ?? covenant.threshold;

  // If we have real financial data, generate more realistic historical trends
  // Otherwise, use mock data generation
  const hasRealData = currentValue !== null && !isNaN(currentValue);

  for (let i = 35; i >= 0; i--) {
    const date = new Date();
    date.setMonth(date.getMonth() - i);

    let trendValue;

    if (hasRealData) {
      // Generate realistic historical data based on current value
      const baseValue = currentValue;
      const monthsElapsed = 35 - i;
      const trendProgress = monthsElapsed / 35; // 0 to 1

      // Create a gradual trend toward current value with some variation
      const startValue = baseValue * (0.8 + Math.random() * 0.4); // Start 20-60% of current value
      const trendDirection = (baseValue - startValue) / 35;
      const randomVariation = (Math.random() - 0.5) * 0.15; // ±7.5% variation

      trendValue = startValue + (trendDirection * monthsElapsed) + (baseValue * randomVariation);

      // Occasionally create breaches for demonstration
      if (covenant.covenantType === 'minimum' && Math.random() < 0.08) {
        trendValue = threshold * (0.85 + Math.random() * 0.1); // 85-95% of threshold
      } else if (covenant.covenantType === 'maximum' && Math.random() < 0.06) {
        trendValue = threshold * (1.05 + Math.random() * 0.1); // 105-115% of threshold
      }

      // Ensure reasonable bounds
      if (covenant.covenantType === 'minimum' && threshold) {
        trendValue = Math.max(trendValue, threshold * 0.7); // Don't go too low
      } else if (covenant.covenantType === 'maximum' && threshold) {
        trendValue = Math.min(trendValue, threshold * 1.3); // Don't go too high
      }
    } else {
      // Fallback to mock data generation
      trendValue = covenant.currentValue || 1.0;
      const randomVariation = (Math.random() - 0.5) * 0.3;
      trendValue *= (1 + randomVariation);
    }

    data.push({
      month: date.toLocaleDateString('en-US', { month: 'short', year: '2-digit' }),
      value: Number(trendValue.toFixed(1)),
      date: date
    });
  }

  return data;
};

// Calculate average of historical data points
const calculateAverage = (data: any[]) => {
  const sum = data.reduce((acc, point) => acc + point.value, 0);
  return sum / data.length;
};

export default function CovenantsTab({
  selectedCompanyId,
  currentUser,
  monthly,
  companyName
}: CovenantsTabProps) {
  const money = useCompanyMoneyFormatter(selectedCompanyId);
  const formatLoanAmount = (amount: number) => money.fmt(amount, 0);
  const [activeTab, setActiveTab] = useState<'overview' | 'details' | 'alerts' | 'settings' | 'add-loan'>('overview');
  const [selectedLoan, setSelectedLoan] = useState<Loan | null>(null);
  const [loans, setLoans] = useState<Loan[]>([]);
  const [selectedCovenant, setSelectedCovenant] = useState<any>(null);
  const [serverCovenants, setServerCovenants] = useState<any[] | null>(null);
  const [serverCovenantsLoading, setServerCovenantsLoading] = useState(false);
  const [serverCovenantsError, setServerCovenantsError] = useState<string | null>(null);

  const normalizeLoanName = (value: unknown) =>
    String(value || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');

  /** Same label LoansTab renders in the Loan Instruments table. */
  const getInstrumentDisplayName = (instrument: any): string =>
    String(instrument?.terms?.displayName || instrument?.displayName || '').trim();

  /** Same balance check LoansTab uses for the instruments table body. */
  const hasLoanInstrumentBalance = (instrument: any): boolean => {
    const priorMonthBalance = Number(instrument?.priorMonthBalance);
    const derived = Number(instrument?.derivedCurrentBalance);
    const hasPrior = Number.isFinite(priorMonthBalance) && Math.abs(priorMonthBalance) > 0.005;
    const hasCurrent = Number.isFinite(derived) && Math.abs(derived) > 0.005;
    return hasPrior || hasCurrent;
  };

  const isLocInstrument = (instrument: any): boolean => {
    return isLocByMappingAndName({
      targetField: instrument?.targetField,
      accountId: instrument?.accountId,
      displayName: instrument?.terms?.displayName || instrument?.displayName,
      loanType: instrument?.terms?.loanType,
      lender: instrument?.terms?.lender,
    });
  };

  /**
   * Covenants need every live facility, including paid-down LOCs that the
   * Loan Instruments table hides when current balance is $0.
   * User-marked closed facilities are retired and stay out of covenant setup.
   */
  const isClosedInstrument = (instrument: any): boolean => {
    const closed = instrument?.terms?.closed;
    return closed === true || String(closed).toLowerCase() === 'true' || Number(closed) === 1;
  };

  const isCovenantEligibleInstrument = (instrument: any): boolean => {
    if (isClosedInstrument(instrument)) return false;
    if (hasLoanInstrumentBalance(instrument)) return true;
    if (!getInstrumentDisplayName(instrument)) return false;
    if (isLocInstrument(instrument)) return true;
    // Named facility with a configured commitment / original amount still
    // needs covenant tracking even when currently paid down.
    const facilityAmt = Number(instrument?.terms?.originalBalance);
    return Number.isFinite(facilityAmt) && Math.abs(facilityAmt) > 0.005;
  };

  const mapInstrumentLoanType = (instrument: any): string => {
    const target = String(instrument?.targetField || '').trim().toLowerCase();
    if (target === 'ltd') return 'TERM';
    if (target === 'loc') return 'LINE_OF_CREDIT';
    const raw = `${instrument?.terms?.loanType || ''} ${getInstrumentDisplayName(instrument)}`.toUpperCase();
    if (raw.includes('LOC') || raw.includes('LINE OF CREDIT') || raw.includes('REVOLVER')) return 'LINE_OF_CREDIT';
    if (raw.includes('MORTGAGE')) return 'MORTGAGE';
    if (raw.includes('BRIDGE')) return 'BRIDGE';
    return 'TERM';
  };

  const findMatchingLoan = (loanList: Loan[], instrument: any): Loan | undefined => {
    const instrumentKey = String(instrument?.instrumentKey || '').trim();
    const accountId = String(instrument?.accountId || '').trim();
    const displayName = getInstrumentDisplayName(instrument);
    return loanList.find((loan) => {
      const idNum = String(loan.loanIdNumber || '').trim();
      const idBare = idNum.replace(/^gl:/i, '');
      if (instrumentKey && (idNum === instrumentKey || idBare === instrumentKey.replace(/^gl:/i, ''))) return true;
      if (accountId && (idNum === accountId || idBare === accountId || idNum === `gl:${accountId}`)) return true;
      if (displayName && normalizeLoanName(loan.loanName) === normalizeLoanName(displayName)) return true;
      return false;
    });
  };

  /**
   * Covenants dropdown = Loan Instruments facilities (balances + paid-down LOCs
   * / committed facilities), using the same display names as that page.
   */
  const ensureLoansFromInstruments = async (existingLoans: Loan[], instruments: any[]): Promise<Loan[]> => {
    const visibleInstruments = (Array.isArray(instruments) ? instruments : []).filter(isCovenantEligibleInstrument);
    const synced: Loan[] = [];

    for (const instrument of visibleInstruments) {
      const displayName = getInstrumentDisplayName(instrument);
      if (!displayName) continue;

      const accountId = String(instrument?.accountId || '').trim();
      const instrumentKey = String(instrument?.instrumentKey || '').trim();
      const loanIdNumber = accountId || instrumentKey || null;
      const lenderName = String(instrument?.terms?.lender || '').trim() || displayName;
      const loanType = mapInstrumentLoanType(instrument);
      const mappedTarget = String(instrument?.targetField || '').trim().toLowerCase();
      const hasExplicitTypeMapping = mappedTarget === 'ltd' || mappedTarget === 'loc';
      // Prefer facility commitment when the line is paid down to $0.
      const loanAmount = Math.abs(
        Number(
          instrument?.terms?.originalBalance ??
            instrument?.derivedCurrentBalance ??
            instrument?.activityTotal ??
            0
        ) || 0
      );
      const interestRate =
        instrument?.terms?.interestRatePct != null && instrument?.terms?.interestRatePct !== ''
          ? Number(instrument.terms.interestRatePct)
          : null;
      // Revolving LOCs stay ACTIVE for covenant setup even at $0 drawn.
      const status =
        loanType === 'LINE_OF_CREDIT'
          ? 'ACTIVE'
          : instrument?.instrumentStatus === 'inactive'
            ? 'INACTIVE'
            : 'ACTIVE';

      const existing = findMatchingLoan(existingLoans, instrument) || findMatchingLoan(synced, instrument);
      if (existing) {
        const needsUpdate =
          normalizeLoanName(existing.loanName) !== normalizeLoanName(displayName) ||
          String(existing.loanIdNumber || '').trim() !== String(loanIdNumber || '').trim() ||
          (String(existing.lenderName || '').trim().toLowerCase() === 'unknown' &&
            lenderName.toLowerCase() !== 'unknown') ||
          (loanType === 'LINE_OF_CREDIT' && String(existing.status || '').toUpperCase() !== 'ACTIVE') ||
          (hasExplicitTypeMapping && String(existing.loanType || '').toUpperCase() !== loanType);
        if (needsUpdate) {
          try {
            const response = await fetch(`/api/loans/${existing.id}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                companyId: selectedCompanyId,
                loanName: displayName,
                loanIdNumber,
                lenderName,
                loanAmount,
                interestRate,
                loanType,
                status,
              }),
            });
            if (response.ok) {
              const data = await response.json().catch(() => null);
              if (data?.loan) {
                synced.push(data.loan);
                continue;
              }
            }
          } catch (err) {
            console.warn('Unable to rename covenant loan to instrument display name', err);
          }
        }
        synced.push({
          ...existing,
          loanName: displayName,
          loanIdNumber: loanIdNumber || existing.loanIdNumber,
          lenderName:
            String(existing.lenderName || '').trim().toLowerCase() === 'unknown'
              ? lenderName
              : existing.lenderName || lenderName,
          status: loanType === 'LINE_OF_CREDIT' ? 'ACTIVE' : existing.status,
          loanAmount: loanAmount || existing.loanAmount,
        });
        continue;
      }

      try {
        const response = await fetch('/api/loans', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            companyId: selectedCompanyId,
            loanName: displayName,
            loanIdNumber,
            lenderName,
            loanAmount,
            interestRate,
            loanType,
            status,
          }),
        });
        if (!response.ok) continue;
        const data = await response.json().catch(() => null);
        if (data?.loan) synced.push(data.loan);
      } catch (err) {
        console.warn('Unable to sync loan instrument into covenants loan list', err);
      }
    }

    return synced;
  };

  const loadLoansForCovenants = async (preferLoanId?: string | null) => {
    if (!selectedCompanyId) return;
    try {
      const [loansResponse, instrumentsResponse] = await Promise.all([
        fetch(`/api/loans?companyId=${encodeURIComponent(selectedCompanyId)}`),
        fetch(`/api/operations/loans?companyId=${encodeURIComponent(selectedCompanyId)}`, { cache: 'no-store' }),
      ]);

      const loansPayload = loansResponse.ok ? await loansResponse.json().catch(() => ({ loans: [] })) : { loans: [] };
      const instrumentsPayload = instrumentsResponse.ok
        ? await instrumentsResponse.json().catch(() => ({ instruments: [] }))
        : { instruments: [] };

      const existingLoans: Loan[] = Array.isArray(loansPayload?.loans) ? loansPayload.loans : [];
      const instruments = Array.isArray(instrumentsPayload?.instruments) ? instrumentsPayload.instruments : [];
      // Dropdown membership follows Loan Instruments (balanced rows only).
      const syncedLoans = await ensureLoansFromInstruments(existingLoans, instruments);

      syncedLoans.sort((a, b) => {
        const statusRank = (status: string) => (String(status).toUpperCase() === 'ACTIVE' ? 0 : 1);
        const byStatus = statusRank(a.status) - statusRank(b.status);
        if (byStatus !== 0) return byStatus;
        return String(a.loanName || '').localeCompare(String(b.loanName || ''));
      });

      setLoans(syncedLoans);

      if (syncedLoans.length === 0) {
        setSelectedLoan(null);
        setActiveTab('add-loan');
        return;
      }

      const preferred =
        (preferLoanId && syncedLoans.find((loan) => loan.id === preferLoanId)) ||
        (selectedLoan && syncedLoans.find((loan) => loan.id === selectedLoan.id)) ||
        syncedLoans.find((loan) => String(loan.status).toUpperCase() === 'ACTIVE') ||
        syncedLoans[0];
      setSelectedLoan(preferred);
    } catch (err) {
      console.error('Error fetching loans for covenants:', err);
    }
  };

  // Fetch loans for this company (manual loans + loan instruments)
  useEffect(() => {
    const fetchAlerts = async () => {
      try {
        setAlertsLoading(true);
        setAlertsError(null);
        const response = await fetch(`/api/covenants/alerts?companyId=${selectedCompanyId}`);
        if (!response.ok) throw new Error('Failed to load covenant alerts');
        const data = await response.json();
        setAlerts(data.alerts || []);
      } catch (err: any) {
        setAlertsError(err.message || 'Failed to load covenant alerts');
        setAlerts([]);
      } finally {
        setAlertsLoading(false);
      }
    };
    if (selectedCompanyId) {
      void loadLoansForCovenants();
      fetchAlerts();
    }
  }, [selectedCompanyId]);

  useEffect(() => {
    let isMounted = true;
    const fetchCovenants = async () => {
      if (!selectedCompanyId) return;
      setServerCovenantsLoading(true);
      setServerCovenantsError(null);
      try {
        const loanParam = selectedLoan?.id ? `&loanId=${selectedLoan.id}` : '';
        const response = await fetch(`/api/covenants?companyId=${selectedCompanyId}${loanParam}`);
        if (!response.ok) throw new Error('Failed to load covenant data');
        const data = await response.json();
        const mapped = Array.isArray(data.covenants) ? data.covenants.map(mapServerCovenant) : [];
        if (isMounted) {
          setServerCovenants(mapped);
          const thresholds: Record<string, number> = {};
          const applicability: Record<string, boolean> = {};
          mapped.forEach((covenant: any) => {
            if (typeof covenant.threshold === 'number') thresholds[covenant.id] = covenant.threshold;
            applicability[covenant.id] = covenant.applicable !== false;
          });
          if (Object.keys(thresholds).length) {
            setCovenantThresholds((prev) => ({ ...prev, ...thresholds }));
          }
          if (Object.keys(applicability).length) {
            setCovenantApplicability((prev) => ({ ...prev, ...applicability }));
          }
        }
      } catch (err: any) {
        if (isMounted) {
          setServerCovenantsError(err.message || 'Failed to load covenant data');
          setServerCovenants(null);
        }
      } finally {
        if (isMounted) setServerCovenantsLoading(false);
      }
    };

    if (selectedCompanyId) {
      fetchCovenants();
    }

    return () => {
      isMounted = false;
    };
  }, [selectedCompanyId, selectedLoan?.id]);

  // Handler for when a loan is selected from LoansManagement
  const handleLoanSelected = (loan: Loan) => {
    setSelectedLoan(loan);
    setActiveTab('overview');
    void loadLoansForCovenants(loan.id);
  };
  const [alertFilter, setAlertFilter] = useState<'all' | 'critical' | 'warning'>('all');
  const [alerts, setAlerts] = useState<CovenantAlert[]>([]);
  const [alertsLoading, setAlertsLoading] = useState(false);
  const [alertsError, setAlertsError] = useState<string | null>(null);
  const [dismissedDerivedAlertIds, setDismissedDerivedAlertIds] = useState<Set<string>>(new Set());
  const [configCategory, setConfigCategory] = useState<'all' | 'financial' | 'maintenance' | 'negative' | 'affirmative' | 'incurrence'>('all');
  const [isSaving, setIsSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');

  const [loanName, setLoanName] = useState<string>('');

  const [loanAccountNumber, setLoanAccountNumber] = useState<string>('');

  const [covenantThresholds, setCovenantThresholds] = useState<Record<string, number>>({});

  const [covenantApplicability, setCovenantApplicability] = useState<Record<string, boolean>>(DEFAULT_COVENANT_APPLICABILITY);
  const [covenantAlertLevels, setCovenantAlertLevels] = useState<Record<string, 'none' | 'warning' | 'critical'>>(DEFAULT_COVENANT_ALERT_LEVELS);

  useEffect(() => {
    if (!selectedLoan?.id || typeof window === 'undefined') return;
    const storageKey = `covenantConfiguration:${selectedLoan.id}`;
    const saved = localStorage.getItem(storageKey);
    if (saved) {
      try {
        const config = JSON.parse(saved);
        setLoanName(config.loanName || selectedLoan.loanName || '');
        setLoanAccountNumber(config.loanAccountNumber || selectedLoan.loanIdNumber || '');
        setCovenantThresholds(config.covenantThresholds || {});
        setCovenantApplicability(config.covenantApplicability || DEFAULT_COVENANT_APPLICABILITY);
        setCovenantAlertLevels(config.covenantAlertLevels || DEFAULT_COVENANT_ALERT_LEVELS);
        return;
      } catch (e) {
        console.warn('Failed to load saved covenant configuration for loan');
      }
    }

    setLoanName(selectedLoan.loanName || '');
    setLoanAccountNumber(selectedLoan.loanIdNumber || '');
    setCovenantThresholds({});
    setCovenantApplicability(DEFAULT_COVENANT_APPLICABILITY);
    setCovenantAlertLevels(DEFAULT_COVENANT_ALERT_LEVELS);
  }, [selectedLoan?.id, selectedLoan?.loanName, selectedLoan?.loanIdNumber]);

  // Get latest month data (November 2025)
  const latestData = React.useMemo(() => {
    if (!monthly || monthly.length === 0) return null;
    return monthly[monthly.length - 1];
  }, [monthly]);

  // Calculate financial ratios using EXACT same logic as RatiosTab
  const financialRatios = React.useMemo(() => {
    if (!latestData) return null;

    console.log('📊 Using latest month data:', latestData);

    // Extract values using SAME field names as RatiosTab
    const m = latestData;
    const revenue = m.revenue || 0;
    const cogs = m.cogsTotal || m.totalCogs || 0;
    const expense = m.expense || 0;
    const ebit = m.ebit || (revenue - cogs - expense);
    const ebitda = calculateEbitda({ ...m, revenue, cogsTotal: cogs, expense });
    const netProfit = m.netProfit || m.netIncome || (revenue - cogs - expense);

    // Balance sheet items - use SAME extraction as RatiosTab
    const cash = cashAndEquivalents(m);
    const ar = m.ar || 0;
    const inventory = m.inventory || 0;
    const otherCA = m.otherCA || 0;
    const tca = m.tca || (cash + ar + inventory + otherCA);
    
    const ap = m.ap || 0;
    const otherCL = m.otherCL || 0;
    const locDebt = m.loc || 0;
    const tcl = Math.max(m.tcl || 0, ap + otherCL + locDebt);
    
    const fixedAssets = m.fixedAssets || 0;
    const otherAssets = m.otherAssets || 0;
    const totalAssets = m.totalAssets || (tca + fixedAssets + otherAssets);
    
    const ltDebt = m.ltd || m.ltDebt || 0;
    const otherLTL = m.otherLTL || 0;
    const totalLiabilities = Math.max(m.totalLiabilities || m.totalLiab || 0, tcl + ltDebt + otherLTL);
    
    const equity = m.equity || m.totalEquity || (totalAssets - totalLiabilities);

    // Calculate ratios EXACTLY as RatiosTab does
    // Liquidity ratios
    const currentRatio = tcl > 0 ? tca / tcl : 0;
    const quickRatio = tcl > 0 ? (tca - inventory) / tcl : 0;
    const workingCapital = tca - tcl;

    // Activity ratios
    const invTurnover = inventory > 0 ? cogs / inventory : 0;
    const arTurnover = ar > 0 ? revenue / ar : 0;
    const apTurnover = ap > 0 ? cogs / ap : 0;
    const daysInv = invTurnover > 0 ? 365 / invTurnover : 0;
    const daysAR = arTurnover > 0 ? 365 / arTurnover : 0;
    const daysAP = apTurnover > 0 ? 365 / apTurnover : 0;
    const salesWC = workingCapital > 0 ? revenue / workingCapital : 0;

    // Coverage ratios
    const interestCov = m.interestExpense > 0 ? ebit / m.interestExpense : 0;
    const debtSvcCov = (ltDebt + tcl) > 0 ? (netProfit + (m.depreciationAmortization || 0)) / (ltDebt + tcl) : 0;
    const cfToDebt = (ltDebt + tcl) > 0 ? netProfit / (ltDebt + tcl) : 0;

    // Leverage ratios - MATCH RatiosTab EXACTLY
    const debtToNW = equity > 0 ? totalLiabilities / equity : 0;
    const fixedToNW = equity > 0 ? fixedAssets / equity : 0;
    const leverage = equity > 0 ? totalAssets / equity : 0;

    // Operating ratios
    const totalAssetTO = totalAssets > 0 ? revenue / totalAssets : 0;
    const roe = equity > 0 ? netProfit / equity : 0;
    const roa = totalAssets > 0 ? netProfit / totalAssets : 0;
    const ebitdaMargin = revenue > 0 ? ebitda / revenue : 0;
    const ebitMargin = revenue > 0 ? ebit / revenue : 0;

    const ratios = {
      // Liquidity
      currentRatio,
      quickRatio,
      workingCapital,
      cash,
      // Activity
      invTurnover,
      arTurnover,
      apTurnover,
      daysInv,
      daysAR,
      daysAP,
      salesWC,
      // Coverage
      interestCov,
      debtSvcCov,
      cfToDebt,
      // Leverage
      debtToNW,
      fixedToNW,
      leverage,
      // Operating
      totalAssetTO,
      roe,
      roa,
      ebitdaMargin,
      ebitMargin,
      ebitda,
      ebit,
      netProfit,
      revenue,
      totalAssets,
      totalLiabilities,
      equity,
    };

    console.log('📊 Calculated ratios (matching RatiosTab):', ratios);
    return ratios;
  }, [latestData]);

  // Generate dynamic covenant data based on real financials
  const covenantData = React.useMemo(() => {
    if (serverCovenants !== null) {
      if (serverCovenants.length > 0) {
        return serverCovenants;
      }
      console.warn('⚠️ No server covenants returned, using fallback data');
    }
    console.log('🔄 CovenantData useMemo - financialRatios:', financialRatios);
    if (!financialRatios) {
      console.log('❌ No financialRatios, using mock data');
      return mockCovenantData; // Fallback to mock if no data
    }

    console.log('✅ Using real data, mapping covenants...');
    return mockCovenantData.map(covenant => {
      let currentValue = null;
      let status: 'compliant' | 'warning' | 'breached' = 'compliant';

      // Map covenant IDs to calculated financial ratios - using EXACT same field names as RatiosTab
      console.log('🔄 Mapping covenant:', covenant.name, 'ID:', covenant.id, 'original value:', covenant.currentValue);
      switch (covenant.id) {
        case '1': // Total Leverage Ratio = Assets / Equity (called "leverage" in RatiosTab)
          currentValue = financialRatios.leverage;
          console.log('📊 Total Leverage Ratio (leverage):', {
            totalAssets: financialRatios.totalAssets,
            equity: financialRatios.equity,
            ratio: financialRatios.leverage
          });
          break;
        case '2': // Net Leverage Ratio = (Total Debt - Cash) / EBITDA
          const netDebt = financialRatios.totalLiabilities - financialRatios.cash;
          currentValue = financialRatios.ebitda > 0 ? netDebt / financialRatios.ebitda : 0;
          break;
        case '3': // Debt-to-Equity Ratio = Total Liabilities / Equity (called "debtToNW" in RatiosTab)
          currentValue = financialRatios.debtToNW;
          break;
        case '4': // Interest Coverage Ratio (called "interestCov" in RatiosTab)
          currentValue = financialRatios.interestCov;
          break;
        case '5': // Debt Service Coverage Ratio (called "debtSvcCov" in RatiosTab)
          currentValue = financialRatios.debtSvcCov;
          break;
        case '6': // Current Ratio
          currentValue = financialRatios.currentRatio;
          console.log('📊 Setting current_ratio to:', currentValue);
          break;
        case '7': // Quick Ratio
          currentValue = financialRatios.quickRatio;
          console.log('📊 Setting quick_ratio to:', currentValue);
          break;
        case '8': // Minimum Liquidity
          currentValue = financialRatios.cash;
          console.log('💰 Setting minimum_liquidity to:', currentValue);
          break;
        case '9': // Minimum EBITDA
          currentValue = financialRatios.ebitda;
          console.log('📊 Setting minimum_ebitda to:', currentValue);
          break;
        default:
          currentValue = covenant.currentValue; // Keep mock values for qualitative covenants
      }

      // Calculate status based on threshold (use dynamic threshold if set, otherwise default)
      const threshold = covenantThresholds[covenant.id] ?? covenant.threshold;
      if (currentValue !== null && threshold !== null && threshold !== undefined) {
        if (covenant.covenantType === 'minimum') {
          // For minimum covenants (higher values are better): below threshold = breach
          if (currentValue < threshold) {
            status = 'breached';
          }
        } else if (covenant.covenantType === 'maximum') {
          // For maximum covenants (lower values are better): above threshold = breach
          if (currentValue > threshold) {
            status = 'breached';
          }
        }
      }

      return {
        ...covenant,
        currentValue,
        status
      };
    });
  }, [serverCovenants, financialRatios, covenantThresholds]);

  console.log('🏢 CovenantsTab RENDER - financialRatios exists:', !!financialRatios, 'covenantData length:', covenantData?.length);

  // Initialize selectedCovenant with first available covenant that has data
  React.useEffect(() => {
    if (!covenantData.length) return;
    const hasSelected = selectedCovenant && covenantData.some((c) => c.id === selectedCovenant.id);
    if (!hasSelected) {
      const firstCovenant = covenantData.find(c => c.currentValue !== null && (covenantApplicability[c.id] ?? c.applicable));
      if (firstCovenant) {
        setSelectedCovenant(firstCovenant);
      }
    }
  }, [covenantData, selectedCovenant, covenantApplicability]);

  const applicableCovenants = (covenantData || []).filter(c => covenantApplicability[c.id] ?? c.applicable);
  const compliantCount = applicableCovenants.filter(c => c.status === 'compliant').length;
  const warningCount = applicableCovenants.filter(c => c.status === 'warning').length;
  const breachedCount = applicableCovenants.filter(c => c.status === 'breached').length;
  const totalCount = applicableCovenants.length;

  const complianceScore = totalCount > 0 ? Math.round(((compliantCount + warningCount * 0.5) / totalCount) * 100) : 100;

  const derivedAlerts = React.useMemo<CovenantAlert[]>(() => {
    const nowIso = new Date().toISOString();
    return applicableCovenants
      .filter((c) => c.status === 'warning' || c.status === 'breached')
      .map((c) => ({
        id: `derived-${selectedLoan?.id || 'loan'}-${c.id}`,
        title: c.status === 'breached' ? `${c.name} breached` : `${c.name} warning`,
        description:
          c.status === 'breached'
            ? `${c.name} is currently below/above the required threshold.`
            : `${c.name} is approaching its threshold.`,
        severity: c.status === 'breached' ? 'critical' : 'warning',
        status: 'active',
        covenantName: c.name,
        timestamp: nowIso,
      }))
      .filter((a) => !dismissedDerivedAlertIds.has(a.id));
  }, [applicableCovenants, dismissedDerivedAlertIds, selectedLoan?.id]);

  const effectiveAlerts = React.useMemo<CovenantAlert[]>(() => {
    const merged: CovenantAlert[] = [...alerts];
    for (const derived of derivedAlerts) {
      const alreadyRepresented = merged.some(
        (existing) =>
          existing.status === 'active' &&
          existing.covenantName === derived.covenantName &&
          existing.severity === derived.severity
      );
      if (!alreadyRepresented) merged.push(derived);
    }
    return merged;
  }, [alerts, derivedAlerts]);

  const visibleActiveAlerts = React.useMemo(
    () => effectiveAlerts
      .filter((alert) => alertFilter === 'all' || alert.severity === alertFilter)
      .filter((alert) => alert.status === 'active'),
    [effectiveAlerts, alertFilter]
  );

  // Function to acknowledge an alert
  const acknowledgeAlert = (alertId: string) => {
    if (alertId.startsWith('derived-')) {
      setDismissedDerivedAlertIds((prev) => {
        const next = new Set(prev);
        next.add(alertId);
        return next;
      });
      return;
    }
    setAlerts(prevAlerts =>
      prevAlerts.map(alert =>
        alert.id === alertId
          ? { ...alert, status: 'resolved', timestamp: new Date() }
          : alert
      )
    );
  };

  // Function to update covenant threshold
  const updateCovenantThreshold = (covenantId: string, newThreshold: number) => {
    setCovenantThresholds(prev => ({
      ...prev,
      [covenantId]: newThreshold
    }));
  };

  // Function to update covenant applicability
  const updateCovenantApplicability = (covenantId: string, applicable: boolean) => {
    setCovenantApplicability(prev => ({
      ...prev,
      [covenantId]: applicable
    }));
  };

  // Function to update alert level for a covenant
  const updateAlertLevel = (covenantId: string, alertLevel: 'none' | 'warning' | 'critical') => {
    setCovenantAlertLevels(prev => ({
      ...prev,
      [covenantId]: alertLevel
    }));
  };

  // Function to save configuration
  const saveConfiguration = async () => {
    setIsSaving(true);
    setSaveMessage('💾 Saving configuration...');

    try {
      if (!serverCovenants || serverCovenants.length === 0) {
        if (!selectedLoan) {
          setSaveMessage('⚠️ Select a loan before saving covenants.');
          return;
        }
        const covenantsToCreate = covenantData.map((covenant: any) => {
          const threshold = covenantThresholds[covenant.id] ?? covenant.threshold ?? null;
          let warningThreshold: number | null = null;
          let breachThreshold: number | null = null;
          if (typeof threshold === 'number') {
            breachThreshold = threshold;
            warningThreshold = covenant.covenantType === 'maximum' ? threshold * 0.9 : threshold * 1.1;
          }
          return {
            covenantName: covenant.name,
            covenantType: covenant.covenantType?.toUpperCase?.() || 'MINIMUM',
            threshold,
            warningThreshold,
            breachThreshold,
            currentValue: covenant.currentValue ?? null,
            status: covenant.status?.toUpperCase?.() || 'COMPLIANT',
            isApplicable: covenantApplicability[covenant.id] ?? covenant.applicable,
            description: covenant.description,
          };
        });

        const createResponse = await fetch('/api/covenants/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            companyId: selectedCompanyId,
            loanId: selectedLoan.id,
            covenants: covenantsToCreate,
          }),
        });

        const createPayload = await createResponse.json().catch(() => null);
        if (!createResponse.ok) {
          throw new Error(createPayload?.error || 'Failed to create covenants');
        }
        const failed = Array.isArray(createPayload?.created)
          ? createPayload.created.filter((item: any) => !item.ok)
          : [];
        if (failed.length > 0) {
          const errorDetail = failed.map((item: any) => item.error || 'unknown error').join('; ');
          throw new Error(`Failed to create ${failed.length} covenant(s): ${errorDetail}`);
        }

        setSaveMessage('✅ Covenants created. Saving configuration...');
      }

      const updates = (serverCovenants || covenantData).map((covenant) => {
        const threshold = covenantThresholds[covenant.id] ?? covenant.threshold ?? null;
        const covenantType = covenant.covenantType;
        let warningThreshold: number | null = null;
        let breachThreshold: number | null = null;

        if (typeof threshold === 'number') {
          breachThreshold = threshold;
          if (covenantType === 'maximum') {
            warningThreshold = threshold * 0.9;
          } else {
            warningThreshold = threshold * 1.1;
          }
        }

        return {
          id: covenant.id,
          threshold,
          warningThreshold,
          breachThreshold,
          isApplicable: covenantApplicability[covenant.id] ?? covenant.applicable,
        };
      });

      const response = await fetch('/api/covenants/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyId: selectedCompanyId, updates }),
      });

      if (!response.ok) {
        throw new Error('Failed to save covenant configuration');
      }

      // Save current configuration to localStorage for persistence
      const configuration = {
        loanId: selectedLoan?.id || null,
        loanName,
        loanAccountNumber,
        covenantThresholds,
        covenantApplicability,
        covenantAlertLevels,
        savedAt: new Date().toISOString()
      };

      if (selectedLoan?.id) {
        localStorage.setItem(`covenantConfiguration:${selectedLoan.id}`, JSON.stringify(configuration));
      }

      setSaveMessage('✅ Configuration saved successfully!');

      // Clear message after 4 seconds
      setTimeout(() => setSaveMessage(''), 4000);
    } catch (error) {
      setSaveMessage('❌ Failed to save configuration. Please try again.');
      setTimeout(() => setSaveMessage(''), 4000);
    } finally {
      setIsSaving(false);
    }
  };

  // Function to reset to defaults
  const resetToDefaults = () => {
    // Reset to default values
    setCovenantThresholds(DEFAULT_COVENANT_THRESHOLDS);
    setCovenantApplicability(DEFAULT_COVENANT_APPLICABILITY);
    setCovenantAlertLevels(DEFAULT_COVENANT_ALERT_LEVELS);

    if (selectedLoan?.id) {
      localStorage.removeItem(`covenantConfiguration:${selectedLoan.id}`);
    }

    setSaveMessage('🔄 Configuration reset to defaults.');
    setTimeout(() => setSaveMessage(''), 3000);
  };

  return (
    <div style={{ width: '100%', padding: 0 }}>
      {/* Header */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          marginBottom: '12px',
          background: 'white',
          border: '1px solid #e2e8f0',
          borderRadius: '12px',
          padding: '14px 16px',
        }}
      >
        <div style={{ flex: 1 }}>
          <h2 style={{ fontSize: '18px', fontWeight: 800, color: '#0f172a', margin: '0 0 4px 0' }}>
            {activeTab === 'add-loan' ? 'Loan Management' : (selectedLoan ? selectedLoan.loanName : 'Loan Covenants')}
          </h2>
          {selectedLoan && activeTab !== 'add-loan' && (
            <p style={{ fontSize: '12px', color: '#64748b', margin: 0 }}>
              {selectedLoan.lenderName &&
              normalizeLoanName(selectedLoan.lenderName) !== 'unknown' &&
              normalizeLoanName(selectedLoan.lenderName) !== normalizeLoanName(selectedLoan.loanName)
                ? `${selectedLoan.lenderName} • `
                : ''}
              {formatLoanAmount(selectedLoan.loanAmount)}
              {selectedLoan.loanIdNumber && !String(selectedLoan.loanIdNumber).toLowerCase().startsWith('gl:')
                ? ` • GL ${selectedLoan.loanIdNumber}`
                : ''}
            </p>
          )}
        </div>

        {selectedLoan && activeTab !== 'add-loan' && (
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {/* Loan Selector — same names as Loan Instruments page */}
            <select
              value={selectedLoan.id}
              onChange={(e) => {
                const loan = loans.find(l => l.id === e.target.value);
                if (loan) setSelectedLoan(loan);
              }}
              style={{
                padding: '8px 12px',
                border: '1px solid #d1d5db',
                borderRadius: '6px',
                fontSize: '13px',
                background: 'white',
                cursor: 'pointer',
                minWidth: '260px',
                maxWidth: '420px',
              }}
            >
              {loans.map(loan => (
                <option key={loan.id} value={loan.id}>
                  {loan.loanName}
                </option>
              ))}
            </select>

            <div style={{
              padding: '6px 12px',
              background: complianceScore >= 80 ? '#dcfce7' : complianceScore >= 60 ? '#fef3c7' : '#fee2e2',
              border: `1px solid ${complianceScore >= 80 ? '#16a34a' : complianceScore >= 60 ? '#d97706' : '#dc2626'}`,
              borderRadius: '6px',
              textAlign: 'center'
            }}>
              <div style={{
                fontSize: '16px',
                fontWeight: 'bold',
                color: complianceScore >= 80 ? '#16a34a' : complianceScore >= 60 ? '#d97706' : '#dc2626'
              }}>
                {complianceScore}%
              </div>
              <div style={{ fontSize: '10px', color: '#64748b', lineHeight: 1 }}>Compliance</div>
            </div>
          </div>
        )}
      </div>

      {(serverCovenantsLoading || serverCovenantsError) && (
        <div style={{ marginBottom: '12px' }}>
          {serverCovenantsLoading && (
            <div style={{ fontSize: '12px', color: '#64748b' }}>Loading covenant data…</div>
          )}
          {serverCovenantsError && (
            <div style={{ fontSize: '12px', color: '#b91c1c' }}>
              {serverCovenantsError}. Showing fallback projections.
            </div>
          )}
        </div>
      )}

      {/* Navigation Tabs */}
      <div
        style={{
          display: 'flex',
          gap: '6px',
          borderBottom: '2px solid #e2e8f0',
          marginBottom: '16px',
          overflowX: 'auto',
        }}
      >
        {[
          { id: 'overview', label: 'Overview' },
          { id: 'details', label: 'Details' },
          { id: 'alerts', label: 'Alerts' },
          { id: 'settings', label: 'Settings' },
          { id: 'add-loan', label: 'ADD/EDIT a Loan', icon: <Building2 size={16} /> }
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id as any)}
            disabled={tab.id !== 'add-loan' && !selectedLoan}
            style={{
              padding: '10px 12px',
              background: 'none',
              color: activeTab === tab.id ? '#2751d0' : (tab.id !== 'add-loan' && !selectedLoan) ? '#cbd5e1' : '#64748b',
              border: 'none',
              borderBottom: activeTab === tab.id ? '3px solid #2751d0' : '3px solid transparent',
              fontSize: '13px',
              fontWeight: 700,
              cursor: (tab.id !== 'add-loan' && !selectedLoan) ? 'not-allowed' : 'pointer',
              transition: 'all 0.2s',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              opacity: (tab.id !== 'add-loan' && !selectedLoan) ? 0.5 : 1,
              whiteSpace: 'nowrap',
            }}
          >
            {'icon' in tab && tab.icon}
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      {activeTab === 'add-loan' && (
        <LoansManagement 
          companyId={selectedCompanyId} 
          onLoanSelected={handleLoanSelected}
        />
      )}

      {activeTab === 'overview' && selectedLoan && (
        <div>
          {/* Compact Compliance Summary Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px', marginBottom: '16px' }}>
            <div style={{ background: 'white', borderRadius: '10px', padding: '14px', border: '1px solid #e2e8f0' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center' }}>
                  <CheckCircle style={{ color: '#10B981', marginRight: '6px' }} size={18} />
                  <span style={{ fontSize: '14px', fontWeight: 800, color: '#10B981' }}>Compliant</span>
                </div>
                <div style={{ fontSize: '24px', fontWeight: 800, color: '#10B981' }}>{compliantCount}</div>
              </div>
            </div>

            <div style={{ background: 'white', borderRadius: '10px', padding: '14px', border: '1px solid #e2e8f0' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center' }}>
                  <AlertTriangle style={{ color: '#F59E0B', marginRight: '6px' }} size={18} />
                  <span style={{ fontSize: '14px', fontWeight: 800, color: '#F59E0B' }}>Warning</span>
                </div>
                <div style={{ fontSize: '24px', fontWeight: 800, color: '#F59E0B' }}>{warningCount}</div>
              </div>
            </div>

            <div style={{ background: 'white', borderRadius: '10px', padding: '14px', border: '1px solid #e2e8f0' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center' }}>
                  <XCircle style={{ color: '#EF4444', marginRight: '6px' }} size={18} />
                  <span style={{ fontSize: '14px', fontWeight: 800, color: '#EF4444' }}>Breached</span>
                </div>
                <div style={{ fontSize: '24px', fontWeight: 800, color: '#EF4444' }}>{breachedCount}</div>
              </div>
            </div>

            <div style={{ background: 'white', borderRadius: '10px', padding: '14px', border: '1px solid #e2e8f0' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center' }}>
                  <Target style={{ color: '#667eea', marginRight: '6px' }} size={18} />
                  <span style={{ fontSize: '14px', fontWeight: 800, color: '#667eea' }}>Total</span>
                </div>
                <div style={{ fontSize: '24px', fontWeight: 800, color: '#667eea' }}>{totalCount}</div>
              </div>
            </div>
          </div>

          {/* Covenant List by Category */}
          <div style={{ display: 'grid', gap: '16px' }}>
            {[
              { key: 'financial', title: 'Financial Covenants', color: '#3b82f6' },
              { key: 'maintenance', title: 'Maintenance Covenants', color: '#059669' },
              { key: 'incurrence', title: 'Incurrence Covenants', color: '#7c3aed' },
              { key: 'negative', title: 'Negative Covenants', color: '#dc2626' },
              { key: 'affirmative', title: 'Affirmative Covenants', color: '#ea580c' }
            ].map(({ key, title, color }) => {
              const categoryCovenants = covenantData.filter(c => c.category.toLowerCase() === key && (covenantApplicability[c.id] ?? c.applicable));
              if (categoryCovenants.length === 0) return null;

              return (
                <div key={key} style={{ background: 'white', borderRadius: '8px', padding: '16px', boxShadow: '0 1px 4px rgba(0,0,0,0.04)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                    <h3 style={{ fontSize: '16px', fontWeight: '600', color: '#1e293b', margin: 0 }}>
                      {title}
                    </h3>
                    <div style={{ fontSize: '12px', color: '#64748b' }}>
                      {categoryCovenants.filter(c => c.status === 'compliant').length}/{categoryCovenants.length} compliant
                    </div>
                  </div>

                  {/* Covenant Grid for this Category */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '8px' }}>
                    {categoryCovenants.map((covenant) => (
                      <div key={covenant.id} style={{
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'space-between',
                        padding: '12px',
                        border: `1px solid ${getStatusColor(covenant.status)}`,
                        borderRadius: '6px',
                        background: covenant.status === 'compliant' ? '#f0fdf4' : covenant.status === 'warning' ? '#fffbeb' : '#fef2f2',
                        minHeight: '80px'
                      }}>
                        <div style={{ display: 'flex', alignItems: 'flex-start', marginBottom: '8px' }}>
                          {getStatusIcon(covenant.status)}
                          <div style={{ marginLeft: '8px', flex: 1 }}>
                            <div style={{ fontSize: '14px', fontWeight: '600', color: '#1e293b', lineHeight: '1.3' }}>
                              {covenant.name}
                            </div>
                            <div style={{ fontSize: '12px', color: '#64748b', lineHeight: '1.3', marginTop: '4px' }}>
                              {covenant.description}
                            </div>
                          </div>
                        </div>

                        {covenant.currentValue !== null && covenant.threshold !== null && (covenantApplicability[covenant.id] ?? covenant.applicable) && (
                          <div style={{ borderTop: '1px solid #e5e7eb', paddingTop: '8px', marginTop: '8px' }}>
                            {covenant.id === '8' && console.log('🎯 Rendering Minimum Liquidity - currentValue:', covenant.currentValue)}
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                              <div>
                                <div style={{ fontSize: '11px', color: '#6b7280', marginBottom: '2px', fontWeight: '500' }}>Current</div>
                                <div style={{ fontSize: '14px', fontWeight: '700', color: getStatusColor(covenant.status) }}>
                                  {typeof covenant.currentValue === 'number'
                                    ? (covenant.currentValue > 1000
                                        ? money.fmt(covenant.currentValue, 0)
                                        : Number(covenant.currentValue).toFixed(1))
                                    : covenant.currentValue
                                  }
                                </div>
                              </div>
                              <div>
                                <div style={{ fontSize: '11px', color: '#6b7280', marginBottom: '2px', fontWeight: '500' }}>Required</div>
                                <div style={{ fontSize: '14px', fontWeight: '700', color: '#374151' }}>
                                  {typeof (covenantThresholds[covenant.id] ?? covenant.threshold) === 'number'
                                    ? ((covenantThresholds[covenant.id] ?? covenant.threshold) > 1000
                                        ? money.fmt(covenantThresholds[covenant.id] ?? covenant.threshold, 0)
                                        : Number(covenantThresholds[covenant.id] ?? covenant.threshold).toFixed(1))
                                    : (covenantThresholds[covenant.id] ?? covenant.threshold)
                                  }
                                </div>
                              </div>
                            </div>
                          </div>
                        )}

                        {covenant.currentValue !== null && covenant.threshold === null && (
                          <div style={{ borderTop: '1px solid #e5e7eb', paddingTop: '8px', marginTop: '8px' }}>
                            <div style={{ fontSize: '11px', color: '#6b7280', marginBottom: '2px', fontWeight: '500' }}>Current Value</div>
                            <div style={{ fontSize: '14px', fontWeight: '700', color: getStatusColor(covenant.status) }}>
                              {typeof covenant.currentValue === 'number'
                                ? (covenant.currentValue > 1000
                                    ? money.fmt(covenant.currentValue, 0)
                                    : Number(covenant.currentValue).toFixed(1))
                                : covenant.currentValue
                              }
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {activeTab === 'details' && selectedLoan && (
        <div>
          <div style={{ marginBottom: '16px' }}>
            <h3 style={{ fontSize: '18px', fontWeight: '600', color: '#1e293b', marginBottom: '8px' }}>
              Covenant Trend Analysis
            </h3>
            <p style={{ fontSize: '14px', color: '#64748b' }}>
              Historical performance and threshold tracking for all financial covenants
            </p>
          </div>

          {/* 2x3 Grid of Covenant Charts - Full Size */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px' }}>
            {covenantData
              .filter(covenant => covenant.currentValue !== null && covenant.threshold !== null && (covenantApplicability[covenant.id] ?? covenant.applicable))
              .slice(0, 9) // Show all applicable quantitative covenants with thresholds
              .map((covenant, index) => (
              <div key={covenant.id} style={{ background: '#f8fafc', borderRadius: '12px', padding: '20px', boxShadow: '0 2px 8px rgba(0,0,0,0.06)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '15px' }}>
                  <div>
                    <h4 style={{ fontSize: '16px', fontWeight: '700', color: '#1e293b', margin: '0 0 4px 0' }}>
                      {covenant.name}
                    </h4>
                    <div style={{ fontSize: '14px', color: '#64748b' }}>
                      {covenant.description}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px' }}>
                      <div style={{ fontSize: '12px', color: '#64748b', fontWeight: '500' }}>
                        Current: <span style={{ color: getStatusColor(covenant.status), fontWeight: '700' }}>
                          {covenant.currentValue?.toFixed(1)}
                        </span>
                      </div>
                      <div style={{ fontSize: '12px', color: '#64748b', fontWeight: '500' }}>
                        Required: <span style={{ color: '#374151', fontWeight: '700' }}>
                          {Number(covenantThresholds[covenant.id] ?? covenant.threshold).toFixed(1)}
                        </span>
                      </div>
                    </div>
                    <div style={{
                      fontSize: '12px',
                      color: covenant.status === 'compliant' ? '#10b981' : covenant.status === 'warning' ? '#f59e0b' : '#ef4444',
                      fontWeight: '600',
                      marginTop: '4px'
                    }}>
                      {covenant.status}
                    </div>
                  </div>
                </div>

                {/* Compact chart for 2x3 grid */}
                <svg width="500" height="250" style={{ maxWidth: '100%', marginBottom: '5px' }} viewBox="0 0 500 250" preserveAspectRatio="xMidYMid meet">
                  {(() => {
                    const historicalData = generateHistoricalData(covenant, covenantThresholds);
                    const dynamicThreshold = covenantThresholds[covenant.id] ?? covenant.threshold;
                    const maxValue = Math.max(...historicalData.map(p => p.value), dynamicThreshold || 0);
                    const minValue = Math.min(...historicalData.map(p => p.value), dynamicThreshold || 0);
                    const range = maxValue - minValue || 1;
                    const padding = { top: 15, right: 20, bottom: 30, left: 40 };
                    const chartWidth = 500 - padding.left - padding.right;
                    const chartHeight = 250 - padding.top - padding.bottom;

                    // Calculate points
                    const points = historicalData.map((d, i) => {
                      const x = padding.left + (i / (historicalData.length - 1)) * chartWidth;
                      const clampedValue = Math.max(minValue, Math.min(maxValue, d.value));
                      const y = padding.top + chartHeight - ((clampedValue - minValue) / range) * chartHeight;
                      return { x, y, month: d.month, value: d.value, isAboveThreshold: d.value > (dynamicThreshold || 0) };
                    });

                    // Generate line path
                    const pathD = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');

                    // Grid lines
                    const gridValues = [];
                    const step = range / 4;
                    for (let i = 0; i <= 4; i++) {
                      gridValues.push(minValue + step * i);
                    }

                    return (
                      <>
                        {/* Grid lines */}
                        {gridValues.map((val, idx) => {
                          const y = padding.top + chartHeight - ((val - minValue) / range) * chartHeight;
                          return (
                            <g key={idx}>
                              <line x1={padding.left} y1={y} x2={500 - padding.right} y2={y} stroke="#e2e8f0" strokeWidth="1" />
                              <text x={padding.left - 8} y={y + 3} textAnchor="end" fontSize="9" fill="#94a3b8">
                                {Math.abs(val) >= 100 ? val.toFixed(0) : val.toFixed(1)}
                              </text>
                            </g>
                          );
                        })}

                        {/* Axis lines */}
                        <line x1={padding.left} y1={250 - padding.bottom} x2={500 - padding.right} y2={250 - padding.bottom} stroke="#cbd5e1" strokeWidth="2" />
                        <line x1={padding.left} y1={padding.top} x2={padding.left} y2={250 - padding.bottom} stroke="#cbd5e1" strokeWidth="2" />

                        {/* Threshold line */}
                        {dynamicThreshold && dynamicThreshold >= minValue && dynamicThreshold <= maxValue && (
                          <>
                            <line
                              x1={padding.left}
                              y1={padding.top + chartHeight - ((dynamicThreshold - minValue) / range) * chartHeight}
                              x2={500 - padding.right}
                              y2={padding.top + chartHeight - ((dynamicThreshold - minValue) / range) * chartHeight}
                              stroke="#ef4444"
                              strokeWidth="2"
                              strokeDasharray="5,5"
                            />
                            <text
                              x={500 - padding.right - 5}
                              y={padding.top + chartHeight - ((dynamicThreshold - minValue) / range) * chartHeight - 8}
                              fontSize="8"
                              fill="#ef4444"
                              fontWeight="600"
                              textAnchor="end"
                            >
                              Threshold
                            </text>
                          </>
                        )}

                        {/* Trend line */}
                        <path d={pathD} fill="none" stroke="#3b82f6" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />

                        {/* Data points */}
                        {points.map((point, index) => (
                          <circle
                            key={index}
                            cx={point.x}
                            cy={point.y}
                            r="3"
                            fill={point.isAboveThreshold ? '#ef4444' : '#3b82f6'}
                            stroke="white"
                            strokeWidth="2"
                          />
                        ))}

                        {/* Month labels - show every 6th month for readability */}
                        {points.filter((_, index) => index % 6 === 0).map((point, index) => (
                          <text
                            key={index}
                            x={point.x}
                            y={245}
                            textAnchor="middle"
                            fontSize="9"
                            fill="#64748b"
                          >
                            {point.month}
                          </text>
                        ))}
                      </>
                    );
                  })()}
                </svg>
              </div>
            ))}

            {/* Empty space for the 6th spot */}
            <div></div>
          </div>
        </div>
      )}

      {activeTab === 'alerts' && selectedLoan && (
        <div>
          {/* Alert Summary Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', marginBottom: '16px' }}>
            <div style={{ background: 'white', borderRadius: '8px', padding: '16px', boxShadow: '0 1px 4px rgba(0,0,0,0.04)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center' }}>
                  <AlertTriangle style={{ color: '#EF4444', marginRight: '8px' }} size={24} />
                  <div>
                    <div style={{ fontSize: '14px', fontWeight: '600', color: '#EF4444' }}>Critical Alerts</div>
                    <div style={{ fontSize: '12px', color: '#64748b' }}>Require immediate attention</div>
                  </div>
                </div>
                <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#EF4444' }}>
                  {effectiveAlerts.filter(a => a.severity === 'critical' && a.status === 'active').length}
                </div>
              </div>
            </div>

            <div style={{ background: 'white', borderRadius: '8px', padding: '16px', boxShadow: '0 1px 4px rgba(0,0,0,0.04)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center' }}>
                  <AlertTriangle style={{ color: '#F59E0B', marginRight: '8px' }} size={24} />
                  <div>
                    <div style={{ fontSize: '14px', fontWeight: '600', color: '#F59E0B' }}>Warning Alerts</div>
                    <div style={{ fontSize: '12px', color: '#64748b' }}>Approaching thresholds</div>
                  </div>
                </div>
                <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#F59E0B' }}>
                  {effectiveAlerts.filter(a => a.severity === 'warning' && a.status === 'active').length}
                </div>
              </div>
            </div>

            <div style={{ background: 'white', borderRadius: '8px', padding: '16px', boxShadow: '0 1px 4px rgba(0,0,0,0.04)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center' }}>
                  <CheckCircle style={{ color: '#10B981', marginRight: '8px' }} size={24} />
                  <div>
                    <div style={{ fontSize: '14px', fontWeight: '600', color: '#10B981' }}>Resolved</div>
                    <div style={{ fontSize: '12px', color: '#64748b' }}>Acknowledged this month</div>
                  </div>
                </div>
                <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#10B981' }}>
                  {effectiveAlerts.filter(a => a.status === 'resolved').length}
                </div>
              </div>
            </div>
          </div>

          {/* Active Alerts List */}
          <div style={{ background: 'white', borderRadius: '8px', padding: '16px', boxShadow: '0 1px 4px rgba(0,0,0,0.04)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ fontSize: '16px', fontWeight: '600', color: '#1e293b' }}>
                Active Alerts
              </h3>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  onClick={() => setAlertFilter('all')}
                  style={{
                    padding: '6px 12px',
                    background: alertFilter === 'all' ? '#2751d0' : '#f3f4f6',
                    color: alertFilter === 'all' ? 'white' : '#374151',
                    border: 'none',
                    borderRadius: '4px',
                    fontSize: '12px',
                    cursor: 'pointer'
                  }}
                >
                  All
                </button>
                <button
                  onClick={() => setAlertFilter('critical')}
                  style={{
                    padding: '6px 12px',
                    background: alertFilter === 'critical' ? '#dc2626' : '#f3f4f6',
                    color: alertFilter === 'critical' ? 'white' : '#374151',
                    border: 'none',
                    borderRadius: '4px',
                    fontSize: '12px',
                    cursor: 'pointer'
                  }}
                >
                  Critical
                </button>
                <button
                  onClick={() => setAlertFilter('warning')}
                  style={{
                    padding: '6px 12px',
                    background: alertFilter === 'warning' ? '#d97706' : '#f3f4f6',
                    color: alertFilter === 'warning' ? 'white' : '#374151',
                    border: 'none',
                    borderRadius: '4px',
                    fontSize: '12px',
                    cursor: 'pointer'
                  }}
                >
                  Warning
                </button>
              </div>
            </div>

            <div style={{ spaceY: '12px' }}>
              {visibleActiveAlerts.map((alert) => (
                <div key={alert.id} style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '12px',
                  border: `1px solid ${alert.severity === 'critical' ? '#fee2e2' : '#fef3c7'}`,
                  borderRadius: '6px',
                  background: alert.severity === 'critical' ? '#fef2f2' : '#fffbeb',
                  marginBottom: '8px'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', flex: 1 }}>
                    <AlertTriangle
                      size={16}
                      color={alert.severity === 'critical' ? '#dc2626' : '#d97706'}
                      style={{ marginRight: '12px' }}
                    />
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: '14px', fontWeight: '600', color: '#1e293b', marginBottom: '2px' }}>
                        {alert.title}
                      </div>
                      <div style={{ fontSize: '12px', color: '#64748b', marginBottom: '4px' }}>
                        {alert.description}
                      </div>
                      <div style={{ fontSize: '11px', color: '#9ca3af' }}>
                        {new Date(alert.timestamp).toLocaleDateString()} • {alert.covenantName}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <span style={{
                      padding: '2px 8px',
                      borderRadius: '12px',
                      fontSize: '10px',
                      fontWeight: '600',
                      background: alert.severity === 'critical' ? '#dc2626' : '#d97706',
                      color: 'white'
                    }}>
                      {alert.severity}
                    </span>
                    <button
                      onClick={() => acknowledgeAlert(alert.id)}
                      style={{
                        padding: '6px 12px',
                        background: '#10b981',
                        color: 'white',
                        border: 'none',
                        borderRadius: '4px',
                        fontSize: '12px',
                        cursor: 'pointer'
                      }}
                    >
                      Acknowledge
                    </button>
                  </div>
                </div>
              ))}

              {visibleActiveAlerts.length === 0 && (
                <div style={{ textAlign: 'center', padding: '24px', color: '#64748b' }}>
                  <CheckCircle size={32} style={{ margin: '0 auto 12px', color: '#10b981' }} />
                  <div style={{ fontSize: '14px' }}>
                    {alertsLoading ? 'Loading alerts...' : alertsError ? 'Failed to load alerts' : 'No active alerts'}
                  </div>
                  <div style={{ fontSize: '12px', marginTop: '6px' }}>
                    {alertsLoading || alertsError ? 'Please try again or refresh.' : 'All covenants are within acceptable ranges'}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'settings' && selectedLoan && (
        <div>
          {/* Debug log for settings tab */}
          {console.log('🎛️ Settings tab is active and rendering')}

          {/* Loan Information */}
          <div style={{ background: 'white', borderRadius: '8px', padding: '16px', boxShadow: '0 1px 4px rgba(0,0,0,0.04)', marginBottom: '16px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '14px', fontWeight: '500', color: '#374151', marginBottom: '4px' }}>
                  Loan Name
                </label>
                <input
                  type="text"
                  value={loanName}
                  onChange={(e) => setLoanName(e.target.value)}
                  placeholder="Enter loan name"
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #d1d5db',
                    borderRadius: '4px',
                    fontSize: '14px',
                    color: '#374151'
                  }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '14px', fontWeight: '500', color: '#374151', marginBottom: '4px' }}>
                  Account Number
                </label>
                <input
                  type="text"
                  value={loanAccountNumber}
                  onChange={(e) => setLoanAccountNumber(e.target.value)}
                  placeholder="Enter account number"
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #d1d5db',
                    borderRadius: '4px',
                    fontSize: '14px',
                    color: '#374151'
                  }}
                />
              </div>
            </div>
          </div>

          {/* Configuration Header */}
          <div style={{ background: 'white', borderRadius: '8px', padding: '16px', boxShadow: '0 1px 4px rgba(0,0,0,0.04)', marginBottom: '16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <h3 style={{ fontSize: '16px', fontWeight: '600', color: '#1e293b' }}>
                Covenant Configuration - {companyName}
              </h3>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  onClick={() => setConfigCategory('all')}
                  style={{
                    padding: '6px 12px',
                    background: configCategory === 'all' ? '#2751d0' : '#f3f4f6',
                    color: configCategory === 'all' ? 'white' : '#374151',
                    border: 'none',
                    borderRadius: '4px',
                    fontSize: '12px',
                    cursor: 'pointer'
                  }}
                >
                  All Covenants
                </button>
                <button
                  onClick={() => setConfigCategory('financial')}
                  style={{
                    padding: '6px 12px',
                    background: configCategory === 'financial' ? '#2751d0' : '#f3f4f6',
                    color: configCategory === 'financial' ? 'white' : '#374151',
                    border: 'none',
                    borderRadius: '4px',
                    fontSize: '12px',
                    cursor: 'pointer'
                  }}
                >
                  Financial
                </button>
                <button
                  onClick={() => setConfigCategory('maintenance')}
                  style={{
                    padding: '6px 12px',
                    background: configCategory === 'maintenance' ? '#2751d0' : '#f3f4f6',
                    color: configCategory === 'maintenance' ? 'white' : '#374151',
                    border: 'none',
                    borderRadius: '4px',
                    fontSize: '12px',
                    cursor: 'pointer'
                  }}
                >
                  Maintenance
                </button>
                <button
                  onClick={() => setConfigCategory('negative')}
                  style={{
                    padding: '6px 12px',
                    background: configCategory === 'negative' ? '#2751d0' : '#f3f4f6',
                    color: configCategory === 'negative' ? 'white' : '#374151',
                    border: 'none',
                    borderRadius: '4px',
                    fontSize: '12px',
                    cursor: 'pointer'
                  }}
                >
                  Negative
                </button>
                <button
                  onClick={() => setConfigCategory('affirmative')}
                  style={{
                    padding: '6px 12px',
                    background: configCategory === 'affirmative' ? '#2751d0' : '#f3f4f6',
                    color: configCategory === 'affirmative' ? 'white' : '#374151',
                    border: 'none',
                    borderRadius: '4px',
                    fontSize: '12px',
                    cursor: 'pointer'
                  }}
                >
                  Affirmative
                </button>
                <button
                  onClick={() => setConfigCategory('incurrence')}
                  style={{
                    padding: '6px 12px',
                    background: configCategory === 'incurrence' ? '#2751d0' : '#f3f4f6',
                    color: configCategory === 'incurrence' ? 'white' : '#374151',
                    border: 'none',
                    borderRadius: '4px',
                    fontSize: '12px',
                    cursor: 'pointer'
                  }}
                >
                  Incurrence
                </button>
              </div>
            </div>

            <div style={{ marginBottom: '16px' }}>
              <div style={{ marginBottom: '12px' }}>
                <div style={{ fontSize: '14px', color: '#374151', fontWeight: '600', marginBottom: '8px' }}>
                  📋 How to Set Covenant Requirements:
                </div>
                <div style={{ fontSize: '12px', color: '#64748b', lineHeight: '1.5' }}>
                  <strong>Step 1:</strong> Check "Applicable" for covenants included in your client's loan agreement<br/>
                  <strong>Step 2:</strong> Enter threshold values in the "Min Required" or "Max Allowed" input fields<br/>
                  <strong>Step 3:</strong> Set alert levels (Warning/Critical) for breach notifications<br/>
                  <strong>Step 4:</strong> Click "Save Configuration" to apply all changes
                </div>
              </div>

              {saveMessage && (
                <div style={{
                  padding: '8px 12px',
                  borderRadius: '6px',
                  fontSize: '12px',
                  fontWeight: '500',
                  background: saveMessage.includes('✅') ? '#dcfce7' : saveMessage.includes('❌') ? '#fee2e2' : '#fef3c7',
                  color: saveMessage.includes('✅') ? '#166534' : saveMessage.includes('❌') ? '#dc2626' : '#92400e',
                  border: `1px solid ${saveMessage.includes('✅') ? '#16a34a' : saveMessage.includes('❌') ? '#dc2626' : '#d97706'}`
                }}>
                  {saveMessage}
                </div>
              )}
            </div>
          </div>

          {/* Covenant Configuration Grid */}
          <div style={{ display: 'grid', gap: '12px' }}>
            {covenantData
              .filter(covenant => configCategory === 'all' || covenant.category.toLowerCase() === configCategory)
              .map((covenant) => (
              <div key={covenant.id} style={{
                background: 'white',
                borderRadius: '8px',
                padding: '16px',
                boxShadow: '0 1px 4px rgba(0,0,0,0.04)',
                border: `1px solid ${getStatusColor(covenant.status)}`,
                opacity: (covenantApplicability[covenant.id] ?? covenant.applicable) ? 1 : 0.6
              }}>
                <div style={{ display: 'grid', gridTemplateColumns: '0.8fr 2fr 1fr 1fr 80px', gap: '16px', alignItems: 'center' }}>
                          {/* Applicable Checkbox */}
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <label style={{ display: 'flex', alignItems: 'center', cursor: 'pointer', gap: '6px' }}>
                              <input
                                type="checkbox"
                                checked={covenantApplicability[covenant.id] ?? covenant.applicable}
                                onChange={(e) => updateCovenantApplicability(covenant.id, e.target.checked)}
                                style={{ width: '14px', height: '14px' }}
                              />
                              <span style={{ fontSize: '11px', color: '#374151', fontWeight: '500' }}>Applicable</span>
                            </label>
                          </div>

                  {/* Covenant Info */}
                  <div>
                    <div style={{ fontSize: '14px', fontWeight: '600', color: '#1e293b', marginBottom: '4px' }}>
                      {covenant.name}
                    </div>
                    <div style={{ fontSize: '12px', color: '#64748b', marginBottom: '4px' }}>
                      {covenant.description}
                    </div>
                    <div style={{ fontSize: '11px', color: '#9ca3af' }}>
                      {covenant.category}{covenant.subCategory ? ` • ${covenant.subCategory}` : ''} • Status: {covenant.status}
                    </div>
                  </div>

                  {/* Current Value */}
                  <div>
                    <div style={{ fontSize: '11px', color: '#6b7280', marginBottom: '2px' }}>Current Value</div>
                    <div style={{ fontSize: '14px', fontWeight: '600', color: getStatusColor(covenant.status) }}>
                      {covenant.currentValue !== null ? (
                        typeof covenant.currentValue === 'number' && covenant.currentValue > 1000
                          ? money.fmt(covenant.currentValue, 0)
                          : typeof covenant.currentValue === 'number' ? covenant.currentValue.toFixed(1) : covenant.currentValue
                      ) : 'N/A'}
                    </div>
                  </div>

                          {/* Threshold Configuration */}
                          <div>
                            {covenant.threshold !== null && (covenantApplicability[covenant.id] ?? covenant.applicable) ? (
                              <>
                                <div style={{ fontSize: '11px', color: '#6b7280', marginBottom: '2px' }}>
                                  {covenant.covenantType === 'minimum' ? 'Min Required' : covenant.covenantType === 'maximum' ? 'Max Allowed' : 'Threshold'}
                                </div>
                                <input
                                  type="number"
                                  value={covenantThresholds[covenant.id] ?? covenant.threshold}
                                  onChange={(e) => updateCovenantThreshold(covenant.id, parseFloat(e.target.value) || 0)}
                                  disabled={!(covenantApplicability[covenant.id] ?? covenant.applicable)}
                                  placeholder={(covenantApplicability[covenant.id] ?? covenant.applicable) ? "Enter threshold..." : ""}
                                  title={(covenantApplicability[covenant.id] ?? covenant.applicable) ? `Set the ${covenant.covenantType === 'minimum' ? 'minimum required' : 'maximum allowed'} value for ${covenant.name}` : "Enable covenant to set threshold"}
                                  style={{
                                    width: '100%',
                                    padding: '6px 8px',
                                    border: '1px solid #d1d5db',
                                    borderRadius: '4px',
                                    fontSize: '13px',
                                    textAlign: 'center',
                                    opacity: (covenantApplicability[covenant.id] ?? covenant.applicable) ? 1 : 0.5,
                                    backgroundColor: (covenantApplicability[covenant.id] ?? covenant.applicable) ? 'white' : '#f9fafb'
                                  }}
                                />
                              </>
                            ) : (
                              <div style={{ fontSize: '12px', color: '#9ca3b8', fontStyle: 'italic' }}>
                                {covenant.threshold !== null ? 'N/A' : 'Qualitative'}
                              </div>
                            )}
                          </div>

                          {/* Alert Settings */}
                          <div>
                            <div style={{ fontSize: '11px', color: '#6b7280', marginBottom: '4px' }}>Alert Level</div>
                            <select
                              value={covenantAlertLevels[covenant.id] ?? (covenant.alertLevel || 'warning')}
                              onChange={(e) => updateAlertLevel(covenant.id, e.target.value as 'none' | 'warning' | 'critical')}
                              disabled={!(covenantApplicability[covenant.id] ?? covenant.applicable)}
                              style={{
                                width: '100%',
                                padding: '6px 8px',
                                border: '1px solid #d1d5db',
                                borderRadius: '4px',
                                fontSize: '12px',
                                opacity: (covenantApplicability[covenant.id] ?? covenant.applicable) ? 1 : 0.5
                              }}
                            >
                              <option value="none">None</option>
                              <option value="warning">Warning</option>
                              <option value="critical">Critical</option>
                            </select>
                          </div>
                </div>
              </div>
            ))}
          </div>

          {/* Action Buttons */}
          <div style={{ marginTop: '16px', padding: '16px', background: 'white', borderRadius: '8px', boxShadow: '0 1px 4px rgba(0,0,0,0.04)' }}>
            <div style={{ display: 'flex', gap: '12px', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ fontSize: '12px', color: '#64748b' }}>
                💡 Changes take effect immediately for compliance monitoring and alerting
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  onClick={resetToDefaults}
                  style={{
                    padding: '8px 16px',
                    background: '#6b7280',
                    color: 'white',
                    border: 'none',
                    borderRadius: '6px',
                    fontSize: '14px',
                    cursor: 'pointer'
                  }}
                >
                  🔄 Reset to Defaults
                </button>
                <button
                  onClick={saveConfiguration}
                  disabled={isSaving}
                  style={{
                    padding: '8px 16px',
                    background: isSaving ? '#9ca3af' : '#059669',
                    color: 'white',
                    border: 'none',
                    borderRadius: '6px',
                    fontSize: '14px',
                    fontWeight: '500',
                    cursor: isSaving ? 'not-allowed' : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px'
                  }}
                >
                  {isSaving ? '💾 Saving...' : '💾 Save Configuration'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}