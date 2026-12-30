'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { formatEstDateTime } from '@/lib/time/eastern';
import { BANK_STATEMENT_SOURCE_LABELS } from '@/lib/bank-statements/providers';
import type { BankStatementsState } from '@/lib/bank-statements/service';
import BankStatementUploader from '../bank-statements/BankStatementUploader';
import { useBankConnect } from '../bank-statements/useBankConnect';
import { useCreditCardImport } from '../bank-statements/useCreditCardImport';
import { formatMonthLabel } from './cashProofClient';
import { buttonStyle, cardStyle, tdStyle, thStyle } from './cashProofStyles';

type BankResponse = BankStatementsState & { dataRoomReady: boolean; canUpload: boolean; error?: string };

type CardFile = {
  id: string;
  fileName: string;
  source: 'PLAID' | 'UPLOAD';
  uploadedAt: string;
  uploadedByName: string | null;
  scanStatus: string;
};

type CardResponse = {
  dataRoomReady: boolean;
  canImport: boolean;
  imports: Array<{ id: string; institution: string | null; coverageStart: string | null; coverageEnd: string | null; accountCount: number; transactionCount: number; importedAt: string; dataRoomDocument: { id: string } }>;
  documents: CardFile[];
  error?: string;
};

const SCAN_LABELS: Record<string, string> = {
  clean: 'Clean',
  blocked: 'Blocked',
  scan_failed: 'Scan Failed',
  pending_scan: 'Pending',
};

async function getJson<T extends { error?: string }>(url: string, fallback: string): Promise<T> {
  const res = await fetch(url, { cache: 'no-store' });
  const json = (await res.json().catch(() => ({}))) as T;
  if (!res.ok) throw new Error(json?.error || `${fallback} (${res.status})`);
  return json;
}

const sectionTitle = { fontSize: '16px', fontWeight: 600, color: '#1e293b', margin: '4px 0 8px' } as const;
const cardTitle = { fontSize: '14px', fontWeight: 600, color: '#1e293b' } as const;

type SourceStatus = { tone: 'info' | 'success' | 'error'; message: string } | null;

const STATUS_COLORS = { info: '#475569', success: '#047857', error: '#b91c1c' } as const;

function StatementSourceCard({
  title,
  folderName,
  plaidAvailable,
  dataRoomReady,
  canUpload,
  busy,
  status,
  onConnect,
  uploader,
}: {
  title: string;
  folderName: string;
  plaidAvailable: boolean;
  dataRoomReady: boolean;
  canUpload: boolean;
  busy: boolean;
  status: SourceStatus;
  onConnect: () => void;
  uploader: ReactNode;
}) {
  const [showUpload, setShowUpload] = useState(false);
  const canAct = dataRoomReady && canUpload;
  const blocker = !dataRoomReady
    ? 'Enable the Data Room for this company first.'
    : !canUpload
      ? `You do not have upload access to the ${folderName} folder.`
      : !plaidAvailable
        ? 'Plaid is not set up in this environment. Upload statements instead.'
        : null;
  return (
    <div style={cardStyle}>
      <div style={cardTitle}>{title}</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '10px' }}>
        <button
          type="button"
          style={{ ...buttonStyle('primary', !canAct || !plaidAvailable || busy), whiteSpace: 'nowrap' }}
          disabled={!canAct || !plaidAvailable || busy}
          onClick={onConnect}
        >
          {busy ? 'Connecting…' : 'Connect with Plaid'}
        </button>
        <button
          type="button"
          style={{ ...buttonStyle('secondary', !canAct), whiteSpace: 'nowrap' }}
          disabled={!canAct}
          onClick={() => setShowUpload((visible) => !visible)}
        >
          {showUpload ? 'Close Upload' : 'Upload Additional Statements'}
        </button>
      </div>
      {status && <div style={{ marginTop: '10px', fontSize: '12px', color: STATUS_COLORS[status.tone] }}>{status.message}</div>}
      {blocker && <div style={{ marginTop: '10px', fontSize: '12px', color: '#b45309' }}>{blocker}</div>}
      {showUpload && canAct && <div style={{ marginTop: '10px' }}>{uploader}</div>}
    </div>
  );
}

/**
 * Valuation Bank Statements tab: loads bank and company credit-card statements into the Data Room.
 * Review, Cash Proof matching, and adjustment classification stay in Quality of Earnings.
 */
export default function ValuationBankStatementsWorkspace({ companyId }: { companyId: string | null }) {
  const [bankData, setBankData] = useState<BankResponse | null>(null);
  const [cardData, setCardData] = useState<CardResponse | null>(null);
  const [bankError, setBankError] = useState<string | null>(null);
  const [cardError, setCardError] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(companyId));

  const loadBank = useCallback(async () => {
    if (!companyId) return;
    try {
      setBankData(await getJson<BankResponse>(`/api/bank-statements?companyId=${encodeURIComponent(companyId)}`, 'Failed to load bank statements'));
      setBankError(null);
    } catch (e) {
      setBankError(e instanceof Error ? e.message : String(e));
    }
  }, [companyId]);

  const loadCards = useCallback(async () => {
    if (!companyId) return;
    try {
      setCardData(
        await getJson<CardResponse>(`/api/credit-card-review?companyId=${encodeURIComponent(companyId)}&view=files`, 'Failed to load credit card statements'),
      );
      setCardError(null);
    } catch (e) {
      setCardError(e instanceof Error ? e.message : String(e));
    }
  }, [companyId]);

  useEffect(() => {
    if (!companyId) return;
    let cancelled = false;
    const id = encodeURIComponent(companyId);
    const bankRequest = getJson<BankResponse>(`/api/bank-statements?companyId=${id}`, 'Failed to load bank statements')
      .then((json) => {
        if (!cancelled) setBankData(json);
      })
      .catch((e) => {
        if (!cancelled) setBankError(e instanceof Error ? e.message : String(e));
      });
    const cardRequest = getJson<CardResponse>(`/api/credit-card-review?companyId=${id}&view=files`, 'Failed to load credit card statements')
      .then((json) => {
        if (!cancelled) setCardData(json);
      })
      .catch((e) => {
        if (!cancelled) setCardError(e instanceof Error ? e.message : String(e));
      });
    void Promise.all([bankRequest, cardRequest]).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [companyId]);

  const bank = useBankConnect(companyId || '', loadBank);
  const card = useCreditCardImport(companyId, loadCards);

  if (!companyId) return <div style={cardStyle}>Select a company to load its bank and credit card statements.</div>;
  if (loading) return <div style={cardStyle}>Loading statements…</div>;

  const privateStorage = Boolean(bankData?.privateStorage);
  const plaidAvailable = Boolean(bankData?.providers.some((p) => p.id === 'plaid' && p.available));
  const cardStatus: SourceStatus = card.error
    ? { tone: 'error', message: card.error }
    : card.message
      ? { tone: card.busy ? 'info' : 'success', message: card.message }
      : null;

  return (
    <div>
      <div style={cardStyle}>
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
            <h2 style={{ fontSize: '20px', fontWeight: 600, color: '#1e293b', margin: 0 }}>Import Statements</h2>
            <button
              style={buttonStyle()}
              onClick={() => {
                void loadBank();
                void loadCards();
              }}
            >
              Refresh
            </button>
          </div>
          <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px', whiteSpace: 'nowrap' }}>
            Connect through Plaid to retrieve available statement history, or upload additional files for months Plaid does not cover.
            We do not see or store bank credentials. Files are saved to the matching Data Room statements folder.
          </div>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '12px', marginBottom: '12px' }}>
        {!bankData ? (
          <div style={{ ...cardStyle, color: '#b91c1c' }}>{bankError || 'Bank statements are unavailable.'}</div>
        ) : (
          <StatementSourceCard
            title="Bank Statements"
            folderName="Bank Statements"
            plaidAvailable={plaidAvailable}
            dataRoomReady={bankData.dataRoomReady}
            canUpload={bankData.canUpload}
            busy={Boolean(bank.busyProvider)}
            status={bank.status}
            onConnect={() => void bank.connect('plaid')}
            uploader={<BankStatementUploader companyId={companyId} privateStorage={privateStorage} onUploaded={() => void loadBank()} />}
          />
        )}
        {!cardData ? (
          <div style={{ ...cardStyle, color: '#b91c1c' }}>{cardError || 'Credit card statements are unavailable.'}</div>
        ) : (
          <StatementSourceCard
            title="Credit Card Statements"
            folderName="Credit Card Statements"
            plaidAvailable={plaidAvailable}
            dataRoomReady={cardData.dataRoomReady}
            canUpload={cardData.canImport}
            busy={card.busy}
            status={cardStatus}
            onConnect={() => void card.connect()}
            uploader={
              <BankStatementUploader
                companyId={companyId}
                privateStorage={privateStorage}
                folder="credit-card"
                onUploaded={() => void loadCards()}
              />
            }
          />
        )}
      </div>

      <div style={sectionTitle}>Bank Statements</div>
      {!bankData ? (
        <div style={{ ...cardStyle, color: '#b91c1c' }}>{bankError || 'Bank statements are unavailable.'}</div>
      ) : (
        <>
          {bankError && <div style={{ ...cardStyle, color: '#b91c1c' }}>{bankError}</div>}
          <div style={cardStyle}>
            <div style={cardTitle}>Statements</div>
            <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
              {bankData.documents.length} file{bankData.documents.length === 1 ? '' : 's'} in the Bank Statements folder.
            </div>
            {bankData.documents.length > 0 && (
              <div style={{ overflow: 'auto', maxHeight: 420, border: '1px solid #e2e8f0', borderRadius: '8px', marginTop: '10px' }}>
                <table style={{ borderCollapse: 'separate', borderSpacing: 0, width: '100%' }}>
                  <thead style={{ position: 'sticky', top: 0, zIndex: 2 }}>
                    <tr>
                      <th style={{ ...thStyle, textAlign: 'left' }}>File</th>
                      <th style={{ ...thStyle, textAlign: 'left' }}>Month</th>
                      <th style={{ ...thStyle, textAlign: 'left' }}>Source</th>
                      <th style={{ ...thStyle, textAlign: 'left' }}>Virus Scan</th>
                      <th style={{ ...thStyle, textAlign: 'left' }}>Added</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bankData.documents.map((d) => (
                      <tr key={d.id}>
                        <td style={{ ...tdStyle, textAlign: 'left' }}>
                          <a href={`/api/dataroom/documents/${d.id}/view`} target="_blank" rel="noreferrer" style={{ color: '#2751d0' }}>
                            {d.fileName}
                          </a>
                        </td>
                        <td style={{ ...tdStyle, textAlign: 'left' }}>
                          {d.month
                            ? formatMonthLabel(d.month)
                            : d.period
                              ? `${formatMonthLabel(d.period.start)} – ${formatMonthLabel(d.period.end)}`
                              : '—'}
                        </td>
                        <td style={{ ...tdStyle, textAlign: 'left' }}>{BANK_STATEMENT_SOURCE_LABELS[d.source]}</td>
                        <td style={{ ...tdStyle, textAlign: 'left' }}>{SCAN_LABELS[d.scanStatus] || d.scanStatus}</td>
                        <td style={{ ...tdStyle, textAlign: 'left' }}>
                          {formatEstDateTime(d.retrievedAt || d.uploadedAt)}
                          {d.uploadedByName && (d.source === 'UPLOAD' || d.source === 'UPLOAD_EXPORT') ? (
                            <span style={{ color: '#64748b' }}> · {d.uploadedByName}</span>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      <div style={sectionTitle}>Credit Card Statements</div>
      {!cardData ? (
        <div style={{ ...cardStyle, color: '#b91c1c' }}>{cardError || 'Credit card statements are unavailable.'}</div>
      ) : (
        <>
          {cardError && <div style={{ ...cardStyle, color: '#b91c1c' }}>{cardError}</div>}
          <div style={cardStyle}>
            <div style={cardTitle}>Statements</div>
            <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
              {cardData.documents.length} file{cardData.documents.length === 1 ? '' : 's'} in the Credit Card Statements folder.
            </div>
            {cardData.documents.length > 0 && (
              <div style={{ overflow: 'auto', maxHeight: 420, border: '1px solid #e2e8f0', borderRadius: '8px', marginTop: '10px' }}>
                <table style={{ borderCollapse: 'separate', borderSpacing: 0, width: '100%' }}>
                  <thead style={{ position: 'sticky', top: 0, zIndex: 2 }}>
                    <tr>
                      <th style={{ ...thStyle, textAlign: 'left' }}>File</th>
                      <th style={{ ...thStyle, textAlign: 'left' }}>Detail</th>
                      <th style={{ ...thStyle, textAlign: 'left' }}>Source</th>
                      <th style={{ ...thStyle, textAlign: 'left' }}>Virus Scan</th>
                      <th style={{ ...thStyle, textAlign: 'left' }}>Added</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cardData.documents.map((d) => {
                      const imported = cardData.imports.find((item) => item.dataRoomDocument.id === d.id);
                      return (
                        <tr key={d.id}>
                          <td style={{ ...tdStyle, textAlign: 'left' }}>
                            <a href={`/api/dataroom/documents/${d.id}/view`} target="_blank" rel="noreferrer" style={{ color: '#2751d0' }}>
                              {d.fileName}
                            </a>
                          </td>
                          <td style={{ ...tdStyle, textAlign: 'left', whiteSpace: 'normal', color: '#64748b' }}>
                            {imported
                              ? `${imported.institution ? `${imported.institution} · ` : ''}${imported.accountCount} card${imported.accountCount === 1 ? '' : 's'} · ${imported.transactionCount.toLocaleString('en-US')} transactions · ${imported.coverageStart || '—'} to ${imported.coverageEnd || '—'}`
                              : '—'}
                          </td>
                          <td style={{ ...tdStyle, textAlign: 'left' }}>{d.source === 'PLAID' ? 'Plaid' : 'Upload'}</td>
                          <td style={{ ...tdStyle, textAlign: 'left' }}>{SCAN_LABELS[d.scanStatus] || d.scanStatus}</td>
                          <td style={{ ...tdStyle, textAlign: 'left' }}>
                            {formatEstDateTime(d.uploadedAt)}
                            {d.uploadedByName && d.source === 'UPLOAD' ? <span style={{ color: '#64748b' }}> · {d.uploadedByName}</span> : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
