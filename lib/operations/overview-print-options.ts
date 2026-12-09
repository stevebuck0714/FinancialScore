import { withIsolvedHubReportName } from '@/lib/operations/operational-hub-layout';
import { isAssignedCompanyReportEnabled } from '@/lib/operations/company-specific-reports';

export type OverviewPrintOption = {
  key: string;
  label: string;
  kind: 'overview-subtab' | 'dashboard-section';
  overviewSubTab?: string;
  sectionKey?: string;
};

export const GENERIC_OVERVIEW_WIDGET_REPORT_KEYS = new Set([
  'overviewStdArAging',
  'overviewStdApAging',
  'overviewStdCashTrend',
  'overviewStdInventory',
  'overviewStdRevenue',
  'overviewStdEbitda',
]);

// Overview standard reports are Cash Conversion, EBITDA Performance and
// Customer Concentration for every sector; the generic widgets are retired.
export function sectorHidesGenericOverviewWidgets(_sectorCategory?: string | null): boolean {
  return true;
}

/** @deprecated Use GENERIC_OVERVIEW_WIDGET_REPORT_KEYS */
export const WHOLESALE_OVERVIEW_EXCLUDED_REPORT_KEYS = GENERIC_OVERVIEW_WIDGET_REPORT_KEYS;

const isSectionEnabled = (
  sections: Record<string, any> | null | undefined,
  sectionKey: string
): boolean => {
  const value = sections?.[sectionKey];
  return value === undefined ? true : value !== false;
};

/**
 * Overview print targets for the selected company.
 * Mirrors OperationsTab Overview page construction (sector + hub section flags).
 */
export type OverviewPrintCompanyContext = {
  companyId?: string | null;
  companyName?: string | null;
  hubConfig?: unknown;
};

export function getOverviewPrintOptions(
  industrySectorCategory: string | null | undefined,
  operationalHubSections: Record<string, any> | null | undefined,
  company?: OverviewPrintCompanyContext
): OverviewPrintOption[] {
  const sector = String(industrySectorCategory || '').trim();
  const sections = operationalHubSections || {};

  if (sector === '62') {
    return [
      ...(isSectionEnabled(sections, 'overviewHealthcareEnterpriseReports')
        ? [{
            key: 'overviewHealthcareEnterpriseReports',
            label: 'Enterprise Reports',
            kind: 'overview-subtab' as const,
            overviewSubTab: 'enterprise-reports',
          }]
        : []),
      ...(isSectionEnabled(sections, 'overviewHealthcareRegionReports')
        ? [{
            key: 'overviewHealthcareRegionReports',
            label: 'Region Reports',
            kind: 'overview-subtab' as const,
            overviewSubTab: 'region-reports',
          }]
        : []),
      ...(isSectionEnabled(sections, 'overviewHealthcareServiceReports')
        ? [{
            key: 'overviewHealthcareServiceReports',
            label: 'Service Reports',
            kind: 'overview-subtab' as const,
            overviewSubTab: 'service-reports',
          }]
        : []),
    ];
  }

  const companyReportArgs = {
    companyId: company?.companyId,
    companyName: company?.companyName,
    hubConfig: company?.hubConfig,
    sections,
  };
  const options: OverviewPrintOption[] = [];

  if (sector === '54' && isAssignedCompanyReportEnabled({ reportKey: 'overviewBureauExecutiveScorecard', ...companyReportArgs })) {
    options.push({
      key: 'overviewBureauExecutiveScorecard',
      label: withIsolvedHubReportName('Executive Operational Scorecard'),
      kind: 'dashboard-section',
      sectionKey: 'overviewBureauExecutiveScorecard',
    });
  }
  if (sector === '53') {
    [
      { key: 'realEstateExecutiveDashboard', label: 'Executive Dashboard', overviewSubTab: 're-executive' },
      { key: 'realEstateRegionalReport', label: 'Regional Report', overviewSubTab: 're-regional' },
      { key: 'realEstateDivisionReport', label: 'Division Report', overviewSubTab: 're-division' },
      { key: 'realEstateOfficeReport', label: 'Office Report', overviewSubTab: 're-office' },
    ].forEach((tab) => {
      if (isAssignedCompanyReportEnabled({ reportKey: tab.key, ...companyReportArgs })) {
        options.push({ ...tab, kind: 'overview-subtab' });
      }
    });
  }

  const overviewSubtabs = [
    { key: 'overviewStdCashConversionAnalysis', label: 'Cash Conversion Analysis', overviewSubTab: 'cash-conversion-analysis' },
    { key: 'overviewStdEbitdaPerformance', label: 'EBITDA Performance', overviewSubTab: 'ebitda-performance' },
    { key: 'overviewStdCustomerConcentrationExposure', label: 'Customer Concentration Exposure', overviewSubTab: 'customer-concentration-exposure' },
  ];
  overviewSubtabs.forEach((tab) => {
    if (isSectionEnabled(sections, tab.key)) options.push({ ...tab, kind: 'overview-subtab' });
  });
  if (isAssignedCompanyReportEnabled({ reportKey: 'overviewStdExecutionVelocity', ...companyReportArgs })) {
    options.push({
      key: 'overviewStdExecutionVelocity',
      label: 'Execution Velocity',
      kind: 'overview-subtab',
      overviewSubTab: 'execution-velocity',
    });
  }

  return options;
}
