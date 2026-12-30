'use client';

export type BusinessValuationLandingTab =
  | 'earnings-cash-proof'
  | 'valuation'
  | 'earnings-cash-proof-reports'
  | 'valuation-reports';

const TABS: Array<{ id: BusinessValuationLandingTab; label: string }> = [
  { id: 'earnings-cash-proof', label: 'EARNINGS & CASH PROOF' },
  { id: 'valuation', label: 'VALUATION' },
  { id: 'earnings-cash-proof-reports', label: 'Earnings & Cash Proof Reports' },
  { id: 'valuation-reports', label: 'Valuation Report' },
];

export default function BusinessValuationLandingNav({
  activeTab,
  onSelect,
  compact = false,
}: {
  activeTab: BusinessValuationLandingTab;
  onSelect: (tab: BusinessValuationLandingTab) => void;
  compact?: boolean;
}) {
  return (
    <nav aria-label="Business Valuation sections" style={{ borderBottom: '1px solid #cbd5e1', marginBottom: compact ? 0 : '12px' }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: '4px', overflowX: 'auto', whiteSpace: 'nowrap' }}>
        {TABS.map((item) => {
          const active = item.id === activeTab;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              style={{
                marginLeft: item.id === 'earnings-cash-proof-reports' ? 'auto' : undefined,
                padding: '9px 12px',
                border: 0,
                borderBottom: active ? '3px solid #1F70C1' : '3px solid transparent',
                marginBottom: '-1px',
                background: active ? '#eff6ff' : 'transparent',
                color: active ? '#1F70C1' : '#475569',
                fontSize: '13px',
                textTransform: item.id.includes('reports') ? 'none' : 'uppercase',
                fontWeight: '700',
                cursor: 'pointer',
              }}
            >
              {item.label}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
