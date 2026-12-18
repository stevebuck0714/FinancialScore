'use client';

import { useCallback, useState } from 'react';

type PlaidHandler = { open: () => void; destroy: () => void };
type PlaidLink = {
  create: (config: {
    token: string;
    onSuccess: (token: string) => void;
    onExit: (error: { display_message?: string; error_message?: string } | null) => void;
  }) => PlaidHandler;
};

async function postJson<T>(url: string, body: Record<string, unknown>) {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(json.error || `Request failed (${response.status})`);
  return json;
}

async function loadPlaid(): Promise<PlaidLink> {
  const existing = (window as unknown as { Plaid?: PlaidLink }).Plaid;
  if (existing) return existing;
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js';
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Plaid Link could not be loaded.'));
    document.head.appendChild(script);
  });
  const plaid = (window as unknown as { Plaid?: PlaidLink }).Plaid;
  if (!plaid) throw new Error('Plaid Link did not load.');
  return plaid;
}

/** Opens Plaid for company credit cards and saves the posted activity to the Data Room Credit Card Statements folder. */
export function useCreditCardImport(companyId: string | null, onImported: () => Promise<void> | void) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const connect = useCallback(async () => {
    if (!companyId || busy) return;
    setBusy(true);
    setError(null);
    setMessage('Opening Plaid…');
    try {
      const [{ linkToken }, Plaid] = await Promise.all([
        postJson<{ linkToken: string }>('/api/credit-card-review/plaid/link-token', { companyId }),
        loadPlaid(),
      ]);
      const publicToken = await new Promise<string | null>((resolve, reject) => {
        const handler = Plaid.create({
          token: linkToken,
          onSuccess: (token) => {
            handler.destroy();
            resolve(token);
          },
          onExit: (plaidError) => {
            handler.destroy();
            if (plaidError) reject(new Error(plaidError.display_message || plaidError.error_message || 'Plaid connection failed.'));
            else resolve(null);
          },
        });
        handler.open();
      });
      if (!publicToken) {
        setMessage(null);
        return;
      }
      setMessage('Importing up to 24 months of posted company-card transactions…');
      const result = await postJson<{ transactionCount: number; institution: string | null; coverageStart: string | null; coverageEnd: string | null }>(
        '/api/credit-card-review/plaid/import',
        { companyId, publicToken },
      );
      setMessage(
        `Saved ${result.transactionCount.toLocaleString('en-US')} transactions${result.institution ? ` from ${result.institution}` : ''}. The Plaid connection has been removed.`,
      );
      await onImported();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setMessage(null);
    } finally {
      setBusy(false);
    }
  }, [busy, companyId, onImported]);

  return { connect, busy, message, error, setError };
}
