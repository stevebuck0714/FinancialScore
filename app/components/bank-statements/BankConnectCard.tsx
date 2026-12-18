'use client';

import type { BankStatementsState } from '@/lib/bank-statements/service';
import { buttonStyle, cardStyle } from '../valuation/cashProofStyles';
import type { BankConnectStatus } from './useBankConnect';

/** The "Connect a Bank" card: one button per statement provider, opening the provider's hosted bank login. */
export default function BankConnectCard({
  providers,
  dataRoomReady,
  canUpload,
  bank,
}: {
  providers: BankStatementsState['providers'];
  dataRoomReady: boolean;
  canUpload: boolean;
  bank: { connect: (providerId: string) => Promise<void>; busyProvider: string | null; status: BankConnectStatus };
}) {
  const canConnect = dataRoomReady && canUpload;
  return (
    <div style={cardStyle}>
      <div style={{ fontSize: '14px', fontWeight: 600, color: '#1e293b' }}>Connect a Bank</div>
      <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px', marginBottom: '10px' }}>
        The client signs in to their bank in the provider&apos;s secure window. We never see bank credentials, and the connection is
        removed as soon as the statements are pulled.
      </div>
      <div style={{ display: 'grid', gap: '8px' }}>
        {providers.map((p) => (
          <div key={p.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
            <div style={{ fontSize: '12px', color: '#334155' }}>
              <div style={{ fontWeight: 600 }}>{p.label}</div>
              <div style={{ fontSize: '11px', color: '#64748b' }}>{p.coverage}</div>
            </div>
            <button
              style={{ ...buttonStyle('primary', !p.available || !canConnect || Boolean(bank.busyProvider)), whiteSpace: 'nowrap' }}
              disabled={!p.available || !canConnect || Boolean(bank.busyProvider)}
              title={p.available ? undefined : 'Available after this connector is set up'}
              onClick={() => void bank.connect(p.id)}
            >
              {bank.busyProvider === p.id ? 'Connecting…' : `Connect with ${p.label}`}
            </button>
          </div>
        ))}
      </div>
      {bank.status && (
        <div
          style={{
            marginTop: '10px',
            fontSize: '12px',
            color: bank.status.tone === 'error' ? '#b91c1c' : bank.status.tone === 'success' ? '#047857' : '#475569',
          }}
        >
          {bank.status.message}
        </div>
      )}
      {!canConnect && (
        <div style={{ marginTop: '10px', fontSize: '12px', color: '#b45309' }}>
          {!dataRoomReady
            ? 'Enable the Data Room for this company before connecting a bank.'
            : 'You do not have upload access to the Bank Statements folder.'}
        </div>
      )}
    </div>
  );
}
