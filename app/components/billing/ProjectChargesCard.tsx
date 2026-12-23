'use client';

import React, { useEffect, useState } from 'react';
import { formatEstDateLabel } from '@/lib/time/eastern';
import { PROJECT_CHARGE_STATUS_LABELS, type ProjectChargeStatus } from '@/lib/billing/project-charges';

type ProjectCharge = {
  id: string;
  projectName: string;
  description: string | null;
  amount: number;
  dueDate: string | null;
  status: ProjectChargeStatus;
  paidAt: string | null;
  cardLast4: string | null;
  cardType: string | null;
};

const colors = { background: '#ecfdf5', border: '#a7f3d0', heading: '#065f46' };
const field = { width: '100%', padding: '6px 8px', border: '1px solid #cbd5e1', borderRadius: '4px', fontSize: '13px' };
const fieldLabel = { fontSize: '12px', color: '#64748b', display: 'block', marginBottom: '3px' } as const;
const smallButton = (background: string) => ({ padding: '6px 12px', background, color: 'white', border: 'none', borderRadius: '4px', fontSize: '12px', fontWeight: '700', cursor: 'pointer' } as const);
const statusColors: Record<ProjectChargeStatus, string> = { UNPAID: '#92400e', PROCESSING: '#1d4ed8', PAID: '#065f46', VOID: '#64748b' };
const emptyDraft = { projectName: '', description: '', amount: '', dueDate: '' };

export async function fetchProjectCharges(companyId: string): Promise<ProjectCharge[]> {
  const response = await fetch(`/api/project-charges?companyId=${encodeURIComponent(companyId)}`, { cache: 'no-store' }).catch(() => null);
  const data = response?.ok ? await response.json().catch(() => null) : null;
  return Array.isArray(data?.charges) ? data.charges : [];
}

/** Site Admin: one-time project charges the company pays by card on its Payments tab. */
export default function ProjectChargesCard({ companyId, headingTag = 'h6' }: { companyId: string; headingTag?: 'h4' | 'h6' }) {
  const HeadingTag = headingTag;
  const [charges, setCharges] = useState<ProjectCharge[]>([]);
  const [draft, setDraft] = useState<typeof emptyDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetchProjectCharges(companyId).then((next) => {
      if (!cancelled) setCharges(next);
    });
    return () => {
      cancelled = true;
    };
  }, [companyId, reloadKey]);

  const send = async (method: 'POST' | 'PATCH', body: Record<string, unknown>) => {
    setSaving(true);
    try {
      const response = await fetch('/api/project-charges', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) {
        alert(result.error || 'Failed to save project charge.');
        return false;
      }
      setReloadKey((key) => key + 1);
      return true;
    } finally {
      setSaving(false);
    }
  };

  const create = async () => {
    if (!draft) return;
    if (await send('POST', { companyId, ...draft, amount: Number(draft.amount) })) setDraft(null);
  };

  const voidCharge = async (charge: ProjectCharge) => {
    if (!confirm(`Void "${charge.projectName}" for $${charge.amount.toFixed(2)}? The company will no longer be able to pay it.`)) return;
    await send('PATCH', { id: charge.id, action: 'void' });
  };

  return (
    <div style={{ padding: '10px', background: colors.background, borderRadius: '6px', border: `1px solid ${colors.border}` }}>
      <div style={{ display: 'grid', gridTemplateColumns: '150px minmax(0, 1fr) auto', alignItems: 'center', gap: '10px' }}>
        <HeadingTag style={{ fontSize: '14px', fontWeight: '700', color: colors.heading, margin: 0 }}>Project Charges</HeadingTag>
        <div style={{ fontSize: '11px', color: '#475569' }}>
          {charges.filter((charge) => charge.status === 'UNPAID').length} unpaid · paid by card on the company&apos;s Payments tab
        </div>
        {!draft && <button onClick={() => setDraft(emptyDraft)} style={smallButton('#2563eb')}>Add Project Charge</button>}
      </div>

      {draft && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px', marginTop: '10px' }}>
          <div style={{ gridColumn: 'span 2' }}>
            <label style={fieldLabel}>Project Name</label>
            <input type="text" value={draft.projectName} onChange={(e) => setDraft({ ...draft, projectName: e.target.value })} style={field} />
          </div>
          <div>
            <label style={fieldLabel}>Amount ($)</label>
            <input type="number" min="0" step="0.01" value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: e.target.value })} style={field} />
          </div>
          <div>
            <label style={fieldLabel}>Due Date</label>
            <input type="date" value={draft.dueDate} onChange={(e) => setDraft({ ...draft, dueDate: e.target.value })} style={field} />
          </div>
          <div style={{ gridColumn: 'span 4' }}>
            <label style={fieldLabel}>Description</label>
            <textarea value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} rows={2} placeholder="Shown to the company on the payment screen" style={{ ...field, resize: 'vertical' }} />
          </div>
          <div style={{ gridColumn: 'span 4', display: 'flex', gap: '8px' }}>
            <button onClick={create} disabled={saving} style={{ ...smallButton('#10b981'), cursor: saving ? 'not-allowed' : 'pointer' }}>{saving ? 'Saving...' : 'Save'}</button>
            <button onClick={() => setDraft(null)} disabled={saving} style={smallButton('#94a3b8')}>Cancel</button>
          </div>
        </div>
      )}

      {charges.length > 0 && (
        <div style={{ marginTop: '10px', display: 'grid', gap: '6px' }}>
          {charges.map((charge) => (
            <div key={charge.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto auto', alignItems: 'center', gap: '10px', padding: '8px', background: 'white', borderRadius: '4px', border: '1px solid #e2e8f0', fontSize: '12px', color: '#475569' }}>
              <div>
                <div style={{ fontWeight: '700', color: '#1e293b' }}>{charge.projectName} — ${charge.amount.toFixed(2)}</div>
                <div>
                  {charge.status === 'PAID'
                    ? `Paid ${formatEstDateLabel(charge.paidAt)}${charge.cardLast4 ? ` · ${charge.cardType || 'Card'} ending in ${charge.cardLast4}` : ''}`
                    : charge.dueDate ? `Due ${formatEstDateLabel(charge.dueDate)}` : 'No due date'}
                </div>
              </div>
              <span style={{ fontWeight: '700', color: statusColors[charge.status] }}>{PROJECT_CHARGE_STATUS_LABELS[charge.status] || charge.status}</span>
              {charge.status === 'UNPAID' ? (
                <button onClick={() => voidCharge(charge)} disabled={saving} style={smallButton('#dc2626')}>Void</button>
              ) : <span />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
