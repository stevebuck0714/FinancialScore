'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { ACCOUNTING_SYSTEMS } from '@/lib/constants/company-options';
import { US_STATES } from '@/app/constants';
import { fiscalYearEndLabel } from '@/lib/company/fiscal-year-end';

type Props = {
  companyId: string | null;
};

const CARD: React.CSSProperties = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '16px', boxShadow: '0 1px 3px rgba(15,23,42,.05)' };
const input: React.CSSProperties = { width: '100%', boxSizing: 'border-box', border: '1px solid #cbd5e1', borderRadius: '6px', padding: '6px 8px', fontSize: '12px', color: '#1e293b', background: '#fff' };
const th: React.CSSProperties = { padding: '7px 8px', fontSize: '11px', fontWeight: 700, color: '#475569', background: '#f8fafc', borderBottom: '2px solid #e2e8f0', textAlign: 'left', whiteSpace: 'nowrap' };
const td: React.CSSProperties = { padding: '6px 8px', fontSize: '12px', color: '#1e293b', borderBottom: '1px solid #f1f5f9', verticalAlign: 'top' };
const button: React.CSSProperties = { border: 0, borderRadius: '6px', padding: '7px 11px', color: '#fff', background: '#2751d0', cursor: 'pointer', fontWeight: 600, fontSize: '12px' };

const CONTACT_LABELS: Record<string, string> = {
  PRIMARY_CLIENT: 'Primary client',
  ACCOUNTING_ADMIN: 'Accounting-system administrator',
  BOOKKEEPER_OR_CPA: 'Bookkeeper / CPA',
  BANK_ADMIN: 'Bank / online-banking administrator',
  TRANSACTION_CONTACT: 'Transaction-question contact',
  OTHER: 'Other',
};

const ENGAGEMENT_TYPES = [
  'SBA 7(a) – Business Acquisition',
  'SBA 7(a) – Partial Change of Ownership / Partner Buyout',
  'SBA 7(a) – Refinance',
  'SBA 7(a) – Expansion / Working Capital',
  'SBA 504',
  'Conventional Bank Loan',
  'Buy-Side QoE (non-lender)',
  'Sell-Side QoE',
  'Other',
];

const TRANSACTION_TYPES = [
  'Acquisition',
  'Asset Purchase',
  'Stock / Membership Interest Purchase',
  'Partner Buyout / Change of Ownership',
  'Refinance',
  'Expansion',
  'Working Capital',
  'Equipment Purchase',
  'Real Estate Purchase',
  'Start-up',
  'Recapitalization',
  'Other',
];

const DOCUMENT_STATUSES = ['NOT_REQUESTED', 'REQUESTED', 'RECEIVED', 'FILED', 'REVIEWED', 'NOT_NEEDED'] as const;
const RECEIVED_STATUSES = new Set(['RECEIVED', 'FILED', 'REVIEWED']);
const BANK_STATUSES = ['IDENTIFIED', 'CONNECTION_PLANNED', 'CONNECTED', 'STATEMENTS_REQUESTED', 'COVERAGE_COMPLETE'] as const;
const statusLabel = (value: string) => value.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
const asDate = (value: string | null | undefined) => (value ? value.slice(0, 10) : '');
type Section = 'overview' | 'contacts' | 'banks' | 'documents';
const ACCOUNTING_SYSTEM_ROW = 'accounting-system';
const OVERVIEW_ROW = 'tracker';

const LENDER_FIELDS = ['name', 'address1', 'address2', 'city', 'state', 'zip', 'country', 'website'] as const;
type LenderDraft = Record<(typeof LENDER_FIELDS)[number], string>;
const fieldLabel: React.CSSProperties = { fontSize: '11px', fontWeight: 600, color: '#475569' };

function LenderFields({ initial, submitLabel, disabled, onSubmit, onDraftChange }: {
  initial: Partial<Record<(typeof LENDER_FIELDS)[number], string | null>>;
  submitLabel: string;
  disabled: boolean;
  onSubmit: (draft: LenderDraft) => void | Promise<void>;
  onDraftChange?: (draft: LenderDraft) => void;
}) {
  const [draft, setDraft] = useState<LenderDraft>(() => Object.fromEntries(LENDER_FIELDS.map((field) => [field, initial[field] || ''])) as LenderDraft);
  const updateDraft = (patch: Partial<LenderDraft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    onDraftChange?.(next);
  };
  const field = (key: keyof LenderDraft, label: string) => (
    <label key={key} style={fieldLabel}>
      {label}
      <input value={draft[key]} onChange={(event) => updateDraft({ [key]: event.target.value })} style={{ ...input, marginTop: '4px' }} />
    </label>
  );
  const blocked = disabled || !draft.name.trim();
  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: '8px' }}>
        {field('name', 'Lender name')}
        {field('address1', 'Address line 1')}
        {field('address2', 'Address line 2')}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 140px), 1fr))', gap: '8px', marginTop: '8px', alignItems: 'end' }}>
        {field('city', 'City')}
        <label style={fieldLabel}>
          State
          <select value={draft.state} onChange={(event) => updateDraft({ state: event.target.value })} style={{ ...input, marginTop: '4px', cursor: 'pointer' }}>
            <option value="">State</option>
            {draft.state && !US_STATES.some((state) => state.code === draft.state) && <option value={draft.state}>{draft.state}</option>}
            {US_STATES.filter((state) => state.code !== '').map((state) => (
              <option key={state.code} value={state.code}>{state.code} - {state.name}</option>
            ))}
          </select>
        </label>
        {field('zip', 'ZIP')}
        {field('country', 'Country')}
        {field('website', 'Website')}
        <button type="button" disabled={blocked} onClick={() => void onSubmit(draft)} style={{ ...button, opacity: blocked ? 0.55 : 1 }}>
          {submitLabel}
        </button>
      </div>
    </>
  );
}

export default function QoeEngagementTracker({ companyId }: Props) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(Boolean(companyId));
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [addingLender, setAddingLender] = useState(false);
  const [selectedLenderDraft, setSelectedLenderDraft] = useState<LenderDraft | null>(null);
  const [newCategory, setNewCategory] = useState<string | null>(null);
  const [pending, setPending] = useState<Partial<Record<Section, Record<string, Record<string, unknown>>>>>({});
  const [savedSection, setSavedSection] = useState<Section | null>(null);

  const load = useCallback(async () => {
    if (!companyId) return;
    setLoading(true);
    try {
      const response = await fetch(`/api/qoe-engagement-tracker?companyId=${encodeURIComponent(companyId)}`, { cache: 'no-store' });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || 'Failed to load engagement tracker');
      setData(json);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [companyId]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const run = async (label: string, body: Record<string, unknown>): Promise<boolean> => {
    if (!companyId) return false;
    setSaving(label);
    try {
      const response = await fetch('/api/qoe-engagement-tracker', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyId, ...body }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || 'Failed to save engagement tracker');
      setData(json);
      setError(null);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      setSaving(null);
    }
  };

  const editRow = (section: Section, id: string, patch: Record<string, unknown>) =>
    setPending((current) => ({ ...current, [section]: { ...current[section], [id]: { ...current[section]?.[id], ...patch } } }));
  const pendingValue = (section: Section, row: any, field: string) => {
    const patch = pending[section]?.[row.id];
    return patch && field in patch ? patch[field] : row[field];
  };
  const hasPending = (section: Section) => {
    if (Object.keys(pending[section] || {}).length > 0) return true;
    if (section !== 'overview') return false;
    const lender = data?.tracker?.lender;
    return Boolean(
      lender &&
        selectedLenderDraft &&
        LENDER_FIELDS.some((field) => String(selectedLenderDraft[field] || '') !== String(lender[field] || '')),
    );
  };
  const saveSection = async (section: Section) => {
    const edits = pending[section] || {};
    const currentTracker = data?.tracker;
    if (!currentTracker) return;
    let ok = true;
    for (const [id, patch] of Object.entries(edits)) {
      if (section === 'overview') {
        ok = (await run('overview', { action: 'update-tracker', ...currentTracker, ...patch })) && ok;
      } else if (section === 'contacts') {
        const contact = currentTracker.contacts.find((item: any) => item.id === id);
        if (contact) ok = (await run('contacts', { action: 'update-contact', ...contact, ...patch })) && ok;
      } else if (section === 'banks') {
        const account = currentTracker.bankAccounts.find((item: any) => item.id === id);
        if (account) ok = (await run('banks', { action: 'update-bank-account', ...account, ...patch })) && ok;
      } else if (id === ACCOUNTING_SYSTEM_ROW) {
        ok = (await run('documents', { action: 'update-accounting-system', accountingSystem: patch.accountingSystem })) && ok;
      } else {
        const document = (currentTracker.documentRequirements || []).find((item: any) => item.id === id);
        if (document) ok = (await run('documents', { action: 'update-document-requirement', ...document, ...patch })) && ok;
      }
    }
    if (
      section === 'overview' &&
      currentTracker.lender &&
      selectedLenderDraft &&
      LENDER_FIELDS.some((field) => String(selectedLenderDraft[field] || '') !== String(currentTracker.lender[field] || ''))
    ) {
      ok = (await run('overview', { action: 'update-lender', lenderId: currentTracker.lender.id, ...selectedLenderDraft })) && ok;
    }
    if (!ok) return;
    setPending((current) => ({ ...current, [section]: {} }));
    if (section === 'overview') setSelectedLenderDraft(null);
    setSavedSection(section);
    window.setTimeout(() => setSavedSection((current) => (current === section ? null : current)), 2500);
  };
  const saveButton = (section: Section) => {
    const dirty = hasPending(section);
    const busy = saving === section;
    const label = busy ? 'Saving…' : dirty ? 'Save' : savedSection === section ? 'Saved' : 'Save';
    return (
      <button
        type="button"
        disabled={!dirty || Boolean(saving)}
        onClick={() => void saveSection(section)}
        style={{ ...button, background: savedSection === section && !dirty ? '#15803d' : button.background, opacity: !dirty && savedSection !== section ? 0.55 : 1, cursor: !dirty || saving ? 'default' : 'pointer' }}
      >
        {label}
      </button>
    );
  };

  const tracker = data?.tracker;
  const documents = useMemo(() => tracker?.documentRequirements || [], [tracker?.documentRequirements]);
  const counts = useMemo(() => ({
    required: documents.filter((document: any) => document.required).length,
    reviewed: documents.filter((document: any) => document.required && document.status === 'REVIEWED').length,
    open: documents.filter((document: any) => document.required && !['REVIEWED', 'NOT_NEEDED'].includes(document.status)).length,
  }), [documents]);

  if (!companyId) return <div style={CARD}>Select a company to use the QoE Engagement Tracker.</div>;
  if (loading && !data) return <div style={CARD}>Loading QoE Engagement Tracker…</div>;
  if (!tracker) return <div style={CARD}>{error || 'Unable to load the QoE Engagement Tracker.'}</div>;

  const saveTracker = (patch: Record<string, unknown>) => run('engagement', { action: 'update-tracker', ...tracker, ...patch });
  const overviewRow = { ...tracker, id: OVERVIEW_ROW };
  const overview = (field: string) => pendingValue('overview', overviewRow, field);
  const editOverview = (patch: Record<string, unknown>) => editRow('overview', OVERVIEW_ROW, patch);
  const contactValue = (contact: any, field: string) => pendingValue('contacts', contact, field);
  const editContact = (contact: any, patch: Record<string, unknown>) => editRow('contacts', contact.id, patch);
  const bankValue = (account: any, field: string) => pendingValue('banks', account, field);
  const editBank = (account: any, patch: Record<string, unknown>) => editRow('banks', account.id, patch);
  const documentValue = (document: any, field: string) => pendingValue('documents', document, field);
  const editDocument = (document: any, patch: Record<string, unknown>) => editRow('documents', document.id, patch);
  const accountingSystemValue = String(pending.documents?.[ACCOUNTING_SYSTEM_ROW]?.accountingSystem ?? data.company?.accountingSystem ?? '');
  const documentGroups = Array.from(
    documents.reduce((groups: Map<string, any[]>, document: any) => {
      const category = document.category || 'Other';
      groups.set(category, [...(groups.get(category) || []), document]);
      return groups;
    }, new Map<string, any[]>()),
  ) as Array<[string, any[]]>;
  const deleteButton = (label: string, onClick: () => void) => (
    <button type="button" aria-label={label} title={label} disabled={Boolean(saving)} onClick={onClick} style={{ border: 0, background: 'transparent', color: '#b91c1c', cursor: 'pointer', padding: '4px', lineHeight: 0 }}>
      <Trash2 size={16} />
    </button>
  );
  const sectionHeader = (title: string, description: string | null, section: Section, extra?: React.ReactNode) => (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '10px', flexWrap: 'wrap' }}>
      <div style={{ minWidth: 0 }}>
        <h3 style={{ margin: 0, color: '#1e293b', fontSize: '15px' }}>{title}</h3>
        {description && <div style={{ color: '#64748b', fontSize: '11px', marginTop: '3px' }}>{description}</div>}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
        {hasPending(section) && <span style={{ color: '#b45309', fontSize: '11px', fontWeight: 600 }}>Unsaved changes</span>}
        {extra}
        {saveButton(section)}
      </div>
    </div>
  );

  return (
    <div style={{ display: 'grid', gap: '14px', width: '100%', minWidth: 0, maxWidth: '100%', boxSizing: 'border-box' }}>
      <div style={CARD}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px', flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ margin: 0, color: '#1e293b', fontSize: '20px' }}>QoE Engagement Tracker</h2>
            <p style={{ margin: '6px 0 0', color: '#475569', fontSize: '13px', lineHeight: 1.5 }}>
              Internal Account Manager workspace for intake contacts, bank inventory, required evidence, and follow-up. Documents remain in the Data Room; bank connections and coverage remain in Bank Statements.
            </p>
          </div>
        </div>
        {error && <div style={{ color: '#b91c1c', fontSize: '12px', marginTop: '10px' }}>{error}</div>}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 125px), 1fr))', gap: '8px', marginTop: '14px' }}>
          {[
            ['Required documents', String(counts.required)],
            ['Reviewed', `${counts.reviewed} of ${counts.required}`],
            ['Open document items', String(counts.open)],
            ['Data Room files', String(data.dataRoom?.documentCount || 0)],
            ['Cash Proof', data.cashProof ? (data.cashProof.status === 'LOCKED' ? 'Locked' : statusLabel(data.cashProof.status)) : 'Not started'],
          ].map(([label, value]) => (
            <div key={label} style={{ border: '1px solid #e2e8f0', background: '#f8fafc', borderRadius: '8px', padding: '9px 10px' }}>
              <div style={{ color: '#64748b', fontSize: '10px', fontWeight: 700 }}>{label}</div>
              <div style={{ color: '#1e293b', fontSize: '15px', fontWeight: 700, marginTop: '3px' }}>{value}</div>
            </div>
          ))}
        </div>
      </div>

      <section style={{ ...CARD, display: 'flex', flexDirection: 'column', minWidth: 0, maxWidth: '100%', boxSizing: 'border-box' }}>
        <div style={{ order: -2 }}>{sectionHeader('Engagement Overview', null, 'overview')}</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: '10px', order: 0 }}>
          <label style={{ fontSize: '11px', fontWeight: 600, color: '#475569' }}>
            Engagement type
            <select
              value={overview('engagementType') || ''}
              onChange={(event) => editOverview({ engagementType: event.target.value })}
              style={{ ...input, marginTop: '4px', cursor: 'pointer' }}
            >
              <option value="">Select Engagement Type</option>
              {tracker.engagementType && !ENGAGEMENT_TYPES.includes(tracker.engagementType) && <option value={tracker.engagementType}>{tracker.engagementType}</option>}
              {ENGAGEMENT_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
            </select>
          </label>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: '10px', order: 0, marginTop: '10px' }}>
          {[
            ['Prepared For', 'preparedFor', 'Lender or requesting party'],
            ['Proposed Borrower', 'proposedBorrower', 'Borrower legal entity'],
            ['Transaction Type', 'transactionType', 'Acquisition, refinance, etc.'],
            ['Business Purchase Price', 'businessPurchasePrice', 'e.g., $1,250,000'],
            ['Prepared under', 'preparedUnder', 'Engagement or engagement standard'],
          ].map(([label, key, placeholder]) => (
            <Fragment key={key}>
              <label style={{ fontSize: '11px', fontWeight: 600, color: '#475569' }}>
                {label}
                {key === 'transactionType' ? (
                  <select
                    value={overview(key) || ''}
                    onChange={(event) => editOverview({ [key]: event.target.value })}
                    style={{ ...input, marginTop: '4px', cursor: 'pointer' }}
                  >
                    <option value="">Select Transaction Type</option>
                    {tracker.transactionType && !TRANSACTION_TYPES.includes(tracker.transactionType) && <option value={tracker.transactionType}>{tracker.transactionType}</option>}
                    {TRANSACTION_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                  </select>
                ) : (
                  <input
                    type="text"
                    value={overview(key) || ''}
                    placeholder={placeholder}
                    onChange={(event) => editOverview({ [key]: event.target.value })}
                    style={{ ...input, marginTop: '4px' }}
                  />
                )}
              </label>
              {key === 'preparedFor' && (
                <label style={{ fontSize: '11px', fontWeight: 600, color: '#475569' }}>
                  Subject Business
                  <input
                    type="text"
                    value={data.company?.name || ''}
                    readOnly
                    aria-readonly="true"
                    style={{ ...input, marginTop: '4px', background: '#f8fafc', color: '#475569', cursor: 'default' }}
                  />
                </label>
              )}
            </Fragment>
          ))}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: '10px', order: 0, marginTop: '10px' }}>
          {[
            ['Review period start', 'reviewPeriodStart', 'YYYY-MM'],
            ['Review period end', 'reviewPeriodEnd', 'YYYY-MM'],
            ['Fiscal year end (company profile)', 'fiscalYearEndMonth', ''],
            ['Report due date', 'reportDueDate', ''],
            ['Account Manager', 'accountManagerName', ''],
            ['Corelytics accountant', 'corelyticsAccountant', ''],
            ['Team lead', 'teamLeadName', ''],
            ['Loan officer', 'loanOfficerName', ''],
            ['Buyer / broker', 'buyerOrBrokerName', ''],
          ].map(([label, key, placeholder]) => (
            <label key={key} style={{ fontSize: '11px', fontWeight: 600, color: '#475569' }}>
              {label}
              {key === 'fiscalYearEndMonth' ? (
                <input
                  type="text"
                  value={`${fiscalYearEndLabel(data.company?.fiscalYearEndMonth)}${data.company?.fiscalYearEndMonth ? '' : ' (not set)'}`}
                  readOnly
                  aria-readonly="true"
                  title="Set in the company profile"
                  style={{ ...input, marginTop: '4px', background: '#f8fafc', color: '#475569', cursor: 'default' }}
                />
              ) : key === 'accountManagerName' ? (
                <select
                  value={overview('accountManagerUserId') || ''}
                  onChange={(event) => editOverview({ accountManagerUserId: event.target.value })}
                  style={{ ...input, marginTop: '4px' }}
                >
                  <option value="">Select Account Manager</option>
                  {(data.accountManagers || []).map((manager: any) => (
                    <option key={manager.id} value={manager.id}>{manager.name || manager.email} ({manager.email})</option>
                  ))}
                </select>
              ) : (
                <input
                  type={key === 'reportDueDate' ? 'date' : key === 'reviewPeriodStart' || key === 'reviewPeriodEnd' ? 'month' : 'text'}
                  value={key === 'reportDueDate' ? asDate(overview(key)) : overview(key) ?? ''}
                  placeholder={placeholder}
                  onChange={(event) => editOverview({ [key]: event.target.value })}
                  style={{ ...input, marginTop: '4px' }}
                />
              )}
            </label>
          ))}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: '10px', order: 0, marginTop: '10px' }}>
          <label style={{ fontSize: '11px', fontWeight: 600, color: '#475569' }}>
            Engagement letter date
            <input
              type="date"
              value={asDate(overview('engagementLetterDate'))}
              onChange={(event) => editOverview({ engagementLetterDate: event.target.value })}
              style={{ ...input, marginTop: '4px' }}
            />
          </label>
          <label style={{ fontSize: '11px', fontWeight: 600, color: '#475569' }}>
            SBA loan number
            <input
              type="text"
              value={overview('sbaLoanNumber') || ''}
              onChange={(event) => editOverview({ sbaLoanNumber: event.target.value })}
              style={{ ...input, marginTop: '4px' }}
            />
          </label>
          <label style={{ fontSize: '11px', fontWeight: 600, color: '#475569' }}>
            Complete seller documents received
            <span style={{ display: 'flex', alignItems: 'center', gap: '7px', marginTop: '8px', fontWeight: 400, color: '#1e293b' }}>
              <input
                type="checkbox"
                checked={Boolean(overview('sellerDocumentsComplete'))}
                onChange={(event) => editOverview({ sellerDocumentsComplete: event.target.checked })}
              />
              Yes
            </span>
          </label>
          {[
            ['Modules engaged', 'modulesEngaged', 'e.g., QoE, Cash Proof'],
            ['Engagement partner', 'engagementPartner', 'Name'],
          ].map(([label, key, placeholder]) => (
            <label key={key} style={{ fontSize: '11px', fontWeight: 600, color: '#475569' }}>
              {label}
              <input
                type="text"
                value={overview(key) || ''}
                placeholder={placeholder}
                onChange={(event) => editOverview({ [key]: event.target.value })}
                style={{ ...input, marginTop: '4px' }}
              />
            </label>
          ))}
        </div>
        <div style={{ order: -1, marginBottom: '14px', paddingBottom: '12px', borderBottom: '1px solid #e2e8f0' }}>
          <div style={{ display: 'flex', alignItems: 'end', gap: '8px', flexWrap: 'wrap' }}>
            <label style={{ width: '25%', minWidth: 220, fontSize: '11px', fontWeight: 600, color: '#475569' }}>
              Lender
              <select value={tracker.lenderId || ''} onChange={(event) => { setAddingLender(false); setSelectedLenderDraft(null); void saveTracker({ lenderId: event.target.value }); }} style={{ ...input, marginTop: '4px' }}>
                <option value="">Select Lender</option>
                {(data.lenders || []).map((lender: any) => <option key={lender.id} value={lender.id}>{lender.name}</option>)}
              </select>
            </label>
            {!tracker.lender && <button type="button" style={button} onClick={() => setAddingLender((open) => !open)}>{addingLender ? 'Cancel' : 'Add Lender'}</button>}
          </div>
          {tracker.lender && (
            <div style={{ marginTop: '10px', padding: '12px', borderRadius: '8px', background: '#eff6ff', border: '1px solid #dbeafe' }}>
              <div style={{ fontSize: '12px', fontWeight: 700, color: '#1d4ed8', marginBottom: '8px' }}>Selected Lender</div>
              <LenderFields
                key={`${tracker.lender.id}-${tracker.lender.updatedAt}`}
                initial={tracker.lender}
                submitLabel="Save"
                disabled={Boolean(saving)}
                onDraftChange={setSelectedLenderDraft}
                onSubmit={async (draft) => {
                  if (await run('update-lender', { action: 'update-lender', lenderId: tracker.lender.id, ...draft })) {
                    setSelectedLenderDraft(null);
                  }
                }}
              />
            </div>
          )}
          {addingLender && !tracker.lender && (
            <div style={{ marginTop: '10px', padding: '12px', borderRadius: '8px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '12px', fontWeight: 700, color: '#1e293b', marginBottom: '8px' }}>Add Lender to the Corelytics Directory</div>
              <LenderFields
                initial={{ country: 'United States' }}
                submitLabel="Add and Select Lender"
                disabled={Boolean(saving)}
                onSubmit={async (draft) => {
                  if (await run('create-lender', { action: 'create-lender', ...draft })) {
                    setAddingLender(false);
                  }
                }}
              />
            </div>
          )}
        </div>
      </section>

      <section style={{ ...CARD, minWidth: 0, maxWidth: '100%', boxSizing: 'border-box' }}>
        {sectionHeader('Client and Bank Contacts', 'Capture the people who can authorize access and explain accounting or cash activity.', 'contacts', <button type="button" style={button} disabled={Boolean(saving)} onClick={() => void run('new-contact', { action: 'create-contact' })}>Add contact</button>)}
        <div style={{ overflowX: 'auto', maxWidth: '100%' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{['Contact type', 'Name', 'Role', 'Email', 'Phone', 'Preferred contact', 'Notes', ''].map((label) => <th key={label} style={th}>{label}</th>)}</tr></thead>
            <tbody>
              {tracker.contacts.map((contact: any) => (
                <tr key={contact.id}>
                  <td style={td}><select value={contactValue(contact, 'contactType')} onChange={(event) => editContact(contact, { contactType: event.target.value })} style={input}>{Object.entries(CONTACT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></td>
                  {(['name', 'role', 'email', 'phone', 'preferredContactMethod'] as const).map((field) => <td key={field} style={td}><input value={contactValue(contact, field) || ''} onChange={(event) => editContact(contact, { [field]: event.target.value })} style={input} /></td>)}
                  <td style={td}><textarea value={contactValue(contact, 'notes') || ''} onChange={(event) => editContact(contact, { notes: event.target.value })} rows={2} style={{ ...input, resize: 'vertical', minWidth: 180 }} /></td>
                  <td style={{ ...td, textAlign: 'center' }}>{deleteButton('Delete contact', () => void run(`delete-contact-${contact.id}`, { action: 'delete-contact', id: contact.id }))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section style={{ ...CARD, minWidth: 0, maxWidth: '100%', boxSizing: 'border-box' }}>
        {sectionHeader('Bank Account Inventory', 'Intro-call inventory only. Connect banks and resolve statement coverage in Bank Statements.', 'banks', <button type="button" style={button} disabled={Boolean(saving)} onClick={() => void run('new-bank-account', { action: 'create-bank-account' })}>Add bank account</button>)}
        <div style={{ overflowX: 'auto', maxWidth: '100%' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{['Institution', 'Account / type', 'Last 4', 'Legal entity', 'Purpose', 'Customer receipts?', 'Statements needed?', 'Needed from / through', 'Bank contact', 'Status', 'Notes', ''].map((label) => <th key={label} style={th}>{label}</th>)}</tr></thead>
            <tbody>
              {tracker.bankAccounts.length === 0 && <tr><td colSpan={12} style={{ ...td, color: '#64748b' }}>Add every operating, savings, payroll, merchant-settlement, trust/escrow, credit-card settlement, and recently closed business account identified during intake.</td></tr>}
              {tracker.bankAccounts.map((account: any) => (
                <tr key={account.id}>
                  <td style={td}><input value={bankValue(account, 'institution') || ''} onChange={(event) => editBank(account, { institution: event.target.value })} style={input} /></td>
                  <td style={td}><input value={String(bankValue(account, 'nameAndType') ?? [account.accountName, account.accountType].filter(Boolean).join(' / '))} placeholder="Name / type" onChange={(event) => { const [accountName = '', accountType = ''] = event.target.value.split('/').map((value) => value.trim()); editBank(account, { nameAndType: event.target.value, accountName, accountType }); }} style={input} /></td>
                  <td style={td}><input value={bankValue(account, 'last4') || ''} maxLength={4} onChange={(event) => editBank(account, { last4: event.target.value })} style={{ ...input, width: 70 }} /></td>
                  <td style={td}><input value={bankValue(account, 'legalEntity') || ''} onChange={(event) => editBank(account, { legalEntity: event.target.value })} style={input} /></td>
                  <td style={td}><input value={bankValue(account, 'purpose') || ''} placeholder="Operating, payroll…" onChange={(event) => editBank(account, { purpose: event.target.value })} style={input} /></td>
                  <td style={{ ...td, textAlign: 'center' }}><input type="checkbox" checked={Boolean(bankValue(account, 'receivesCustomerPayments'))} onChange={(event) => editBank(account, { receivesCustomerPayments: event.target.checked })} /></td>
                  <td style={{ ...td, textAlign: 'center' }}><input type="checkbox" checked={Boolean(bankValue(account, 'statementsNeeded'))} onChange={(event) => editBank(account, { statementsNeeded: event.target.checked })} /></td>
                  <td style={td}><div style={{ display: 'flex', gap: 4 }}><input value={bankValue(account, 'statementsFromMonth') || ''} placeholder="YYYY-MM" onChange={(event) => editBank(account, { statementsFromMonth: event.target.value })} style={{ ...input, minWidth: 76 }} /><input value={bankValue(account, 'statementsThroughMonth') || ''} placeholder="YYYY-MM" onChange={(event) => editBank(account, { statementsThroughMonth: event.target.value })} style={{ ...input, minWidth: 76 }} /></div></td>
                  <td style={td}><input value={bankValue(account, 'bankContactName') || ''} onChange={(event) => editBank(account, { bankContactName: event.target.value })} style={input} /></td>
                  <td style={td}><select value={bankValue(account, 'status')} onChange={(event) => editBank(account, { status: event.target.value })} style={input}>{BANK_STATUSES.map((status) => <option key={status} value={status}>{statusLabel(status)}</option>)}</select></td>
                  <td style={td}><textarea value={bankValue(account, 'notes') || ''} onChange={(event) => editBank(account, { notes: event.target.value })} rows={2} style={{ ...input, resize: 'vertical', minWidth: 160 }} /></td>
                  <td style={{ ...td, textAlign: 'center' }}>{deleteButton('Delete bank account', () => void run(`delete-bank-${account.id}`, { action: 'delete-bank-account', id: account.id }))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section style={{ ...CARD, minWidth: 0, maxWidth: '100%', boxSizing: 'border-box' }}>
        {sectionHeader(
          'Required Documents and Follow-Up',
          'The standard QoE request is preloaded. “Filed” means in the Data Room; “Reviewed” requires staff confirmation.',
          'documents',
          <>
            <label style={{ ...fieldLabel, display: 'flex', alignItems: 'center', gap: '6px' }}>
              Accounting system
              <select value={accountingSystemValue} onChange={(event) => editRow('documents', ACCOUNTING_SYSTEM_ROW, { accountingSystem: event.target.value })} style={{ ...input, width: 180 }}>
                {ACCOUNTING_SYSTEMS.map((system) => <option key={system.value} value={system.value}>{system.label}</option>)}
              </select>
            </label>
            {newCategory === null ? (
              <button type="button" style={button} disabled={Boolean(saving)} onClick={() => setNewCategory('')}>Add category</button>
            ) : (
              <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <input autoFocus value={newCategory} placeholder="Category name" aria-label="New category name" onChange={(event) => setNewCategory(event.target.value)} style={{ ...input, width: 180 }} />
                <button
                  type="button"
                  style={{ ...button, opacity: newCategory.trim() ? 1 : 0.55 }}
                  disabled={Boolean(saving) || !newCategory.trim()}
                  onClick={async () => {
                    if (await run('new-document', { action: 'create-document-requirement', category: newCategory.trim() })) setNewCategory(null);
                  }}
                >
                  Add
                </button>
                <button type="button" onClick={() => setNewCategory(null)} style={{ ...button, background: '#fff', color: '#475569', border: '1px solid #cbd5e1' }}>Cancel</button>
              </span>
            )}
          </>,
        )}
        <div style={{ overflowX: 'auto', maxWidth: '100%' }}>
          <table style={{ width: 'auto', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
            <colgroup>
              <col style={{ width: 44 }} />
              <col style={{ width: 280 }} />
              <col style={{ width: 170 }} />
              <col style={{ width: 170 }} />
              <col style={{ width: 150 }} />
              <col style={{ width: 150 }} />
              <col style={{ width: 130 }} />
              <col style={{ width: 130 }} />
              <col style={{ width: 36 }} />
            </colgroup>
            <thead><tr>{['Req.', 'Document', 'Source', 'Location', 'Status', 'Owner', 'Requested', 'Received', ''].map((label) => <th key={label} style={th}>{label}</th>)}</tr></thead>
            <tbody>
              {documentGroups.map(([category, rows]) => (
                <Fragment key={category}>
                  <tr>
                    <td colSpan={9} style={{ ...td, background: '#f1f5f9', fontWeight: 700, color: '#334155', padding: '5px 8px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                        {category}
                        <button
                          type="button"
                          disabled={Boolean(saving)}
                          onClick={() => void run('new-document', { action: 'create-document-requirement', category })}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', border: '1px solid #cbd5e1', borderRadius: '6px', background: '#fff', color: '#2751d0', padding: '3px 8px', fontSize: '11px', fontWeight: 600, cursor: 'pointer' }}
                        >
                          <Plus size={12} /> Add requirement
                        </button>
                      </div>
                    </td>
                  </tr>
                  {rows.map((document: any) => {
                    const received = RECEIVED_STATUSES.has(String(documentValue(document, 'status')));
                    const cell = received ? { ...td, background: '#f0fdf4' } : td;
                    const field = received ? { ...input, background: '#dcfce7', borderColor: '#86efac' } : input;
                    return (
                    <tr key={document.id}>
                      <td style={{ ...cell, textAlign: 'center' }}><input type="checkbox" aria-label="Required" checked={Boolean(documentValue(document, 'required'))} onChange={(event) => editDocument(document, { required: event.target.checked })} /></td>
                      <td style={cell}><input value={documentValue(document, 'requirement') || ''} aria-label="Document" title={documentValue(document, 'requirement') || ''} onChange={(event) => editDocument(document, { requirement: event.target.value })} style={field} /></td>
                      <td style={cell}><input value={documentValue(document, 'source') || ''} aria-label="Source" placeholder="Source of the document" onChange={(event) => editDocument(document, { source: event.target.value })} style={field} /></td>
                      <td style={cell}><input value={documentValue(document, 'location') || ''} aria-label="Location" placeholder="Where the records are" onChange={(event) => editDocument(document, { location: event.target.value })} style={field} /></td>
                      <td style={cell}><select value={documentValue(document, 'status')} aria-label="Status" onChange={(event) => editDocument(document, { status: event.target.value })} style={received ? { ...field, color: '#166534', fontWeight: 600 } : field}>{DOCUMENT_STATUSES.map((status) => <option key={status} value={status}>{statusLabel(status)}</option>)}</select></td>
                      <td style={cell}><input value={documentValue(document, 'owner') || ''} aria-label="Owner" onChange={(event) => editDocument(document, { owner: event.target.value })} style={field} /></td>
                      {(['requestedDate', 'receivedDate'] as const).map((key) => <td key={key} style={cell}><input type="date" aria-label={key === 'requestedDate' ? 'Requested' : 'Received'} value={asDate(documentValue(document, key))} onChange={(event) => editDocument(document, { [key]: event.target.value })} style={field} /></td>)}
                      <td style={{ ...cell, textAlign: 'center' }}>{deleteButton('Delete document requirement', () => void run(`delete-document-${document.id}`, { action: 'delete-document-requirement', id: document.id }))}</td>
                    </tr>
                    );
                  })}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
