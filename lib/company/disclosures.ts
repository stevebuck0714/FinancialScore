export type DisclosureStatus = 'NONE' | 'YES';
export type DisclosureValue = string | { status?: string; notes?: string };

export const DISCLOSURE_ITEMS: Array<{ key: string; label: string }> = [
  { key: 'bankruptcies', label: 'Bankruptcies' },
  { key: 'liens', label: 'Liens or Judgements (business, equipment)' },
  { key: 'contracts', label: 'Material Contract Covenants (e.g. on loans)' },
  { key: 'lawsuits', label: 'Lawsuits (as plaintiff a/o defendant)' },
  { key: 'mostFavoredNation', label: 'Most Favored Nation on contracts' },
  { key: 'equityControl', label: 'Equity Control (who/how many needed)' },
  { key: 'rightOfFirstRefusal', label: 'Right of First Refusal on sale' },
  { key: 'shareholderProtections', label: 'Shareholder Protections (i.e. blocking/approvals)' },
  { key: 'changeInControl', label: 'Change-in-Control triggers (i.e. with customers and/or suppliers)' },
  { key: 'regulatoryApprovals', label: 'Regulatory Approvals (local/State/Federal)' },
  { key: 'auditedFinancials', label: 'Audited Financial Statements' },
];

/** Older profiles stored a bare string; any text other than "none"/"no" means a disclosure with that text as its notes. */
export function normalizeDisclosureValue(raw: DisclosureValue | undefined): { status: DisclosureStatus; notes: string } {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return {
      status: String(raw.status || '').trim().toUpperCase() === 'YES' ? 'YES' : 'NONE',
      notes: typeof raw.notes === 'string' ? raw.notes : '',
    };
  }

  const value = typeof raw === 'string' ? raw.trim() : '';
  const normalized = value.toUpperCase();
  if (!value || normalized === 'NONE' || normalized === 'NO') {
    return { status: 'NONE', notes: '' };
  }
  if (normalized === 'YES') {
    return { status: 'YES', notes: '' };
  }
  return { status: 'YES', notes: value };
}
