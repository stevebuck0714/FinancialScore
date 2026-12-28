'use client';

import React, { useEffect, useState } from 'react';
import { CreditCard, Lock, MapPin } from 'lucide-react';
import { formatEstDateLabel } from '@/lib/time/eastern';
import { fetchProjectCharges } from './ProjectChargesCard';

type ProjectCharge = Awaited<ReturnType<typeof fetchProjectCharges>>[number];

const money = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const card = { background: 'white', borderRadius: '12px', padding: '20px', marginBottom: '20px', boxShadow: '0 2px 8px rgba(0,0,0,0.06)' };
const label = { display: 'block', fontSize: '13px', fontWeight: '500', color: '#475569', marginBottom: '6px' } as const;
const input = { width: '100%', padding: '10px 12px', borderRadius: '8px', background: 'white', border: '1px solid #cbd5e1', fontSize: '14px', outline: 'none' } as const;
const section = { background: '#f8fafc', borderRadius: '12px', padding: '20px', marginBottom: '20px', border: '1px solid #e2e8f0' };
const sectionHeading = { fontSize: '16px', fontWeight: '600', color: '#1e293b', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px' } as const;

/** Project charges a site admin created for the company, payable by card. Renders nothing when there are none. */
export default function ProjectPaymentsCard({ companyId }: { companyId: string | null | undefined }) {
  const [charges, setCharges] = useState<ProjectCharge[]>([]);
  const [paying, setPaying] = useState<ProjectCharge | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!companyId) return;
    let cancelled = false;
    fetchProjectCharges(companyId).then((next) => {
      if (!cancelled) setCharges(next);
    });
    return () => {
      cancelled = true;
    };
  }, [companyId, reloadKey]);

  if (!companyId || charges.length === 0) return null;
  const open = charges.filter((charge) => charge.status === 'UNPAID' || charge.status === 'PROCESSING');
  const paid = charges.filter((charge) => charge.status === 'PAID');

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!paying) return;
    const form = new FormData(event.currentTarget);
    setSubmitting(true);
    setError('');
    try {
      const response = await fetch('/api/payments/project', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chargeId: paying.id,
          cardNumber: form.get('cardNumber'),
          cardholderName: form.get('cardholderName'),
          expirationMonth: form.get('expMonth'),
          expirationYear: form.get('expYear'),
          cvv: form.get('cvv'),
          billingAddress: { street: form.get('street'), city: form.get('city'), state: form.get('state'), zip: form.get('zip') },
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) {
        setError(result.message ? `${result.error}: ${result.message}` : result.error || 'Payment failed. Please try again.');
        return;
      }
      setPaying(null);
      setReloadKey((key) => key + 1);
      alert(`Payment successful.\n\nTransaction ID: ${result.transactionId || 'n/a'}`);
    } catch {
      setError('An error occurred while processing your payment. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <div style={{ ...card, maxWidth: '640px' }}>
        <h3 style={{ fontSize: '18px', fontWeight: '600', color: '#1e293b', margin: '0 0 16px' }}>Project Payments</h3>
        {open.map((charge) => (
          <div key={charge.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '16px', padding: '14px', border: '2px solid #e2e8f0', borderRadius: '8px', background: '#fafafa', marginBottom: '12px' }}>
            <div>
              <div style={{ fontSize: '14px', fontWeight: '600', color: '#1e293b' }}>{charge.projectName}</div>
              {charge.description && <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>{charge.description}</div>}
              {charge.dueDate && <div style={{ fontSize: '11px', color: '#94a3b8', marginTop: '4px' }}>Due {formatEstDateLabel(charge.dueDate)}</div>}
            </div>
            <div style={{ textAlign: 'right', flexShrink: 0 }}>
              <div style={{ fontSize: '20px', fontWeight: '700', color: '#667eea', marginBottom: '6px' }}>{money(charge.amount)}</div>
              {charge.status === 'PROCESSING' ? (
                <span style={{ fontSize: '12px', fontWeight: '600', color: '#92400e' }}>Payment processing</span>
              ) : (
                <button
                  onClick={() => { setError(''); setPaying(charge); }}
                  style={{ padding: '8px 14px', background: '#10b981', color: 'white', border: 'none', borderRadius: '8px', fontSize: '13px', fontWeight: '600', cursor: 'pointer' }}
                >
                  💳 Pay by Card
                </button>
              )}
            </div>
          </div>
        ))}
        {paid.map((charge) => (
          <div key={charge.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 0', borderBottom: '1px solid #e2e8f0' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <span style={{ fontSize: '18px' }}>✅</span>
              <div>
                <p style={{ fontSize: '13px', fontWeight: '500', color: '#1e293b', margin: 0 }}>{charge.projectName}</p>
                <p style={{ fontSize: '11px', color: '#64748b', margin: 0 }}>
                  Paid {formatEstDateLabel(charge.paidAt)}{charge.cardLast4 ? ` · ${charge.cardType || 'Card'} ending in ${charge.cardLast4}` : ''}
                </p>
              </div>
            </div>
            <p style={{ fontSize: '13px', fontWeight: '600', color: '#1e293b', margin: 0 }}>{money(charge.amount)}</p>
          </div>
        ))}
      </div>

      {paying && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999 }}>
          <div style={{ background: 'white', borderRadius: '12px', padding: '32px', maxWidth: '600px', width: '90%', maxHeight: 'calc(90vh / var(--app-scale, 1))', overflow: 'auto', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.1), 0 10px 10px -5px rgba(0,0,0,0.04)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px' }}>
              <h2 style={{ fontSize: '24px', fontWeight: '700', color: '#1e293b', margin: 0 }}>Pay for Project</h2>
              <button onClick={() => setPaying(null)} disabled={submitting} style={{ background: 'none', border: 'none', fontSize: '24px', cursor: 'pointer', color: '#64748b', padding: 0, lineHeight: '1' }}>×</button>
            </div>

            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '16px', marginBottom: '24px' }}>
              <div style={{ fontSize: '14px', fontWeight: '700', color: '#334155', marginBottom: '10px' }}>Order Summary</div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <div style={{ fontSize: '13px', fontWeight: '700', color: '#1e293b' }}>{paying.projectName}</div>
                  <div style={{ fontSize: '12px', color: '#64748b' }}>{paying.description || 'One-time project payment'}</div>
                </div>
                <div style={{ fontSize: '18px', fontWeight: '800', color: '#10b981' }}>{money(paying.amount)}</div>
              </div>
            </div>

            <h3 style={{ fontSize: '16px', fontWeight: '600', color: '#475569', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <CreditCard size={16} />
              Payment Information
            </h3>
            <form onSubmit={submit}>
              <div style={section}>
                <h4 style={sectionHeading}>💳 Card Details</h4>
                <div style={{ marginBottom: '12px' }}>
                  <label style={label}>Card Number</label>
                  <input type="text" name="cardNumber" autoComplete="cc-number" placeholder="1234 5678 9012 3456" maxLength={19} required style={input} />
                </div>
                <div style={{ marginBottom: '12px' }}>
                  <label style={label}>Cardholder Name</label>
                  <input type="text" name="cardholderName" autoComplete="cc-name" placeholder="John Doe" required style={input} />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px' }}>
                  <div>
                    <label style={label}>Exp Month</label>
                    <select name="expMonth" autoComplete="cc-exp-month" required style={input}>
                      <option value="">MM</option>
                      {Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0')).map((month) => <option key={month} value={month}>{month}</option>)}
                    </select>
                  </div>
                  <div>
                    <label style={label}>Exp Year</label>
                    <select name="expYear" autoComplete="cc-exp-year" required style={input}>
                      <option value="">YYYY</option>
                      {Array.from({ length: 15 }, (_, i) => new Date().getFullYear() + i).map((year) => <option key={year} value={year}>{year}</option>)}
                    </select>
                  </div>
                  <div>
                    <label style={label}>CVV</label>
                    <input type="text" name="cvv" autoComplete="cc-csc" placeholder="123" maxLength={4} required style={input} />
                  </div>
                </div>
              </div>

              <div style={section}>
                <h4 style={sectionHeading}><MapPin size={16} /> Billing Address</h4>
                <div style={{ marginBottom: '12px' }}>
                  <label style={label}>Street Address</label>
                  <input type="text" name="street" autoComplete="billing street-address" placeholder="123 Main St" required style={input} />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px' }}>
                  <div>
                    <label style={label}>City</label>
                    <input type="text" name="city" autoComplete="billing address-level2" placeholder="City" required style={input} />
                  </div>
                  <div>
                    <label style={label}>State</label>
                    <input type="text" name="state" autoComplete="billing address-level1" placeholder="CA" maxLength={2} required style={input} />
                  </div>
                  <div>
                    <label style={label}>ZIP Code</label>
                    <input type="text" name="zip" autoComplete="billing postal-code" placeholder="12345" maxLength={10} required style={input} />
                  </div>
                </div>
              </div>

              <div style={{ background: '#eff6ff', border: '2px solid #3b82f6', borderRadius: '12px', padding: '16px', marginBottom: '20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '16px', fontWeight: '600', color: '#1e293b' }}>Due Today:</span>
                <span style={{ fontSize: '28px', fontWeight: '700', color: '#2563eb' }}>{money(paying.amount)}</span>
              </div>

              {error && <div style={{ background: '#fee2e2', border: '1px solid #fca5a5', borderRadius: '8px', padding: '12px', marginBottom: '16px', fontSize: '13px', color: '#991b1b' }}>{error}</div>}

              <div style={{ display: 'flex', gap: '12px' }}>
                <button type="button" onClick={() => setPaying(null)} disabled={submitting} style={{ flex: 1, padding: '12px 24px', background: 'white', color: '#64748b', border: '1px solid #cbd5e1', borderRadius: '8px', fontSize: '14px', fontWeight: '600', cursor: 'pointer' }}>
                  Cancel
                </button>
                <button type="submit" disabled={submitting} style={{ flex: 1.5, padding: '12px 32px', background: submitting ? '#6ee7b7' : '#10b981', color: 'white', border: 'none', borderRadius: '8px', fontSize: '14px', fontWeight: '600', cursor: submitting ? 'not-allowed' : 'pointer', boxShadow: '0 4px 6px rgba(16, 185, 129, 0.3)' }}>
                  {submitting ? 'Processing...' : `💳 Pay ${money(paying.amount)}`}
                </button>
              </div>
            </form>

            <div style={{ marginTop: '16px', padding: '12px', background: '#f0fdf4', borderRadius: '8px', border: '1px solid #86efac', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Lock size={16} color="#059669" />
              <span style={{ fontSize: '12px', fontWeight: '500', color: '#059669' }}>Secured by USAePay - Your payment information is encrypted</span>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
