/** Valuation tab id; distinct from the Quality of Earnings `bank-statements` tab so per-user QoE access does not apply. */
export const VALUATION_BANK_STATEMENTS_TAB = 'valuation-bank-statements' as const;

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** Valuation is on unless a Site Admin turned it off; Bank Statements is off until a Site Admin turns it on. */
export function getValuationBankStatementsSettings(userDefinedAllocations: unknown) {
  const valuation = asRecord(asRecord(userDefinedAllocations).valuation);
  const valuationEnabled = typeof valuation.enabledByAdmin === 'boolean' ? valuation.enabledByAdmin : true;
  const bankStatementsEnabled = valuation.bankStatementsEnabledByAdmin === true;
  return { valuationEnabled, bankStatementsEnabled };
}

/** Whether the Valuation Bank Statements tab (bank and credit-card statement loading) is on for the company. */
export function isValuationBankStatementsEnabled(userDefinedAllocations: unknown): boolean {
  const { valuationEnabled, bankStatementsEnabled } = getValuationBankStatementsSettings(userDefinedAllocations);
  return valuationEnabled && bankStatementsEnabled;
}
