'use client';

import React, { useRef, useState } from 'react';

const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

interface ConsultantLogoUploadProps {
  consultant: {
    id: string;
    companyName?: string | null;
    fullName?: string | null;
    logoUrl?: string | null;
  };
  onUpdated: (consultantId: string, logoUrl: string | null) => void;
}

export default function ConsultantLogoUpload({ consultant, onUpdated }: ConsultantLogoUploadProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const logoUrl = String(consultant.logoUrl || '').trim();
  const endpoint = `/api/consultants/${encodeURIComponent(consultant.id)}/logo`;

  const uploadLogo = async (file: File) => {
    setError('');
    if (!ACCEPTED_TYPES.includes(file.type)) {
      setError('Use a PNG, JPG, WebP, or GIF image.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setError('Logo files must be 2 MB or smaller.');
      return;
    }

    setBusy(true);
    try {
      const body = new FormData();
      body.set('logo', file);
      const response = await fetch(endpoint, { method: 'POST', body });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.error || 'Unable to upload logo');
      onUpdated(consultant.id, payload.consultant?.logoUrl || null);
    } catch (uploadError: any) {
      setError(uploadError?.message || 'Unable to upload logo');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const removeLogo = async () => {
    setError('');
    setBusy(true);
    try {
      const response = await fetch(endpoint, { method: 'DELETE' });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.error || 'Unable to remove logo');
      onUpdated(consultant.id, null);
    } catch (removeError: any) {
      setError(removeError?.message || 'Unable to remove logo');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ marginTop: '8px', paddingTop: '8px', borderTop: '1px solid #e2e8f0' }}>
      <div style={{ fontSize: '11px', fontWeight: 600, color: '#475569', marginBottom: '2px' }}>Report Logo</div>
      <div style={{ fontSize: '10px', color: '#64748b', marginBottom: '6px' }}>
        Shown on the cover and pages of valuation reports for this consultant&apos;s companies. PNG, JPG, WebP, or GIF up to 2 MB.
      </div>
      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ width: '150px', height: '48px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '4px', border: '1px dashed #cbd5e1', borderRadius: '6px', background: '#ffffff' }}>
          {logoUrl ? (
            <img src={logoUrl} alt={`${consultant.companyName || consultant.fullName || 'Consultant'} logo`} style={{ maxWidth: '100%', maxHeight: '40px', objectFit: 'contain' }} />
          ) : (
            <span style={{ fontSize: '10px', color: '#94a3b8' }}>No logo uploaded</span>
          )}
        </div>
        <input
          ref={inputRef}
          type="file"
          accept=".png,.jpg,.jpeg,.webp,.gif,image/png,image/jpeg,image/webp,image/gif"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void uploadLogo(file);
          }}
          disabled={busy}
          style={{ display: 'none' }}
        />
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={busy}
          style={{ padding: '3px 8px', border: 'none', borderRadius: '4px', background: busy ? '#94a3b8' : '#667eea', color: 'white', fontSize: '10px', fontWeight: 600, cursor: busy ? 'wait' : 'pointer' }}
        >
          {busy ? 'Saving…' : logoUrl ? 'Replace Logo' : 'Upload Logo'}
        </button>
        {logoUrl && (
          <button
            type="button"
            onClick={() => void removeLogo()}
            disabled={busy}
            style={{ padding: '3px 8px', border: '1px solid #dc2626', borderRadius: '4px', background: 'white', color: '#b91c1c', fontSize: '10px', fontWeight: 600, cursor: busy ? 'wait' : 'pointer' }}
          >
            Delete Logo
          </button>
        )}
      </div>
      {error && <div style={{ color: '#b91c1c', fontSize: '11px', marginTop: '6px' }}>{error}</div>}
    </div>
  );
}
