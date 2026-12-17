'use client';

import React from 'react';

type MfaStatus = {
  id: string;
  name: string | null;
  email: string;
  hasAuthenticator: boolean;
  passkeyCount: number;
  trustedDeviceCount: number;
};

const panelStyle: React.CSSProperties = {
  background: 'white',
  borderRadius: '8px',
  padding: '12px 14px',
  boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
  border: '1px solid #e2e8f0',
};
const fieldStyle: React.CSSProperties = {
  padding: '6px 10px',
  borderRadius: '6px',
  border: '1px solid #cbd5e1',
  fontSize: '13px',
  minWidth: 0,
};
const panelTitleStyle: React.CSSProperties = { fontSize: '14px', fontWeight: 600, color: '#1e293b', margin: 0 };
const panelHintStyle: React.CSSProperties = { fontSize: '11px', color: '#64748b', margin: '2px 0 10px 0' };
const primaryButtonStyle = (disabled: boolean): React.CSSProperties => ({
  padding: '6px 14px',
  background: disabled ? '#94a3b8' : '#10b981',
  color: 'white',
  border: 'none',
  borderRadius: '6px',
  fontSize: '13px',
  fontWeight: 600,
  cursor: disabled ? 'not-allowed' : 'pointer',
  whiteSpace: 'nowrap',
});
const dangerButtonStyle = (disabled: boolean): React.CSSProperties => ({
  ...primaryButtonStyle(disabled),
  background: disabled ? '#94a3b8' : '#dc2626',
});

function describeMethods(status: MfaStatus): string {
  const methods: string[] = [];
  if (status.passkeyCount > 0) methods.push(`${status.passkeyCount} passkey${status.passkeyCount === 1 ? '' : 's'}`);
  if (status.hasAuthenticator) methods.push('authenticator app');
  return methods.length > 0 ? methods.join(' and ') : 'Not set up';
}

export default function MfaResetPanel() {
  const [email, setEmail] = React.useState('');
  const [status, setStatus] = React.useState<MfaStatus | null>(null);
  const [message, setMessage] = React.useState('');
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState<'lookup' | 'reset' | null>(null);

  const lookUp = async () => {
    const trimmed = email.trim();
    if (!trimmed) {
      setError('Enter the user\'s email.');
      return;
    }
    setBusy('lookup');
    setError('');
    setMessage('');
    setStatus(null);
    try {
      const response = await fetch(`/api/siteadmin/mfa-reset?email=${encodeURIComponent(trimmed)}`, { cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.error || 'Failed to look up user');
      setStatus(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to look up user');
    } finally {
      setBusy(null);
    }
  };

  const reset = async () => {
    if (!status) return;
    if (!confirm(`Reset two-factor sign-in for ${status.email}?\n\nTheir passkeys, authenticator app, backup codes, and remembered devices are removed. They set up two-factor sign-in again the next time they log in.`)) {
      return;
    }
    setBusy('reset');
    setError('');
    try {
      const response = await fetch('/api/siteadmin/mfa-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: status.email }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.error || 'Failed to reset MFA');
      setStatus(data.user);
      setMessage(`MFA reset. ${status.email} sets it up again at next login.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reset MFA');
    } finally {
      setBusy(null);
    }
  };

  const nothingToReset = Boolean(status && !status.hasAuthenticator && status.passkeyCount === 0 && status.trustedDeviceCount === 0);

  return (
    <div style={panelStyle}>
      <h2 style={panelTitleStyle}>Reset MFA</h2>
      <p style={panelHintStyle}>For users locked out of two-factor sign-in, such as after losing their phone. They set it up again at their next login.</p>
      <div style={{ display: 'flex', gap: '6px', marginBottom: '6px' }}>
        <input
          type="email"
          placeholder="User email"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            setError('');
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') lookUp();
          }}
          disabled={busy !== null}
          style={{ ...fieldStyle, flex: 1 }}
        />
        <button type="button" onClick={lookUp} disabled={busy !== null} style={primaryButtonStyle(busy !== null)}>
          {busy === 'lookup' ? 'Looking up...' : 'Look Up'}
        </button>
      </div>
      {error && <div style={{ fontSize: '12px', color: '#b91c1c', marginBottom: '6px' }}>{error}</div>}
      {status && (
        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap', fontSize: '12px', color: '#475569' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 600, color: '#1e293b' }}>{status.name || status.email}</div>
            <div>Sign-in methods: {describeMethods(status)}</div>
            <div>Remembered devices: {status.trustedDeviceCount}</div>
          </div>
          <button
            type="button"
            onClick={reset}
            disabled={busy !== null || nothingToReset}
            style={dangerButtonStyle(busy !== null || nothingToReset)}
          >
            {busy === 'reset' ? 'Resetting...' : 'Reset MFA'}
          </button>
        </div>
      )}
      {message && <div style={{ fontSize: '12px', color: '#047857', marginTop: '6px' }}>{message}</div>}
    </div>
  );
}
