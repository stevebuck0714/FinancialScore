import { statusColor, statusLabel, type BalanceSheetCheck } from '@/lib/sde/balance-sheet-quality';

const th = { padding: '8px 10px', color: '#334155', fontSize: '12px' } as const;
const td = { padding: '8px 10px', fontSize: '12px', verticalAlign: 'top' } as const;

export default function BalanceSheetScorecardTable({ checks }: { checks: BalanceSheetCheck[] }) {
  return (
    <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', overflow: 'hidden', marginBottom: '12px', breakInside: 'avoid' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
            <th style={{ ...th, textAlign: 'left' }}>Scorecard</th>
            <th style={{ ...th, textAlign: 'right', whiteSpace: 'nowrap' }}>Current</th>
            <th style={{ ...th, textAlign: 'right', whiteSpace: 'nowrap' }}>Target</th>
            <th style={{ ...th, textAlign: 'right', whiteSpace: 'nowrap' }}>Status</th>
          </tr>
        </thead>
        <tbody>
          {checks.map((check, idx) => (
            <tr key={check.id} style={{ borderTop: idx === 0 ? 'none' : '1px solid #f1f5f9' }}>
              <td style={td}>
                <div style={{ color: '#1e293b', fontWeight: 600 }}>{check.label}</div>
                <div style={{ color: '#64748b', fontSize: '11px', lineHeight: 1.5, marginTop: '2px' }}>{check.description}</div>
              </td>
              <td style={{ ...td, textAlign: 'right', fontWeight: 700, color: '#1e293b', whiteSpace: 'nowrap' }}>{check.currentText}</td>
              <td style={{ ...td, textAlign: 'right', color: '#475569', whiteSpace: 'nowrap' }}>{check.targetText}</td>
              <td style={{ ...td, textAlign: 'right', fontWeight: 700, color: statusColor(check.status), whiteSpace: 'nowrap' }}>{statusLabel(check.status)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
