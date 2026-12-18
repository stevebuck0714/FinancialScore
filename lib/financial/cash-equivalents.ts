/**
 * Cash and cash equivalents: Cash plus Total Escrow Accounts (lender-held tax,
 * insurance and reserve escrows and security deposit cash). Companies that map
 * nothing to escrow get Cash alone.
 */
export function cashAndEquivalents(row: { cash?: unknown; escrowAccounts?: unknown } | null | undefined): number {
  const asNumber = (value: unknown) => {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : 0;
  };
  return asNumber(row?.cash) + asNumber(row?.escrowAccounts);
}
