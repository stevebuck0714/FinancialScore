type Props = {
  ar: number;
  inventory: number;
  ap: number;
  otherCurrentLiabilities: number;
  fmt: (value: number) => string;
};

const row = { display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '12px', color: '#475569', padding: '2px 0' } as const;

/** Same components and labels as the printed Working Capital Position cards. */
export default function OperatingWcBreakdown({ ar, inventory, ap, otherCurrentLiabilities, fmt }: Props) {
  const lines: Array<[string, number]> = [
    ['Latest AR', ar],
    ['Latest Inventory', inventory],
    ['Latest AP', Math.abs(ap)],
    ['Latest Other Current Liabilities', Math.abs(otherCurrentLiabilities)],
  ];
  return (
    <div>
      {lines.map(([label, value]) => (
        <div key={label} style={row}>
          <span>{label}</span>
          <span>{fmt(value)}</span>
        </div>
      ))}
    </div>
  );
}
