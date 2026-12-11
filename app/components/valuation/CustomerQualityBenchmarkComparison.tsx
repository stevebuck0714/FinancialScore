import { customerQualityValuationNarrative } from '@/lib/sde/customer-quality-explanations';

type Props = {
  insights: { top1Pct: number; top5Pct: number; hhi: number };
  sectorLabel: string;
  bench: { top1Warn: number; top1High: number; top5Warn: number; top5High: number; hhiWarn: number };
};

const th = { padding: '8px 10px', color: '#334155' } as const;
const tdLabel = { padding: '8px 10px', color: '#475569' } as const;
const tdValue = { padding: '8px 10px', textAlign: 'right', fontWeight: 700, color: '#1e293b' } as const;
const tdBench = { padding: '8px 10px', textAlign: 'right', color: '#475569' } as const;
const varianceStyle = (variance: number) => ({ padding: '8px 10px', textAlign: 'right', fontWeight: 700, color: variance > 0 ? '#ef4444' : '#10b981' }) as const;
const signed = (value: string, variance: number) => `${variance >= 0 ? '+' : ''}${value}`;

export default function CustomerQualityBenchmarkComparison({ insights, sectorLabel, bench }: Props) {
  const top1Variance = insights.top1Pct - bench.top1Warn;
  const top5Variance = insights.top5Pct - bench.top5Warn;
  const hhiVariance = insights.hhi - bench.hhiWarn;
  return (
    <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px', breakInside: 'avoid' }}>
      <div style={{ fontSize: '14px', fontWeight: 600, color: '#1e293b', marginBottom: '8px' }}>Sector Benchmark Comparison ({sectorLabel})</div>
      <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', overflow: 'hidden' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
          <thead>
            <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
              <th style={{ ...th, textAlign: 'left' }}>Metric</th>
              <th style={{ ...th, textAlign: 'right' }}>Company</th>
              <th style={{ ...th, textAlign: 'right' }}>Sector Warn</th>
              <th style={{ ...th, textAlign: 'right' }}>Variance</th>
            </tr>
          </thead>
          <tbody>
            <tr style={{ borderBottom: '1px solid #f1f5f9' }}>
              <td style={tdLabel}>Top 1 customer %</td>
              <td style={tdValue}>{insights.top1Pct.toFixed(1)}%</td>
              <td style={tdBench}>{bench.top1Warn.toFixed(1)}%</td>
              <td style={varianceStyle(top1Variance)}>{signed(`${top1Variance.toFixed(1)}%`, top1Variance)}</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f1f5f9' }}>
              <td style={tdLabel}>Top 5 customers %</td>
              <td style={tdValue}>{insights.top5Pct.toFixed(1)}%</td>
              <td style={tdBench}>{bench.top5Warn.toFixed(1)}%</td>
              <td style={varianceStyle(top5Variance)}>{signed(`${top5Variance.toFixed(1)}%`, top5Variance)}</td>
            </tr>
            <tr>
              <td style={tdLabel}>HHI</td>
              <td style={tdValue}>{Math.round(insights.hhi).toLocaleString()}</td>
              <td style={tdBench}>{bench.hhiWarn.toLocaleString()}</td>
              <td style={varianceStyle(hhiVariance)}>{signed(Math.round(hhiVariance).toLocaleString(), hhiVariance)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div style={{ marginTop: '8px', fontSize: '12px', color: '#334155' }}>
        <strong>Valuation narrative:</strong> {customerQualityValuationNarrative(insights, bench)}
      </div>
    </div>
  );
}
