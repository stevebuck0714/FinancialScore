// @ts-nocheck
import {
  AccountingAdapter,
  AdapterConfig,
  CashBalance,
  ARAgingData,
  APAgingData,
  CustomerSalesData,
  ProductSalesData,
  InventoryData,
  SyncResult
} from './types';
import prisma from '@/lib/prisma';
import { Prisma } from '@prisma/client';
import { getValidQuickBooksToken } from '@/lib/quickbooks-online/token-manager';
import { isFoodReadyInventorySource } from '@/lib/operational-data/foodready-inventory';
import { formatEstDate, utcMidnightForEstDate } from '@/lib/time/eastern';
import {
  syncQuickBooksDailyFinancialsFromGL,
  type QboDailyFinancialsSyncResult,
} from '@/lib/quickbooks-online/general-ledger-sync';

/**
 * QuickBooks Adapter
 * Implements the AccountingAdapter interface for QuickBooks Online
 */
export class QuickBooksAdapter implements AccountingAdapter {
  readonly platform = 'QUICKBOOKS';
  private static readonly DAILY_INCREMENTAL_LOOKBACK_DAYS = 90;
  private static readonly TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;
  private static readonly MAX_RATE_LIMIT_RETRIES = 3;
  
  private config: AdapterConfig;
  private baseUrl: string;
  
  constructor(config: AdapterConfig) {
    this.config = config;
    // QuickBooks sandbox vs production
    this.baseUrl = process.env.QUICKBOOKS_API_BASE_URL || 
                   'https://quickbooks.api.intuit.com/v3/company';
  }

  private asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error && error.message ? error.message : String(error || 'Unknown error');
  }

  private getAPOpenBillSnapshotDelegate(): {
    deleteMany: (args: { where: unknown }) => Promise<unknown>;
    createMany: (args: { data: unknown }) => Promise<unknown>;
    count: (args: { where: unknown }) => Promise<number>;
  } {
    const delegate = this.asRecord(prisma).aPOpenBillSnapshot;
    const delegateRecord = this.asRecord(delegate);
    if (
      typeof delegateRecord.deleteMany !== 'function' ||
      typeof delegateRecord.createMany !== 'function' ||
      typeof delegateRecord.count !== 'function'
    ) {
      throw new Error('Prisma aPOpenBillSnapshot delegate is unavailable.');
    }
    return delegate as {
      deleteMany: (args: { where: unknown }) => Promise<unknown>;
      createMany: (args: { data: unknown }) => Promise<unknown>;
      count: (args: { where: unknown }) => Promise<number>;
    };
  }

  private getAPPaymentFactDelegate(): {
    deleteMany: (args: { where: unknown }) => Promise<unknown>;
    createMany: (args: { data: unknown }) => Promise<unknown>;
  } {
    const delegate = this.asRecord(prisma).aPPaymentFact;
    const delegateRecord = this.asRecord(delegate);
    if (typeof delegateRecord.deleteMany !== 'function' || typeof delegateRecord.createMany !== 'function') {
      throw new Error('Prisma aPPaymentFact delegate is unavailable.');
    }
    return delegate as {
      deleteMany: (args: { where: unknown }) => Promise<unknown>;
      createMany: (args: { data: unknown }) => Promise<unknown>;
    };
  }

  private parseRetryAfterMs(value: string | null): number | null {
    if (!value) return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    const asNumber = Number(trimmed);
    if (Number.isFinite(asNumber) && asNumber >= 0) {
      return Math.ceil(asNumber * 1000);
    }
    const asDate = Date.parse(trimmed);
    if (Number.isFinite(asDate)) {
      const delta = asDate - Date.now();
      return delta > 0 ? delta : 0;
    }
    return null;
  }

  private async sleep(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  private tokenExpiresSoon(): boolean {
    const expiresAtRaw = this.config.tokenExpiresAt;
    if (!expiresAtRaw) return true;
    const expiresAt = expiresAtRaw instanceof Date ? expiresAtRaw : new Date(expiresAtRaw);
    if (Number.isNaN(expiresAt.getTime())) return true;
    return expiresAt.getTime() - Date.now() <= QuickBooksAdapter.TOKEN_REFRESH_BUFFER_MS;
  }

  private async refreshAccessToken(reason: string): Promise<void> {
    if (!this.config.refreshToken) {
      throw new Error(`QuickBooks refresh token is missing (${reason}).`);
    }

    try {
      const token = await getValidQuickBooksToken(String(this.config.connectionId), {
        forceRefresh: reason.startsWith('received '),
        reason,
      });
      this.config.accessToken = token.accessToken;
      this.config.refreshToken = token.refreshToken;
      this.config.tokenExpiresAt = token.tokenExpiresAt;
    } catch (error: unknown) {
      throw new Error(`QuickBooks token refresh failed: ${this.errorMessage(error)}`);
    }
  }
  
  /**
   * Test if the connection is valid
   */
  async testConnection(): Promise<boolean> {
    if (!this.config.accessToken) {
      throw new Error('QuickBooks access token is missing on this connection.');
    }
    if (!this.config.realmId) {
      throw new Error('QuickBooks realmId is missing on this connection. Reconnect QuickBooks for this company.');
    }

    try {
      await this.makeRequest(`/companyinfo/${this.config.realmId}?minorversion=65`);
      return true;
    } catch (error: unknown) {
      const message = this.errorMessage(error) || 'Unknown QuickBooks connection error';
      console.error('QuickBooks connection test failed:', message);
      throw new Error(`QuickBooks connection test failed: ${message}`);
    }
  }
  
  /**
   * Get cash balances from all bank accounts
   */
  async getCashBalances(): Promise<CashBalance[]> {
    try {
      // Query for all bank accounts
      const query = "SELECT * FROM Account WHERE AccountType='Bank' AND Active=true";
      const response = await this.makeRequest(`/query?query=${encodeURIComponent(query)}`);
      const data = await response.json();
      
      const accounts = data.QueryResponse?.Account || [];
      
      return accounts.map((account: unknown) => {
        const accountRecord = this.asRecord(account);
        const currencyRef = this.asRecord(accountRecord.CurrencyRef);
        return ({
        accountId: String(accountRecord.Id || ''),
        accountName: String(accountRecord.Name || ''),
        accountNumber: typeof accountRecord.AcctNum === 'string' ? accountRecord.AcctNum : undefined,
        balance: Number(accountRecord.CurrentBalance || 0),
        currency: typeof currencyRef.value === 'string' ? currencyRef.value : 'USD',
        asOfDate: new Date()
      });
      });
    } catch (error) {
      console.error('Error fetching cash balances from QuickBooks:', error);
      throw error;
    }
  }

  private getOperationalSettings(): Record<string, unknown> {
    const metadata =
      this.config.connectionMetadata &&
      typeof this.config.connectionMetadata === 'object' &&
      !Array.isArray(this.config.connectionMetadata)
        ? (this.config.connectionMetadata as Record<string, unknown>)
        : {};

    const settings =
      metadata.quickbooksOnlineSettings &&
      typeof metadata.quickbooksOnlineSettings === 'object' &&
      !Array.isArray(metadata.quickbooksOnlineSettings)
        ? (metadata.quickbooksOnlineSettings as Record<string, unknown>)
        : {};

    return settings;
  }

  private isProgramEnabled(dataDomain: string): boolean {
    const metadata =
      this.config.connectionMetadata &&
      typeof this.config.connectionMetadata === 'object' &&
      !Array.isArray(this.config.connectionMetadata)
        ? (this.config.connectionMetadata as Record<string, unknown>)
        : {};
    const programs = Array.isArray(metadata.quickbooksOnlinePrograms) ? metadata.quickbooksOnlinePrograms : [];
    if (!programs.length) return true;

    const normalizedTarget = dataDomain.trim().toLowerCase();
    const match = programs.find((entry: unknown) => {
      const entryDomain = String(this.asRecord(entry).dataDomain || '').trim().toLowerCase();
      return entryDomain === normalizedTarget;
    }) as Record<string, unknown> | undefined;

    if (!match) return true;
    return match.enabled !== false;
  }

  private parseStartDateFromSettings(): Date | null {
    const settings = this.getOperationalSettings();
    const raw = typeof settings.initialSyncStartDate === 'string' ? settings.initialSyncStartDate.trim() : '';
    if (!raw) return null;
    const parsed = new Date(`${raw}T00:00:00`);
    if (Number.isNaN(parsed.getTime())) return null;
    parsed.setHours(0, 0, 0, 0);
    return parsed;
  }

  private getOperationalSyncMode(): 'BACKFILL' | 'INCREMENTAL' {
    const settings = this.getOperationalSettings();
    const raw = typeof settings.operationalSyncMode === 'string' ? settings.operationalSyncMode.trim().toUpperCase() : '';
    return raw === 'INCREMENTAL' ? 'INCREMENTAL' : 'BACKFILL';
  }

  private formatDate(date: Date): string {
    return date.toISOString().slice(0, 10);
  }

  private parseMoney(value: unknown): number {
    if (typeof value === 'number') return value;
    if (typeof value !== 'string') return 0;
    const trimmed = value.trim();
    if (!trimmed) return 0;
    const normalized = trimmed.replace(/,/g, '');
    const parsed = Number.parseFloat(normalized);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  private parseOptionalMoney(value: unknown): number | null {
    if (typeof value === 'number') {
      return Number.isFinite(value) ? value : null;
    }
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    const normalized = trimmed.replace(/,/g, '');
    if (!/^-?\d+(\.\d+)?$/.test(normalized)) return null;
    const parsed = Number.parseFloat(normalized);
    return Number.isFinite(parsed) ? parsed : null;
  }

  private extractNumericColumns(colData: unknown[]): number[] {
    if (!Array.isArray(colData)) return [];
    return colData
      .map((col: unknown) => this.parseOptionalMoney(this.asRecord(col).value))
      .filter((value): value is number => value !== null);
  }

  private parseAgingBucketsFromColData(colData: unknown[]): {
    current: number;
    days1to30: number;
    days31to60: number;
    days61to90: number;
    days90plus: number;
    total: number;
  } | null {
    const numericValues = this.extractNumericColumns(colData);
    if (numericValues.length < 5) return null;

    const current = numericValues[0] || 0;
    const days1to30 = numericValues[1] || 0;
    const days31to60 = numericValues[2] || 0;
    const days61to90 = numericValues[3] || 0;
    const days90plus = numericValues[4] || 0;
    const total =
      numericValues.length >= 6
        ? numericValues[5]
        : current + days1to30 + days31to60 + days61to90 + days90plus;

    return { current, days1to30, days31to60, days61to90, days90plus, total };
  }

  private extractAgingTotals(rows: unknown[]): {
    total: number;
    current: number;
    days1to30: number;
    days31to60: number;
    days61to90: number;
    days90plus: number;
  } {
    const summedFromData = {
      total: 0,
      current: 0,
      days1to30: 0,
      days31to60: 0,
      days61to90: 0,
      days90plus: 0,
    };
    let hasDataRows = false;
    const summaryCandidates: Array<{
      total: number;
      current: number;
      days1to30: number;
      days31to60: number;
      days61to90: number;
      days90plus: number;
    }> = [];

    const walk = (inputRows: unknown[]) => {
      for (const row of inputRows || []) {
        const rowRecord = this.asRecord(row);

        if (Array.isArray(rowRecord.ColData) && rowRecord.type === 'Data') {
          const parsed = this.parseAgingBucketsFromColData(rowRecord.ColData as unknown[]);
          if (parsed) {
            hasDataRows = true;
            summedFromData.total += parsed.total;
            summedFromData.current += parsed.current;
            summedFromData.days1to30 += parsed.days1to30;
            summedFromData.days31to60 += parsed.days31to60;
            summedFromData.days61to90 += parsed.days61to90;
            summedFromData.days90plus += parsed.days90plus;
          }
        }

        const summary = this.asRecord(rowRecord.Summary);
        if (Array.isArray(summary.ColData)) {
          const summaryParsed = this.parseAgingBucketsFromColData(summary.ColData as unknown[]);
          if (summaryParsed) {
            summaryCandidates.push({
              total: summaryParsed.total,
              current: summaryParsed.current,
              days1to30: summaryParsed.days1to30,
              days31to60: summaryParsed.days31to60,
              days61to90: summaryParsed.days61to90,
              days90plus: summaryParsed.days90plus,
            });
          }
        }

        const nestedRowsSource = this.asRecord(rowRecord.Rows).Row;
        const nestedRows = Array.isArray(nestedRowsSource) ? nestedRowsSource : [];
        if (nestedRows.length) walk(nestedRows);
      }
    };

    walk(rows || []);

    if (hasDataRows && summedFromData.total > 0) {
      return summedFromData;
    }

    if (summaryCandidates.length > 0) {
      summaryCandidates.sort((a, b) => b.total - a.total);
      return summaryCandidates[0];
    }

    return summedFromData;
  }

  private tryParseDateString(value: string): Date | null {
    const trimmed = String(value || '').trim();
    if (!trimmed) return null;

    // Handle date ranges like "2026-01-01 - 2026-01-31" by taking the end.
    const rangeParts = trimmed.split(' - ');
    const candidate = (rangeParts.length > 1 ? rangeParts[rangeParts.length - 1] : trimmed).trim();

    const parsed = new Date(`${candidate}T00:00:00`);
    if (!Number.isNaN(parsed.getTime())) {
      parsed.setHours(0, 0, 0, 0);
      return parsed;
    }

    // Try native parsing as fallback.
    const parsedNative = new Date(candidate);
    if (!Number.isNaN(parsedNative.getTime())) {
      parsedNative.setHours(0, 0, 0, 0);
      return parsedNative;
    }

    return null;
  }

  private extractColumnDate(column: unknown): Date | null {
    const columnRecord = this.asRecord(column);

    const directCandidates: string[] = [];
    if (typeof columnRecord.ColTitle === 'string') directCandidates.push(columnRecord.ColTitle);
    if (typeof columnRecord.value === 'string') directCandidates.push(columnRecord.value);

    const meta = columnRecord.MetaData;
    if (Array.isArray(meta)) {
      for (const entry of meta) {
        const entryRecord = this.asRecord(entry);
        if (Object.keys(entryRecord).length > 0) {
          if (typeof entryRecord.value === 'string') directCandidates.push(entryRecord.value);
          if (typeof entryRecord.Name === 'string') directCandidates.push(entryRecord.Name);
        } else if (typeof entry === 'string') {
          directCandidates.push(entry);
        }
      }
    } else if (typeof this.asRecord(meta).value === 'string') {
      directCandidates.push(this.asRecord(meta).value as string);
    }

    for (const candidate of directCandidates) {
      const parsed = this.tryParseDateString(candidate);
      if (parsed) return parsed;
    }

    const json = JSON.stringify(columnRecord);
    const isoMatch = json.match(/\b\d{4}-\d{2}-\d{2}\b/);
    if (isoMatch?.[0]) {
      const parsedIso = this.tryParseDateString(isoMatch[0]);
      if (parsedIso) return parsedIso;
    }

    return null;
  }

  private assertAgingReportAsOfDate(report: unknown, requestedDate: Date, reportName: string): void {
    const header = this.asRecord(this.asRecord(report).Header);
    const reported = ['EndPeriod', 'AsOfDate', 'AsOfDateTime']
      .map((key) => (typeof header[key] === 'string' ? this.tryParseDateString(header[key] as string) : null))
      .find((date): date is Date => date !== null);
    if (!reported) return;

    const requested = this.formatDate(requestedDate);
    const received = this.formatDate(reported);
    if (received !== requested) {
      throw new Error(`${reportName} report returned ${received}, not requested as-of date ${requested}.`);
    }
  }

  private normalizeDay(date: Date): Date {
    const copy = new Date(date);
    copy.setHours(0, 0, 0, 0);
    return copy;
  }

  private resolveSyncAnchorDate(frequency: 'daily' | 'weekly' | 'monthly'): Date {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (frequency !== 'monthly') return today;
    // Monthly operational snapshots are strictly keyed to the most recent closed month.
    return new Date(today.getFullYear(), today.getMonth(), 0);
  }

  private getMonthBounds(asOfDate: Date): { start: Date; end: Date; monthKey: string } {
    const start = new Date(asOfDate.getFullYear(), asOfDate.getMonth(), 1);
    start.setHours(0, 0, 0, 0);
    const end = new Date(asOfDate.getFullYear(), asOfDate.getMonth() + 1, 0);
    end.setHours(0, 0, 0, 0);
    return {
      start,
      end,
      monthKey: `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}`,
    };
  }

  private resolveCashHistoryStartDate(
    today: Date,
    frequency: 'daily' | 'weekly' | 'monthly'
  ): Date {
    const defaultBackfillStart = new Date(today);
    defaultBackfillStart.setFullYear(defaultBackfillStart.getFullYear() - 3);
    defaultBackfillStart.setHours(0, 0, 0, 0);

    let targetStart = defaultBackfillStart;
    if (frequency === 'daily' && this.getOperationalSyncMode() === 'INCREMENTAL') {
      targetStart = new Date(today);
      targetStart.setDate(targetStart.getDate() - QuickBooksAdapter.DAILY_INCREMENTAL_LOOKBACK_DAYS);
      targetStart.setHours(0, 0, 0, 0);
    }

    const configuredStart = this.parseStartDateFromSettings();
    if (!configuredStart) return targetStart;
    return configuredStart > targetStart ? configuredStart : targetStart;
  }

  private async getDailyCashHistory(
    startDate: Date,
    endDate: Date,
    bankAccounts: CashBalance[]
  ): Promise<Map<string, CashBalance[]>> {
    const history = new Map<string, CashBalance[]>();
    if (bankAccounts.length === 0) return history;

    const knownById = new Map<string, CashBalance>();
    const knownByName = new Map<string, CashBalance>();
    for (const account of bankAccounts) {
      if (account.accountId) knownById.set(account.accountId, account);
      if (account.accountName) knownByName.set(account.accountName, account);
    }

    const chunkStart = new Date(startDate);
    // Keep day-level report windows small; large ranges are frequently rejected by QBO.
    const maxChunkDays = 30;

    while (chunkStart <= endDate) {
      const chunkEnd = new Date(chunkStart);
      chunkEnd.setDate(chunkEnd.getDate() + (maxChunkDays - 1));
      if (chunkEnd > endDate) chunkEnd.setTime(endDate.getTime());

      const response = await this.makeRequest(
        `/reports/BalanceSheet?start_date=${this.formatDate(chunkStart)}&end_date=${this.formatDate(chunkEnd)}&summarize_column_by=Days&minorversion=65`
      );
      const report = await response.json();

      const columns: unknown[] = Array.isArray(report?.Columns?.Column) ? report.Columns.Column : [];
      const dateColumns = columns
        .map((column, index) => ({ column, index }))
        .filter((entry) => entry.index > 0)
        .map((entry) => {
          const parsed = this.extractColumnDate(entry.column);
          if (!parsed) return null;
          return { index: entry.index, date: parsed };
        })
        .filter((entry): entry is { index: number; date: Date } => Boolean(entry));

      const rows = Array.isArray(report?.Rows?.Row) ? report.Rows.Row : [];
      const stack: unknown[] = [...rows];
      while (stack.length) {
        const row = stack.pop();
        if (!row || typeof row !== 'object') continue;

        if (row.type === 'Section' && row.Rows && Array.isArray(row.Rows.Row)) {
          stack.push(...row.Rows.Row);
        }

        if (row.type !== 'Data' || !Array.isArray(row.ColData) || row.ColData.length === 0) continue;

        const name = typeof row.ColData[0]?.value === 'string' ? row.ColData[0].value : '';
        const id = typeof row.ColData[0]?.id === 'string' ? row.ColData[0].id : '';
        const knownAccount = (id && knownById.get(id)) || (name && knownByName.get(name));
        if (!knownAccount) continue;

        for (const column of dateColumns) {
          const value = this.parseMoney(row.ColData[column.index]?.value);
          const key = this.formatDate(column.date);
          const existing = history.get(key) || [];
          existing.push({
            accountId: knownAccount.accountId,
            accountName: knownAccount.accountName,
            accountNumber: knownAccount.accountNumber,
            currency: knownAccount.currency,
            balance: value,
            asOfDate: column.date,
          });
          history.set(key, existing);
        }
      }

      chunkStart.setDate(chunkStart.getDate() + maxChunkDays);
    }

    return history;
  }

  private async getEntityMasterCount(entity: 'Customer' | 'Vendor'): Promise<number> {
    const rows = await this.runPagedEntityQuery(entity, '');
    return rows.length;
  }
  
  /**
   * Get Accounts Receivable Aging Report
   */
  async getARAgingReport(asOfDate?: Date): Promise<ARAgingData> {
    try {
      const date = asOfDate || new Date();
      const dateStr = date.toISOString().split('T')[0];
      
      // QuickBooks API for AR Aging Summary report
      const response = await this.makeRequest(
        `/reports/AgedReceivables?as_of_date=${dateStr}&aging_period=30&minorversion=65`
      );
      const data = await response.json();
      this.assertAgingReportAsOfDate(data, date, 'Aged receivables');
      
      // Parse the report data (QuickBooks returns complex nested structure)
      const rows = data.Rows?.Row || [];
      const totals = this.extractAgingTotals(rows);
      
      return {
        asOfDate: date,
        totalAR: totals.total,
        current: totals.current,
        days1to30: totals.days1to30,
        days31to60: totals.days31to60,
        days61to90: totals.days61to90,
        days90plus: totals.days90plus
      };
    } catch (error) {
      console.error('Error fetching AR aging from QuickBooks:', error);
      throw error;
    }
  }
  
  /**
   * Get Accounts Payable Aging Report
   */
  async getAPAgingReport(asOfDate?: Date): Promise<APAgingData> {
    try {
      const date = asOfDate || new Date();
      const dateStr = date.toISOString().split('T')[0];
      
      // QuickBooks API for AP Aging Summary report
      const response = await this.makeRequest(
        `/reports/AgedPayables?as_of_date=${dateStr}&aging_period=30&minorversion=65`
      );
      const data = await response.json();
      this.assertAgingReportAsOfDate(data, date, 'Aged payables');
      
      const rows = data.Rows?.Row || [];
      const totals = this.extractAgingTotals(rows);
      
      return {
        asOfDate: date,
        totalAP: totals.total,
        current: totals.current,
        days1to30: totals.days1to30,
        days31to60: totals.days31to60,
        days61to90: totals.days61to90,
        days90plus: totals.days90plus
      };
    } catch (error) {
      console.error('Error fetching AP aging from QuickBooks:', error);
      throw error;
    }
  }
  
  /**
   * Get customer sales data for a date range
   */
  async getCustomerSales(startDate: Date, endDate: Date): Promise<CustomerSalesData[]> {
    try {
      // Query for invoices and sales receipts in the date range.
      // Many QBO companies post direct sales as SalesReceipt instead of Invoice.
      const startStr = startDate.toISOString().split('T')[0];
      const endStr = endDate.toISOString().split('T')[0];

      const invoiceQuery = `SELECT * FROM Invoice WHERE TxnDate >= '${startStr}' AND TxnDate <= '${endStr}'`;
      const salesReceiptQuery = `SELECT * FROM SalesReceipt WHERE TxnDate >= '${startStr}' AND TxnDate <= '${endStr}'`;
      const [invoiceResponse, salesReceiptResponse] = await Promise.all([
        this.makeRequest(`/query?query=${encodeURIComponent(invoiceQuery)}`),
        this.makeRequest(`/query?query=${encodeURIComponent(salesReceiptQuery)}`),
      ]);
      const [invoiceData, salesReceiptData] = await Promise.all([
        invoiceResponse.json(),
        salesReceiptResponse.json(),
      ]);

      const invoices = invoiceData.QueryResponse?.Invoice || [];
      const salesReceipts = salesReceiptData.QueryResponse?.SalesReceipt || [];
      const salesDocuments = [...invoices, ...salesReceipts];
      
      // Group by customer
      const customerMap = new Map<string, CustomerSalesData>();
      
      salesDocuments.forEach((saleDoc: unknown) => {
        const saleDocRecord = this.asRecord(saleDoc);
        const customerRef = this.asRecord(saleDocRecord.CustomerRef);
        const customerId = String(customerRef.value || 'unknown');
        const customerName = String(customerRef.name || 'Unknown');
        const amount = Number(saleDocRecord.TotalAmt || 0);
        
        if (!customerMap.has(customerId)) {
          customerMap.set(customerId, {
            customerId,
            customerName,
            revenue: 0,
            invoiceCount: 0,
            avgInvoiceSize: 0,
            period: endDate
          });
        }
        
        const customer = customerMap.get(customerId)!;
        customer.revenue += amount;
        customer.invoiceCount += 1;
      });
      
      // Calculate averages
      const results = Array.from(customerMap.values());
      results.forEach(customer => {
        customer.avgInvoiceSize = customer.invoiceCount > 0 
          ? customer.revenue / customer.invoiceCount 
          : 0;
      });
      
      return results;
    } catch (error) {
      console.error('Error fetching customer sales from QuickBooks:', error);
      throw error;
    }
  }

  private async getCustomerSalesDailyBuckets(
    startDate: Date,
    endDate: Date
  ): Promise<Array<{ snapshotDate: Date; rows: CustomerSalesData[] }>> {
    const startStr = this.formatDate(startDate);
    const endStr = this.formatDate(endDate);
    const invoiceQuery = `SELECT * FROM Invoice WHERE TxnDate >= '${startStr}' AND TxnDate <= '${endStr}'`;
    const salesReceiptQuery = `SELECT * FROM SalesReceipt WHERE TxnDate >= '${startStr}' AND TxnDate <= '${endStr}'`;
    const [invoiceResponse, salesReceiptResponse] = await Promise.all([
      this.makeRequest(`/query?query=${encodeURIComponent(invoiceQuery)}&minorversion=65`),
      this.makeRequest(`/query?query=${encodeURIComponent(salesReceiptQuery)}&minorversion=65`),
    ]);
    const [invoiceData, salesReceiptData] = await Promise.all([
      invoiceResponse.json(),
      salesReceiptResponse.json(),
    ]);
    const invoices = invoiceData.QueryResponse?.Invoice || [];
    const salesReceipts = salesReceiptData.QueryResponse?.SalesReceipt || [];
    const documents = [...invoices, ...salesReceipts];

    const byDateAndCustomer = new Map<string, Map<string, CustomerSalesData>>();

    for (const invoice of documents) {
      const txnDateRaw = typeof invoice?.TxnDate === 'string' ? invoice.TxnDate : '';
      const txnDate = this.tryParseDateString(txnDateRaw);
      if (!txnDate) continue;
      const dayKey = this.formatDate(txnDate);

      const customerId = String(invoice?.CustomerRef?.value || '');
      const customerName = String(invoice?.CustomerRef?.name || 'Unknown');
      const amount = Number(invoice?.TotalAmt || 0);
      const customerKey = `${customerId}::${customerName}`;

      if (!byDateAndCustomer.has(dayKey)) byDateAndCustomer.set(dayKey, new Map());
      const byCustomer = byDateAndCustomer.get(dayKey)!;
      if (!byCustomer.has(customerKey)) {
        byCustomer.set(customerKey, {
          customerId: customerId || undefined,
          customerName,
          revenue: 0,
          invoiceCount: 0,
          avgInvoiceSize: 0,
          period: txnDate,
        });
      }

      const row = byCustomer.get(customerKey)!;
      row.revenue += amount;
      row.invoiceCount += 1;
    }

    const results: Array<{ snapshotDate: Date; rows: CustomerSalesData[] }> = [];
    const sortedDays = Array.from(byDateAndCustomer.keys()).sort();
    for (const dayKey of sortedDays) {
      const snapshotDate = this.normalizeDay(new Date(`${dayKey}T00:00:00`));
      const rows = Array.from(byDateAndCustomer.get(dayKey)!.values()).map((row) => ({
        ...row,
        avgInvoiceSize: row.invoiceCount > 0 ? row.revenue / row.invoiceCount : 0,
        period: snapshotDate,
      }));
      results.push({ snapshotDate, rows });
    }
    return results;
  }

  private extractQueryRows(responseJson: unknown, entity: string): unknown[] {
    const queryResponse = this.asRecord(responseJson).QueryResponse;
    if (!queryResponse || typeof queryResponse !== 'object') return [];
    const queryRecord = this.asRecord(queryResponse);
    const direct = queryRecord[entity];
    if (Array.isArray(direct)) return direct;
    if (direct && typeof direct === 'object') return [direct];
    const firstArray = Object.values(queryRecord).find((value) => Array.isArray(value));
    return Array.isArray(firstArray) ? firstArray : [];
  }

  private async runPagedEntityQuery(entity: string, whereClause: string): Promise<unknown[]> {
    const allRows: unknown[] = [];
    const pageSize = 1000;
    let startPosition = 1;

    while (true) {
      const query = `SELECT * FROM ${entity} ${whereClause} STARTPOSITION ${startPosition} MAXRESULTS ${pageSize}`;
      const response = await this.makeRequest(`/query?query=${encodeURIComponent(query)}&minorversion=65`);
      const data = await response.json();
      const rows = this.extractQueryRows(data, entity);
      if (!rows.length) break;
      allRows.push(...rows);
      if (rows.length < pageSize) break;
      startPosition += pageSize;
    }

    return allRows;
  }

  private computeAgingBuckets(amountDue: number, dueDate: Date | null, asOfDate: Date) {
    const safeAmount = Math.max(0, Number(amountDue || 0));
    const normalizedAsOf = this.normalizeDay(asOfDate);
    const normalizedDue = dueDate ? this.normalizeDay(dueDate) : null;
    if (!normalizedDue) {
      return { current: safeAmount, days1to30: 0, days31to60: 0, days61to90: 0, days90plus: 0 };
    }

    const dayDiff = Math.floor((normalizedAsOf.getTime() - normalizedDue.getTime()) / (24 * 60 * 60 * 1000));
    if (dayDiff <= 0) return { current: safeAmount, days1to30: 0, days31to60: 0, days61to90: 0, days90plus: 0 };
    if (dayDiff <= 30) return { current: 0, days1to30: safeAmount, days31to60: 0, days61to90: 0, days90plus: 0 };
    if (dayDiff <= 60) return { current: 0, days1to30: 0, days31to60: safeAmount, days61to90: 0, days90plus: 0 };
    if (dayDiff <= 90) return { current: 0, days1to30: 0, days31to60: 0, days61to90: safeAmount, days90plus: 0 };
    return { current: 0, days1to30: 0, days31to60: 0, days61to90: 0, days90plus: safeAmount };
  }

  private isCurrentDaySnapshot(asOfDate: Date): boolean {
    return this.normalizeDay(asOfDate).getTime() === this.normalizeDay(new Date()).getTime();
  }

  private linkedTransactionApplications(
    transaction: unknown,
    targetType: 'invoice' | 'bill'
  ): Array<{ transactionId: string; amount: number }> {
    const record = this.asRecord(transaction);
    if (!Array.isArray(record.Line)) return [];
    return record.Line.flatMap((line: unknown) => {
      const lineRecord = this.asRecord(line);
      const lineAmount = Number(lineRecord.Amount || 0);
      const linked = Array.isArray(lineRecord.LinkedTxn) ? lineRecord.LinkedTxn : [];
      return linked
        .map((entry: unknown) => {
          const linkedRecord = this.asRecord(entry);
          if (String(linkedRecord.TxnType || '').trim().toLowerCase() !== targetType) return null;
          const transactionId = String(linkedRecord.TxnId || '').trim();
          if (!transactionId) return null;
          const linkedAmount = Number(linkedRecord.Amount);
          return {
            transactionId,
            amount: Number.isFinite(linkedAmount) && linkedAmount > 0 ? linkedAmount : lineAmount,
          };
        })
        .filter((entry): entry is { transactionId: string; amount: number } => Boolean(entry) && entry.amount > 0);
    });
  }

  /**
   * QuickBooks may repeat a transaction in a paged response. Retain one row
   * per QBO transaction ID before calculating an as-of open balance.
   */
  private uniqueQboTransactions(transactions: unknown[]): unknown[] {
    const seen = new Set<string>();
    return transactions.filter((transaction, index) => {
      const id = String(this.asRecord(transaction).Id || '').trim();
      const key = id || `missing-id-${index}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  private async syncARTransactionFacts(
    startDate: Date,
    asOfDate: Date,
    frequency: 'daily' | 'weekly' | 'monthly',
    options?: { includePayments?: boolean; rebuildAgingSnapshot?: boolean }
  ): Promise<number> {
    const includePayments = options?.includePayments !== false;
    const startStr = this.formatDate(startDate);
    const endStr = this.formatDate(asOfDate);
    const [invoices, payments, creditMemos, refundReceipts] = await Promise.all([
      this.runPagedEntityQuery('Invoice', `WHERE TxnDate <= '${endStr}'`),
      this.runPagedEntityQuery('Payment', `WHERE TxnDate <= '${endStr}'`),
      this.runPagedEntityQuery('CreditMemo', `WHERE TxnDate <= '${endStr}'`),
      this.runPagedEntityQuery('RefundReceipt', `WHERE TxnDate <= '${endStr}'`),
    ]);
    const appliedByInvoiceId = new Map<string, number>();
    for (const transaction of [...payments, ...creditMemos]) {
      for (const application of this.linkedTransactionApplications(transaction, 'invoice')) {
        appliedByInvoiceId.set(
          application.transactionId,
          (appliedByInvoiceId.get(application.transactionId) || 0) + application.amount
        );
      }
    }
    const openInvoices = this.uniqueQboTransactions(invoices)
      .map((invoice: unknown) => {
        const record = this.asRecord(invoice);
        const originalAmount = Number(record.TotalAmt || 0);
        const appliedAmount = appliedByInvoiceId.get(String(record.Id || '').trim()) || 0;
        return { invoice, amountDue: Math.max(0, originalAmount - appliedAmount) };
      })
      .filter(({ amountDue }) => amountDue > 0.0001);

    await prisma.aROpenInvoiceSnapshot.deleteMany({
      where: { companyId: this.config.companyId, frequency, snapshotDate: asOfDate },
    });

    const invoiceNumberCounts = new Map<string, number>();
    const openRows = openInvoices.map(({ invoice, amountDue }, index: number) => {
      const invoiceRecord = this.asRecord(invoice);
      const customerRef = this.asRecord(invoiceRecord.CustomerRef);
      const currencyRef = this.asRecord(invoiceRecord.CurrencyRef);
      const customerName = customerRef.name ? String(customerRef.name) : `Unknown Customer ${index + 1}`;
      const invoiceNoBase = String(invoiceRecord.DocNumber || invoiceRecord.Id || `INV-${index + 1}`);
      const invoiceNumberKey = `${customerName}\u0000${invoiceNoBase}`;
      const duplicateCount = invoiceNumberCounts.get(invoiceNumberKey) || 0;
      invoiceNumberCounts.set(invoiceNumberKey, duplicateCount + 1);
      const invoiceNo =
        duplicateCount > 0 ? `${invoiceNoBase} [QBO ${String(invoiceRecord.Id || index + 1)}]` : invoiceNoBase;
      const amountDueHome = amountDue;
      const dueDate = this.tryParseDateString(String(invoiceRecord.DueDate || invoiceRecord.TxnDate || ''));
      const buckets = this.computeAgingBuckets(amountDueHome, dueDate, asOfDate);
      return {
        companyId: this.config.companyId,
        snapshotDate: asOfDate,
        frequency,
        customerId: customerRef.value ? String(customerRef.value) : null,
        customerName,
        invoiceNo,
        invoiceDate: this.tryParseDateString(String(invoiceRecord.TxnDate || '')),
        dueDate,
        status: amountDueHome > 0 ? 'OPEN' : 'CLOSED',
        currencyCode: currencyRef.value ? String(currencyRef.value) : null,
        amountCurrency: Number(invoiceRecord.TotalAmt || amountDueHome || 0),
        amountHome: Number(invoiceRecord.TotalAmt || amountDueHome || 0),
        amountDueHome,
        current: buckets.current,
        days1to30: buckets.days1to30,
        days31to60: buckets.days31to60,
        days61to90: buckets.days61to90,
        days90plus: buckets.days90plus,
        sourcePlatform: 'QUICKBOOKS',
        sourceProgram: 'QBO_QUERY',
        sourceTransaction: 'INVOICE',
        cono: null,
        divi: null,
      };
    });
    if (openRows.length) {
      await prisma.aROpenInvoiceSnapshot.createMany({ data: openRows });
    }
    if (options?.rebuildAgingSnapshot) {
      const totals = openRows.reduce(
        (sum, row) => ({
          totalAR: sum.totalAR + row.amountDueHome,
          current: sum.current + (row.current || 0),
          days1to30: sum.days1to30 + (row.days1to30 || 0),
          days31to60: sum.days31to60 + (row.days31to60 || 0),
          days61to90: sum.days61to90 + (row.days61to90 || 0),
          days90plus: sum.days90plus + (row.days90plus || 0),
        }),
        { totalAR: 0, current: 0, days1to30: 0, days31to60: 0, days61to90: 0, days90plus: 0 }
      );
      await prisma.aRAgingSnapshot.upsert({
        where: {
          companyId_snapshotDate_frequency: { companyId: this.config.companyId, snapshotDate: asOfDate, frequency },
        },
        update: totals,
        create: { companyId: this.config.companyId, snapshotDate: asOfDate, frequency, ...totals },
      });
    }

    if (!includePayments) {
      await prisma.aRPaymentFact.deleteMany({
        where: { companyId: this.config.companyId, paymentDate: { gte: startDate, lte: asOfDate } },
      });
      return openRows.length;
    }

    await prisma.aRPaymentFact.deleteMany({
      where: { companyId: this.config.companyId, paymentDate: { gte: startDate, lte: asOfDate } },
    });
    const paymentRows = payments
      .filter((payment: unknown) => {
        const paymentDate = this.tryParseDateString(String(this.asRecord(payment).TxnDate || ''));
        return Boolean(paymentDate && paymentDate >= startDate);
      })
      .map((payment: unknown, index: number) => {
        const paymentRecord = this.asRecord(payment);
        const customerRef = this.asRecord(paymentRecord.CustomerRef);
        const currencyRef = this.asRecord(paymentRecord.CurrencyRef);
        const paymentDate = this.tryParseDateString(String(paymentRecord.TxnDate || ''));
        if (!paymentDate) return null;
        const linked = Array.isArray(paymentRecord.Line)
          ? paymentRecord.Line.flatMap((line: unknown) => {
              const lineRecord = this.asRecord(line);
              return Array.isArray(lineRecord.LinkedTxn) ? lineRecord.LinkedTxn : [];
            })
          : [];
        const linkedInvoice = linked.find((tx: unknown) => String(this.asRecord(tx).TxnType || '').toLowerCase() === 'invoice');
        const linkedInvoiceRecord = linkedInvoice ? this.asRecord(linkedInvoice) : {};
        return {
          companyId: this.config.companyId,
          paymentDate,
          customerId: customerRef.value ? String(customerRef.value) : null,
          customerName: customerRef.name ? String(customerRef.name) : `Unknown Customer ${index + 1}`,
          invoiceNo: linkedInvoiceRecord.TxnId ? String(linkedInvoiceRecord.TxnId) : null,
          currencyCode: currencyRef.value ? String(currencyRef.value) : null,
          paidAmountCurrency: Number(paymentRecord.TotalAmt || 0),
          paidAmountHome: Number(paymentRecord.TotalAmt || 0),
          sourcePlatform: 'QUICKBOOKS',
          sourceProgram: 'QBO_QUERY',
          sourceTransaction: 'PAYMENT',
          cono: null,
          divi: null,
        };
      })
      .filter((row): row is NonNullable<typeof row> => Boolean(row) && Number.isFinite(row.paidAmountHome));
    if (paymentRows.length) {
      await prisma.aRPaymentFact.createMany({ data: paymentRows });
    }
    const creditMemoRows = creditMemos
      .filter((creditMemo: unknown) => {
        const creditDate = this.tryParseDateString(String(this.asRecord(creditMemo).TxnDate || ''));
        return Boolean(creditDate && creditDate >= startDate);
      })
      .map((creditMemo: unknown, index: number) => {
        const creditMemoRecord = this.asRecord(creditMemo);
        const customerRef = this.asRecord(creditMemoRecord.CustomerRef);
        const currencyRef = this.asRecord(creditMemoRecord.CurrencyRef);
        const paymentDate = this.tryParseDateString(String(creditMemoRecord.TxnDate || ''));
        if (!paymentDate) return null;
        const linked = Array.isArray(creditMemoRecord.Line)
          ? creditMemoRecord.Line.flatMap((line: unknown) => {
              const lineRecord = this.asRecord(line);
              return Array.isArray(lineRecord.LinkedTxn) ? lineRecord.LinkedTxn : [];
            })
          : [];
        const linkedInvoice = linked.find((tx: unknown) => String(this.asRecord(tx).TxnType || '').toLowerCase() === 'invoice');
        const linkedInvoiceRecord = linkedInvoice ? this.asRecord(linkedInvoice) : {};
        return {
          companyId: this.config.companyId,
          paymentDate,
          customerId: customerRef.value ? String(customerRef.value) : null,
          customerName: customerRef.name ? String(customerRef.name) : `Unknown Customer ${index + 1}`,
          invoiceNo: linkedInvoiceRecord.TxnId ? String(linkedInvoiceRecord.TxnId) : null,
          currencyCode: currencyRef.value ? String(currencyRef.value) : null,
          paidAmountCurrency: Number(creditMemoRecord.TotalAmt || 0),
          paidAmountHome: Number(creditMemoRecord.TotalAmt || 0),
          sourcePlatform: 'QUICKBOOKS',
          sourceProgram: 'QBO_QUERY',
          sourceTransaction: 'CREDIT_MEMO',
          cono: null,
          divi: null,
        };
      })
      .filter((row): row is NonNullable<typeof row> => Boolean(row) && Number.isFinite(row.paidAmountHome));
    if (creditMemoRows.length) {
      await prisma.aRPaymentFact.createMany({ data: creditMemoRows });
    }
    const refundRows = refundReceipts
      .filter((refund: unknown) => {
        const refundDate = this.tryParseDateString(String(this.asRecord(refund).TxnDate || ''));
        return Boolean(refundDate && refundDate >= startDate);
      })
      .map((refund: unknown, index: number) => {
        const refundRecord = this.asRecord(refund);
        const customerRef = this.asRecord(refundRecord.CustomerRef);
        const currencyRef = this.asRecord(refundRecord.CurrencyRef);
        const paymentDate = this.tryParseDateString(String(refundRecord.TxnDate || ''));
        if (!paymentDate) return null;
        return {
          companyId: this.config.companyId,
          paymentDate,
          customerId: customerRef.value ? String(customerRef.value) : null,
          customerName: customerRef.name ? String(customerRef.name) : `Unknown Customer ${index + 1}`,
          invoiceNo: null,
          currencyCode: currencyRef.value ? String(currencyRef.value) : null,
          paidAmountCurrency: Number(refundRecord.TotalAmt || 0),
          paidAmountHome: Number(refundRecord.TotalAmt || 0),
          sourcePlatform: 'QUICKBOOKS',
          sourceProgram: 'QBO_QUERY',
          sourceTransaction: 'REFUND_RECEIPT',
          cono: null,
          divi: null,
        };
      })
      .filter((row): row is NonNullable<typeof row> => Boolean(row) && Number.isFinite(row.paidAmountHome));
    if (refundRows.length) {
      await prisma.aRPaymentFact.createMany({ data: refundRows });
    }

    return openRows.length + paymentRows.length + creditMemoRows.length + refundRows.length;
  }

  private async syncAPTransactionFacts(
    startDate: Date,
    asOfDate: Date,
    frequency: 'daily' | 'weekly' | 'monthly',
    options?: { includePayments?: boolean; rebuildAgingSnapshot?: boolean }
  ): Promise<number> {
    const apOpenBillSnapshot = this.getAPOpenBillSnapshotDelegate();
    const apPaymentFact = this.getAPPaymentFactDelegate();
    const includePayments = options?.includePayments !== false;
    const startStr = this.formatDate(startDate);
    const endStr = this.formatDate(asOfDate);
    const [bills, billPayments, vendorCredits] = await Promise.all([
      this.runPagedEntityQuery('Bill', `WHERE TxnDate <= '${endStr}'`),
      this.runPagedEntityQuery('BillPayment', `WHERE TxnDate <= '${endStr}'`),
      this.runPagedEntityQuery('VendorCredit', `WHERE TxnDate <= '${endStr}'`),
    ]);
    const appliedByBillId = new Map<string, number>();
    for (const transaction of [...billPayments, ...vendorCredits]) {
      for (const application of this.linkedTransactionApplications(transaction, 'bill')) {
        appliedByBillId.set(
          application.transactionId,
          (appliedByBillId.get(application.transactionId) || 0) + application.amount
        );
      }
    }
    const openBills = this.uniqueQboTransactions(bills)
      .map((bill: unknown) => {
        const record = this.asRecord(bill);
        const originalAmount = Number(record.TotalAmt || 0);
        const appliedAmount = appliedByBillId.get(String(record.Id || '').trim()) || 0;
        return { bill, amountDue: Math.max(0, originalAmount - appliedAmount) };
      })
      .filter(({ amountDue }) => amountDue > 0.0001);

    await apOpenBillSnapshot.deleteMany({
      where: { companyId: this.config.companyId, frequency, snapshotDate: asOfDate },
    });

    const billNumberCounts = new Map<string, number>();
    const openRows = openBills.map(({ bill, amountDue }, index: number) => {
      const billRecord = this.asRecord(bill);
      const vendorRef = this.asRecord(billRecord.VendorRef);
      const currencyRef = this.asRecord(billRecord.CurrencyRef);
      const vendorName = vendorRef.name ? String(vendorRef.name) : `Unknown Vendor ${index + 1}`;
      const billNoBase = String(billRecord.DocNumber || billRecord.Id || `BILL-${index + 1}`);
      const billNumberKey = `${vendorName}\u0000${billNoBase}`;
      const duplicateCount = billNumberCounts.get(billNumberKey) || 0;
      billNumberCounts.set(billNumberKey, duplicateCount + 1);
      const billNo = duplicateCount > 0 ? `${billNoBase} [QBO ${String(billRecord.Id || index + 1)}]` : billNoBase;
      const amountDueHome = amountDue;
      const dueDate = this.tryParseDateString(String(billRecord.DueDate || billRecord.TxnDate || ''));
      const buckets = this.computeAgingBuckets(amountDueHome, dueDate, asOfDate);
      return {
        companyId: this.config.companyId,
        snapshotDate: asOfDate,
        frequency,
        vendorId: vendorRef.value ? String(vendorRef.value) : null,
        vendorName,
        billNo,
        billDate: this.tryParseDateString(String(billRecord.TxnDate || '')),
        dueDate,
        status: amountDueHome > 0 ? 'OPEN' : 'CLOSED',
        currencyCode: currencyRef.value ? String(currencyRef.value) : null,
        amountCurrency: Number(billRecord.TotalAmt || amountDueHome || 0),
        amountHome: Number(billRecord.TotalAmt || amountDueHome || 0),
        amountDueHome,
        current: buckets.current,
        days1to30: buckets.days1to30,
        days31to60: buckets.days31to60,
        days61to90: buckets.days61to90,
        days90plus: buckets.days90plus,
        sourcePlatform: 'QUICKBOOKS',
        sourceProgram: 'QBO_QUERY',
        sourceTransaction: 'BILL',
        cono: null,
        divi: null,
      };
    });
    if (openRows.length) {
      await apOpenBillSnapshot.createMany({ data: openRows });
    }
    if (options?.rebuildAgingSnapshot) {
      const totals = openRows.reduce(
        (sum, row) => ({
          totalAP: sum.totalAP + row.amountDueHome,
          current: sum.current + (row.current || 0),
          days1to30: sum.days1to30 + (row.days1to30 || 0),
          days31to60: sum.days31to60 + (row.days31to60 || 0),
          days61to90: sum.days61to90 + (row.days61to90 || 0),
          days90plus: sum.days90plus + (row.days90plus || 0),
        }),
        { totalAP: 0, current: 0, days1to30: 0, days31to60: 0, days61to90: 0, days90plus: 0 }
      );
      await prisma.aPAgingSnapshot.upsert({
        where: {
          companyId_snapshotDate_frequency: { companyId: this.config.companyId, snapshotDate: asOfDate, frequency },
        },
        update: totals,
        create: { companyId: this.config.companyId, snapshotDate: asOfDate, frequency, ...totals },
      });
    }

    if (!includePayments) {
      await apPaymentFact.deleteMany({
        where: { companyId: this.config.companyId, paymentDate: { gte: startDate, lte: asOfDate } },
      });
      return openRows.length;
    }

    await apPaymentFact.deleteMany({
      where: { companyId: this.config.companyId, paymentDate: { gte: startDate, lte: asOfDate } },
    });
    const paymentRows = billPayments
      .filter((payment: unknown) => {
        const paymentDate = this.tryParseDateString(String(this.asRecord(payment).TxnDate || ''));
        return Boolean(paymentDate && paymentDate >= startDate);
      })
      .map((payment: unknown, index: number) => {
        const paymentRecord = this.asRecord(payment);
        const currencyRef = this.asRecord(paymentRecord.CurrencyRef);
        const paymentDate = this.tryParseDateString(String(paymentRecord.TxnDate || ''));
        if (!paymentDate) return null;
        const linked = Array.isArray(paymentRecord.Line)
          ? paymentRecord.Line.flatMap((line: unknown) => {
              const lineRecord = this.asRecord(line);
              return Array.isArray(lineRecord.LinkedTxn) ? lineRecord.LinkedTxn : [];
            })
          : [];
        const linkedBill = linked.find((tx: unknown) => String(this.asRecord(tx).TxnType || '').toLowerCase() === 'bill');
        const linkedBillRecord = linkedBill ? this.asRecord(linkedBill) : {};
        const vendorRef = this.asRecord(paymentRecord.VendorRef || paymentRecord.PayeeRef);
        const vendorName = vendorRef?.name ? String(vendorRef.name) : `Unknown Vendor ${index + 1}`;
        const paidAmountHome = Number(paymentRecord.TotalAmt || 0);
        return {
          companyId: this.config.companyId,
          paymentDate,
          vendorId: vendorRef?.value ? String(vendorRef.value) : null,
          vendorName,
          billNo: linkedBillRecord.TxnId ? String(linkedBillRecord.TxnId) : null,
          currencyCode: currencyRef.value ? String(currencyRef.value) : null,
          paidAmountCurrency: paidAmountHome,
          paidAmountHome,
          sourceItemId: paymentRecord.Id
            ? `qbo|BillPayment|${String(paymentRecord.Id)}`
            : `qbo|BillPayment|${paymentDate.toISOString()}|${vendorName}|${paidAmountHome}|${index}`,
          sourcePlatform: 'QUICKBOOKS',
          sourceProgram: 'QBO_QUERY',
          sourceTransaction: 'BILL_PAYMENT',
          cono: null,
          divi: null,
        };
      })
      .filter((row): row is NonNullable<typeof row> => Boolean(row) && Number.isFinite(row.paidAmountHome));
    if (paymentRows.length) {
      await apPaymentFact.createMany({ data: paymentRows, skipDuplicates: true });
    }
    const vendorCreditRows = vendorCredits
      .filter((credit: unknown) => {
        const creditDate = this.tryParseDateString(String(this.asRecord(credit).TxnDate || ''));
        return Boolean(creditDate && creditDate >= startDate);
      })
      .map((credit: unknown, index: number) => {
        const creditRecord = this.asRecord(credit);
        const vendorRef = this.asRecord(creditRecord.VendorRef);
        const currencyRef = this.asRecord(creditRecord.CurrencyRef);
        const paymentDate = this.tryParseDateString(String(creditRecord.TxnDate || ''));
        if (!paymentDate) return null;
        const linked = Array.isArray(creditRecord.Line)
          ? creditRecord.Line.flatMap((line: unknown) => {
              const lineRecord = this.asRecord(line);
              return Array.isArray(lineRecord.LinkedTxn) ? lineRecord.LinkedTxn : [];
            })
          : [];
        const linkedBill = linked.find((tx: unknown) => String(this.asRecord(tx).TxnType || '').toLowerCase() === 'bill');
        const linkedBillRecord = linkedBill ? this.asRecord(linkedBill) : {};
        const vendorName = vendorRef.name ? String(vendorRef.name) : `Unknown Vendor ${index + 1}`;
        const paidAmountHome = Number(creditRecord.TotalAmt || 0);
        return {
          companyId: this.config.companyId,
          paymentDate,
          vendorId: vendorRef.value ? String(vendorRef.value) : null,
          vendorName,
          billNo: linkedBillRecord.TxnId ? String(linkedBillRecord.TxnId) : null,
          currencyCode: currencyRef.value ? String(currencyRef.value) : null,
          paidAmountCurrency: paidAmountHome,
          paidAmountHome,
          sourceItemId: creditRecord.Id
            ? `qbo|VendorCredit|${String(creditRecord.Id)}`
            : `qbo|VendorCredit|${paymentDate.toISOString()}|${vendorName}|${paidAmountHome}|${index}`,
          sourcePlatform: 'QUICKBOOKS',
          sourceProgram: 'QBO_QUERY',
          sourceTransaction: 'VENDOR_CREDIT',
          cono: null,
          divi: null,
        };
      })
      .filter((row): row is NonNullable<typeof row> => Boolean(row) && Number.isFinite(row.paidAmountHome));
    if (vendorCreditRows.length) {
      await apPaymentFact.createMany({ data: vendorCreditRows, skipDuplicates: true });
    }

    return openRows.length + paymentRows.length + vendorCreditRows.length;
  }

  /**
   * Retains QBO's purchase document lines independently of AP aging/payment
   * facts. These records drive vendor order, purchased-item catalog, and
   * posted-spend reporting; payments are deliberately excluded from spend.
   */
  private async syncVendorPurchaseReporting(
    startDate: Date,
    asOfDate: Date
  ): Promise<{ recordsCreated: number; errors: string[] }> {
    // Existing QBO connections may have completed their general operational
    // backfill before purchase-line reporting was introduced. Seed this new
    // dataset with three years on its first run; later syncs use the normal
    // rolling/backfill window supplied by the orchestrator.
    const hasPurchaseHistory = await prisma.qboVendorPurchaseLine.findFirst({
      where: { companyId: this.config.companyId },
      select: { id: true },
    });
    const purchaseStartDate = hasPurchaseHistory
      ? startDate
      : new Date(Date.UTC(asOfDate.getUTCFullYear() - 3, asOfDate.getUTCMonth(), asOfDate.getUTCDate()));
    const startStr = this.formatDate(purchaseStartDate);
    const endStr = this.formatDate(asOfDate);
    const errors: string[] = [];
    const read = async (entity: string, whereClause: string): Promise<unknown[]> => {
      try {
        return await this.runPagedEntityQuery(entity, whereClause);
      } catch (error: unknown) {
        errors.push(`${entity} sync failed: ${this.errorMessage(error)}`);
        return [];
      }
    };

    const [vendors, items] = await Promise.all([
      read('Vendor', ''),
      read('Item', ''),
    ]);

    const itemById = new Map<string, Record<string, unknown>>();
    const itemRows = this.uniqueQboTransactions(items)
      .map((item) => {
        const row = this.asRecord(item);
        const itemId = String(row.Id || '').trim();
        if (!itemId) return null;
        itemById.set(itemId, row);
        const expenseAccount = this.asRecord(row.ExpenseAccountRef);
        return {
          companyId: this.config.companyId,
          itemId,
          itemName: String(row.Name || itemId),
          sku: typeof row.Sku === 'string' && row.Sku.trim() ? row.Sku.trim() : null,
          itemType: typeof row.Type === 'string' && row.Type.trim() ? row.Type.trim() : null,
          active: row.Active !== false,
          purchaseCost: Number.isFinite(Number(row.PurchaseCost)) ? Number(row.PurchaseCost) : null,
          expenseAccountId: expenseAccount.value ? String(expenseAccount.value) : null,
          expenseAccountName: expenseAccount.name ? String(expenseAccount.name) : null,
        };
      })
      .filter(Boolean);
    const vendorRows = this.uniqueQboTransactions(vendors)
      .map((vendor) => {
        const row = this.asRecord(vendor);
        const vendorId = String(row.Id || '').trim();
        if (!vendorId) return null;
        const term = this.asRecord(row.TermRef);
        return {
          companyId: this.config.companyId,
          vendorId,
          vendorName: String(row.DisplayName || row.CompanyName || vendorId),
          active: row.Active !== false,
          termsName: term.name ? String(term.name) : null,
        };
      })
      .filter(Boolean);

    // Replace complete QBO master snapshots only after both source requests
    // succeeded, so a transient API failure cannot erase a usable catalog.
    if (!errors.length) {
      await prisma.$transaction([
        prisma.qboVendorMaster.deleteMany({ where: { companyId: this.config.companyId } }),
        prisma.qboItemMaster.deleteMany({ where: { companyId: this.config.companyId } }),
        ...(vendorRows.length ? [prisma.qboVendorMaster.createMany({ data: vendorRows })] : []),
        ...(itemRows.length ? [prisma.qboItemMaster.createMany({ data: itemRows })] : []),
      ]);
    }

    const documentWhere = `WHERE TxnDate >= '${startStr}' AND TxnDate <= '${endStr}'`;
    const [purchaseOrders, bills, purchases, vendorCredits] = await Promise.all([
      read('PurchaseOrder', documentWhere),
      read('Bill', documentWhere),
      read('Purchase', documentWhere),
      read('VendorCredit', documentWhere),
    ]);
    const documents: Array<{ type: string; sign: number; rows: unknown[] }> = [
      { type: 'PURCHASE_ORDER', sign: 1, rows: purchaseOrders },
      { type: 'BILL', sign: 1, rows: bills },
      { type: 'PURCHASE', sign: 1, rows: purchases },
      { type: 'VENDOR_CREDIT', sign: -1, rows: vendorCredits },
    ];
    const lines: Array<Record<string, unknown>> = [];
    for (const document of documents) {
      for (const transaction of this.uniqueQboTransactions(document.rows)) {
        const record = this.asRecord(transaction);
        const transactionId = String(record.Id || '').trim();
        const transactionDate = this.tryParseDateString(String(record.TxnDate || ''));
        if (!transactionId || !transactionDate) continue;
        const vendor = this.asRecord(record.VendorRef || record.EntityRef);
        const currency = this.asRecord(record.CurrencyRef);
        const department = this.asRecord(record.DepartmentRef);
        const transactionLines = Array.isArray(record.Line) ? record.Line : [];
        transactionLines.forEach((value: unknown, index: number) => {
          const line = this.asRecord(value);
          const detail = this.asRecord(
            line.ItemBasedExpenseLineDetail ||
            line.AccountBasedExpenseLineDetail ||
            line.PurchaseOrderItemLineDetail
          );
          // Ignore subtotal, description-only, and linked-transaction lines.
          if (!Object.keys(detail).length) return;
          const item = this.asRecord(detail.ItemRef);
          const account = this.asRecord(detail.AccountRef);
          const itemId = item.value ? String(item.value) : null;
          const itemMaster = itemId ? itemById.get(itemId) : undefined;
          const masterExpenseAccount = this.asRecord(itemMaster?.ExpenseAccountRef);
          const classRef = this.asRecord(detail.ClassRef);
          const amount = Number(line.Amount);
          if (!Number.isFinite(amount)) return;
          const quantity = Number(detail.Qty);
          const unitPrice = Number(detail.UnitPrice);
          lines.push({
            companyId: this.config.companyId,
            transactionId,
            lineId: String(line.Id || index + 1),
            transactionType: document.type,
            transactionDate,
            dueDate: this.tryParseDateString(String(record.DueDate || '')),
            documentNumber: record.DocNumber ? String(record.DocNumber) : null,
            transactionStatus: record.POStatus ? String(record.POStatus) : null,
            vendorId: vendor.value ? String(vendor.value) : null,
            vendorName: vendor.name ? String(vendor.name) : 'Unknown vendor',
            itemId,
            itemName: item.name ? String(item.name) : (itemMaster?.Name ? String(itemMaster.Name) : null),
            quantity: Number.isFinite(quantity) ? quantity : null,
            unitPrice: Number.isFinite(unitPrice) ? unitPrice : null,
            amount: Math.abs(amount) * document.sign,
            currencyCode: currency.value ? String(currency.value) : null,
            expenseAccountId: account.value ? String(account.value) : (masterExpenseAccount.value ? String(masterExpenseAccount.value) : null),
            expenseAccountName: account.name ? String(account.name) : (masterExpenseAccount.name ? String(masterExpenseAccount.name) : null),
            className: classRef.name ? String(classRef.name) : null,
            departmentName: department.name ? String(department.name) : null,
          });
        });
      }
    }

    await prisma.qboVendorPurchaseLine.deleteMany({
      where: {
        companyId: this.config.companyId,
        transactionDate: { gte: purchaseStartDate, lte: asOfDate },
      },
    });
    if (lines.length) {
      await prisma.qboVendorPurchaseLine.createMany({ data: lines, skipDuplicates: true });
    }
    return { recordsCreated: lines.length + itemRows.length + vendorRows.length, errors };
  }
  
  /**
   * Get product/item sales data for a date range
   */
  async getProductSales(startDate: Date, endDate: Date): Promise<ProductSalesData[]> {
    const totals = new Map<string, ProductSalesData>();
    for (const row of (await this.getDailyProductSales(startDate, endDate)).rows) {
      const key = row.itemId || row.itemName;
      const total = totals.get(key) || {
        itemId: row.itemId,
        itemName: row.itemName,
        sku: row.sku,
        quantitySold: 0,
        revenue: 0,
        cogs: undefined,
        period: endDate,
      };
      total.quantitySold += row.quantitySold;
      total.revenue += row.revenue;
      if (row.cogs != null) total.cogs = (total.cogs || 0) + row.cogs;
      totals.set(key, total);
    }
    return Array.from(totals.values()).map((row) => this.withProductMargin(row));
  }

  private withProductMargin<T extends { revenue: number; cogs?: number; grossMargin?: number; grossMarginPct?: number }>(row: T): T {
    if (row.cogs == null) return row;
    const grossMargin = row.revenue - row.cogs;
    return {
      ...row,
      grossMargin,
      grossMarginPct: row.revenue !== 0 ? (grossMargin / row.revenue) * 100 : undefined,
    };
  }

  /**
   * Per-item unit cost by month from QBO's Sales by Product/Service report
   * (`ItemSales`). For inventory items this is QBO's posted FIFO COGS, which
   * is not available on individual invoice lines.
   */
  private async getItemSalesUnitCosts(startDate: Date, endDate: Date): Promise<Map<string, number>> {
    const unitCosts = new Map<string, number>();
    let monthStart = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), 1));
    while (monthStart <= endDate) {
      const monthEnd = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 0));
      const rangeStart = monthStart < startDate ? startDate : monthStart;
      const rangeEnd = monthEnd > endDate ? endDate : monthEnd;
      const monthKey = this.formatDate(monthStart).slice(0, 7);
      const response = await this.makeRequest(
        `/reports/ItemSales?start_date=${this.formatDate(rangeStart)}&end_date=${this.formatDate(rangeEnd)}&minorversion=65`
      );
      const report = this.asRecord(await response.json());
      const columns = Array.isArray(this.asRecord(report.Columns).Column)
        ? (this.asRecord(report.Columns).Column as unknown[]).map((column) =>
            String(this.asRecord(column).ColTitle || '').trim().toLowerCase()
          )
        : [];
      const qtyIndex = columns.findIndex((title) => title === 'qty' || title === 'quantity');
      const cogsIndex = columns.findIndex((title) => title.includes('cogs') && !title.includes('avg'));
      if (qtyIndex >= 0 && cogsIndex >= 0) {
        const visit = (rows: unknown) => {
          const list = Array.isArray(this.asRecord(rows).Row) ? (this.asRecord(rows).Row as unknown[]) : [];
          for (const entry of list) {
            const row = this.asRecord(entry);
            if (row.Rows) visit(row.Rows);
            if (!Array.isArray(row.ColData)) continue;
            const cols = row.ColData as Array<Record<string, unknown>>;
            const itemId = String(cols[0]?.id || '').trim();
            const qty = this.parseMoney(cols[qtyIndex]?.value);
            const cogs = this.parseMoney(cols[cogsIndex]?.value);
            if (itemId && qty !== 0 && cogs !== 0) unitCosts.set(`${monthKey}|${itemId}`, cogs / qty);
          }
        };
        visit(report.Rows);
      }
      monthStart = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 1));
    }
    return unitCosts;
  }

  /**
   * Deposits are never product sales. Service items are labor and fees for
   * companies that also stock products; a company with no Inventory or
   * NonInventory items sells only service items, so those stay.
   */
  private getNonProductItemIds(items: unknown[]): Set<string> {
    const records = items.map((item) => this.asRecord(item));
    const sellsGoods = records.some((record) => ['Inventory', 'NonInventory'].includes(String(record.Type || '')));
    const ids = new Set<string>();
    for (const record of records) {
      const id = String(record.Id || '').trim();
      if (!id) continue;
      const type = String(record.Type || '');
      const name = String(record.FullyQualifiedName || record.Name || '');
      if (/\b(deposits?|retainers?|prepayments?)\b/i.test(name) || type === 'Category' || (sellsGoods && type === 'Service')) {
        ids.add(id);
      }
    }
    return ids;
  }

  /**
   * Item-level sales by transaction day from invoices, sales receipts, credit
   * memos, and refund receipts. Credit memos and refunds reduce quantity and
   * revenue. Cost uses QBO's monthly FIFO COGS per item when available and
   * otherwise the item's purchase cost.
   */
  private async getDailyProductSales(
    startDate: Date,
    endDate: Date
  ): Promise<{ rows: Array<ProductSalesData & { day: string }>; nonProductItemIds: Set<string> }> {
    const where = `WHERE TxnDate >= '${this.formatDate(startDate)}' AND TxnDate <= '${this.formatDate(endDate)}'`;
    const [items, invoices, salesReceipts, creditMemos, refundReceipts] = await Promise.all([
      this.runPagedEntityQuery('Item', ''),
      this.runPagedEntityQuery('Invoice', where),
      this.runPagedEntityQuery('SalesReceipt', where),
      this.runPagedEntityQuery('CreditMemo', where),
      this.runPagedEntityQuery('RefundReceipt', where),
    ]);
    let unitCosts = new Map<string, number>();
    try {
      unitCosts = await this.getItemSalesUnitCosts(startDate, endDate);
    } catch (error: unknown) {
      console.warn('QBO ItemSales COGS unavailable; using item purchase cost:', this.errorMessage(error));
    }

    const nonProductItemIds = this.getNonProductItemIds(items);
    const itemById = new Map<string, Record<string, unknown>>();
    for (const item of items) {
      const record = this.asRecord(item);
      const id = String(record.Id || '').trim();
      if (id) itemById.set(id, record);
    }

    const rows = new Map<string, ProductSalesData & { day: string }>();
    const addLine = (day: string, line: Record<string, unknown>, sign: number) => {
      const detail = this.asRecord(line.SalesItemLineDetail);
      const itemRef = this.asRecord(detail.ItemRef);
      const itemId = String(itemRef.value || '').trim();
      // QBO's built-in shipping line is freight, not a product sale.
      if (!itemId || itemId === 'SHIPPING_ITEM_ID' || nonProductItemIds.has(itemId)) return;
      const amount = Number(line.Amount);
      if (!Number.isFinite(amount)) return;
      const item = itemById.get(itemId) || {};
      const qty = Number(detail.Qty);
      const quantity = (Number.isFinite(qty) ? qty : 0) * sign;
      const revenue = amount * sign;
      const unitCost =
        unitCosts.get(`${day.slice(0, 7)}|${itemId}`) ??
        (Number(item.PurchaseCost) > 0 ? Number(item.PurchaseCost) : null);
      const key = `${day}|${itemId}`;
      const row = rows.get(key) || {
        day,
        itemId,
        itemName: String(item.Name || itemRef.name || itemId),
        sku: typeof item.Sku === 'string' && item.Sku.trim() ? item.Sku.trim() : undefined,
        quantitySold: 0,
        revenue: 0,
        cogs: undefined,
        period: this.normalizeDay(new Date(`${day}T00:00:00`)),
      };
      row.quantitySold += quantity;
      row.revenue += revenue;
      if (unitCost != null) row.cogs = (row.cogs || 0) + quantity * unitCost;
      rows.set(key, row);
    };
    const documents: Array<{ rows: unknown[]; sign: number }> = [
      { rows: invoices, sign: 1 },
      { rows: salesReceipts, sign: 1 },
      { rows: creditMemos, sign: -1 },
      { rows: refundReceipts, sign: -1 },
    ];
    for (const document of documents) {
      for (const transaction of this.uniqueQboTransactions(document.rows)) {
        const record = this.asRecord(transaction);
        const day = String(record.TxnDate || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
        const lines = Array.isArray(record.Line) ? record.Line : [];
        for (const value of lines) {
          const line = this.asRecord(value);
          if (line.DetailType === 'GroupLineDetail') {
            const groupLines = this.asRecord(line.GroupLineDetail).Line;
            for (const child of Array.isArray(groupLines) ? groupLines : []) {
              addLine(day, this.asRecord(child), document.sign);
            }
          } else if (line.DetailType === 'SalesItemLineDetail') {
            addLine(day, line, document.sign);
          }
        }
      }
    }
    return { rows: Array.from(rows.values()).map((row) => this.withProductMargin(row)), nonProductItemIds };
  }
  
  /**
   * Get current inventory levels
   */
  async getInventory(): Promise<InventoryData[]> {
    try {
      const items = await this.runPagedEntityQuery('Item', "WHERE Type = 'Inventory' AND Active = true");
      
      return items.map((item: unknown) => {
        const itemRecord = this.asRecord(item);
        const qtyOnHand = Number(itemRecord.QtyOnHand || 0);
        const purchaseCost = Number(itemRecord.PurchaseCost || 0);
        return ({
        itemId: String(itemRecord.Id || ''),
        itemName: String(itemRecord.Name || ''),
        sku: typeof itemRecord.Sku === 'string' ? itemRecord.Sku : undefined,
        qtyOnHand,
        assetValue: qtyOnHand * purchaseCost,
        avgCost: purchaseCost,
        asOfDate: new Date()
      });
      });
    } catch (error) {
      console.error('Error fetching inventory from QuickBooks:', error);
      throw error;
    }
  }
  
  private readOperationalWindowOverride(): { start: Date; end: Date } | null {
    const meta = this.config.connectionMetadata;
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
    const raw = (meta as Record<string, unknown>).qboOperationalWindowOverride;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    if (typeof o.start !== 'string' || typeof o.end !== 'string') return null;
    const start = this.tryParseDateString(o.start) ?? new Date(o.start);
    const end = this.tryParseDateString(o.end) ?? new Date(o.end);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
    return { start: this.normalizeDay(start), end: this.normalizeDay(end) };
  }

  /**
   * Sync all operational data and save to database
   */
  async syncAll(frequencyParam: 'daily' | 'weekly' | 'monthly'): Promise<SyncResult> {
    const errors: string[] = [];
    let recordsCreated = 0;
    const moduleCounts = {
      cash: 0,
      arAging: 0,
      apAging: 0,
      customers: 0,
      products: 0,
      inventory: 0,
    };
    
    try {
      const windowOverride = this.readOperationalWindowOverride();
      const frequency: 'daily' | 'weekly' | 'monthly' = windowOverride ? 'daily' : frequencyParam;
      const asOfDate = windowOverride
        ? windowOverride.end
        : this.resolveSyncAnchorDate(frequencyParam);
      const isMonthly = windowOverride ? false : frequencyParam === 'monthly';
      const reconstructHistoricalQboAging =
        Boolean(windowOverride) && !this.isCurrentDaySnapshot(asOfDate);
      const monthWindow = this.getMonthBounds(asOfDate);
      const detailsStartDate = windowOverride
        ? windowOverride.start
        : isMonthly
          ? monthWindow.start
          : this.resolveCashHistoryStartDate(asOfDate, frequencyParam);
      const customersEnabled = this.isProgramEnabled('Customers');
      const vendorsEnabled = this.isProgramEnabled('Vendors');
      const arEnabled = this.isProgramEnabled('AR');
      const arPaymentsEnabled = this.isProgramEnabled('AR Payments');
      const apEnabled = this.isProgramEnabled('AP');
      const apPaymentsEnabled = this.isProgramEnabled('AP Payments');
      const productsEnabled = this.isProgramEnabled('Products');
      let arAgingSaved = false;
      let apAgingSaved = false;
      let arOpenItemRows = 0;
      let apOpenItemRows = 0;
      let customerMasterCount = 0;
      let vendorMasterCount = 0;
      
      // 1. Sync cash balances
      try {
        const cashBalances = await this.getCashBalances();
        if (frequency === 'daily') {
          const startDate = windowOverride
            ? windowOverride.start
            : this.resolveCashHistoryStartDate(asOfDate, frequencyParam);
          const endDate = windowOverride ? windowOverride.end : asOfDate;
          const cashHistory = await this.getDailyCashHistory(startDate, endDate, cashBalances);
          const dates = Array.from(cashHistory.keys()).sort();

          // Replace the full requested daily window so stale trailing days cannot persist.
          await prisma.cashSnapshot.deleteMany({
            where: {
              companyId: this.config.companyId,
              frequency,
              snapshotDate: {
                gte: startDate,
                lte: endDate,
              },
            },
          });

          for (const dayKey of dates) {
            const snapshotDate = this.normalizeDay(new Date(`${dayKey}T00:00:00`));
            const balancesForDay = cashHistory.get(dayKey) || [];
            if (balancesForDay.length === 0) continue;
            await prisma.cashSnapshot.createMany({
              data: balancesForDay.map((balance) => ({
                companyId: this.config.companyId,
                snapshotDate,
                frequency,
                accountId: balance.accountId,
                accountName: balance.accountName,
                accountNumber: balance.accountNumber,
                cashBalance: balance.balance,
                changeAmount: null,
                changePercent: null,
              })),
            });
            recordsCreated += balancesForDay.length;
            moduleCounts.cash += balancesForDay.length;
          }
        } else {
          await prisma.cashSnapshot.deleteMany({
            where: {
              companyId: this.config.companyId,
              frequency,
              snapshotDate: asOfDate,
            },
          });
          for (const balance of cashBalances) {
            await prisma.cashSnapshot.create({
              data: {
                companyId: this.config.companyId,
                snapshotDate: asOfDate,
                frequency,
                accountId: balance.accountId,
                accountName: balance.accountName,
                accountNumber: balance.accountNumber,
                cashBalance: balance.balance,
                changeAmount: null,
                changePercent: null
              }
            });
            recordsCreated++;
            moduleCounts.cash++;
          }
        }
      } catch (error: unknown) {
        errors.push(`Cash sync failed: ${this.errorMessage(error)}`);
      }
      
      // 2. Sync AR Aging
      if (arEnabled) {
        try {
          if (!reconstructHistoricalQboAging) {
            const arAging = await this.getARAgingReport(asOfDate);
            await prisma.aRAgingSnapshot.upsert({
              where: {
                companyId_snapshotDate_frequency: {
                  companyId: this.config.companyId,
                  snapshotDate: asOfDate,
                  frequency
                }
              },
              update: {
                totalAR: arAging.totalAR,
                current: arAging.current,
                days1to30: arAging.days1to30,
                days31to60: arAging.days31to60,
                days61to90: arAging.days61to90,
                days90plus: arAging.days90plus
              },
              create: {
                companyId: this.config.companyId,
                snapshotDate: asOfDate,
                frequency,
                totalAR: arAging.totalAR,
                current: arAging.current,
                days1to30: arAging.days1to30,
                days31to60: arAging.days31to60,
                days61to90: arAging.days61to90,
                days90plus: arAging.days90plus
              }
            });
            recordsCreated++;
          }
          moduleCounts.arAging++;
          arAgingSaved = true;
        } catch (error: unknown) {
          errors.push(`AR Aging sync failed: ${this.errorMessage(error)}`);
        }
      } else {
        await prisma.aRAgingSnapshot.deleteMany({
          where: {
            companyId: this.config.companyId,
            frequency,
            snapshotDate: asOfDate,
          },
        });
      }
      
      // 3. Sync AP Aging
      if (apEnabled) {
        try {
          if (!reconstructHistoricalQboAging) {
            const apAging = await this.getAPAgingReport(asOfDate);
            await prisma.aPAgingSnapshot.upsert({
              where: {
                companyId_snapshotDate_frequency: {
                  companyId: this.config.companyId,
                  snapshotDate: asOfDate,
                  frequency
                }
              },
              update: {
                totalAP: apAging.totalAP,
                current: apAging.current,
                days1to30: apAging.days1to30,
                days31to60: apAging.days31to60,
                days61to90: apAging.days61to90,
                days90plus: apAging.days90plus
              },
              create: {
                companyId: this.config.companyId,
                snapshotDate: asOfDate,
                frequency,
                totalAP: apAging.totalAP,
                current: apAging.current,
                days1to30: apAging.days1to30,
                days31to60: apAging.days31to60,
                days61to90: apAging.days61to90,
                days90plus: apAging.days90plus
              }
            });
            recordsCreated++;
          }
          moduleCounts.apAging++;
          apAgingSaved = true;
        } catch (error: unknown) {
          errors.push(`AP Aging sync failed: ${this.errorMessage(error)}`);
        }
      } else {
        await prisma.aPAgingSnapshot.deleteMany({
          where: {
            companyId: this.config.companyId,
            frequency,
            snapshotDate: asOfDate,
          },
        });
      }

      // 3b. Sync AR/AP transaction-level facts for drilldowns
      if (arEnabled) {
        try {
          const arDetailCount = await this.syncARTransactionFacts(detailsStartDate, asOfDate, frequency, {
            includePayments: arPaymentsEnabled,
            rebuildAgingSnapshot: reconstructHistoricalQboAging,
          });
          recordsCreated += arDetailCount;
          moduleCounts.arAging += arDetailCount;
          arOpenItemRows = await prisma.aROpenInvoiceSnapshot.count({
            where: {
              companyId: this.config.companyId,
              frequency,
              snapshotDate: asOfDate,
            },
          });
        } catch (error: unknown) {
          errors.push(`AR transaction sync failed: ${this.errorMessage(error)}`);
        }
      } else {
        await prisma.aROpenInvoiceSnapshot.deleteMany({
          where: {
            companyId: this.config.companyId,
            frequency,
            snapshotDate: asOfDate,
          },
        });
        await prisma.aRPaymentFact.deleteMany({
          where: {
            companyId: this.config.companyId,
            paymentDate: { gte: detailsStartDate, lte: asOfDate },
          },
        });
      }
      if (apEnabled) {
        try {
          const apDetailCount = await this.syncAPTransactionFacts(detailsStartDate, asOfDate, frequency, {
            includePayments: apPaymentsEnabled,
            rebuildAgingSnapshot: reconstructHistoricalQboAging,
          });
          recordsCreated += apDetailCount;
          moduleCounts.apAging += apDetailCount;
          apOpenItemRows = await this.getAPOpenBillSnapshotDelegate().count({
            where: {
              companyId: this.config.companyId,
              frequency,
              snapshotDate: asOfDate,
            },
          });
        } catch (error: unknown) {
          errors.push(`AP transaction sync failed: ${this.errorMessage(error)}`);
        }
      } else {
        await this.getAPOpenBillSnapshotDelegate().deleteMany({
          where: {
            companyId: this.config.companyId,
            frequency,
            snapshotDate: asOfDate,
          },
        });
        await this.getAPPaymentFactDelegate().deleteMany({
          where: {
            companyId: this.config.companyId,
            paymentDate: { gte: detailsStartDate, lte: asOfDate },
          },
        });
      }

      // QBO vendor reporting uses purchase documents and lines, rather than
      // payments or AP-aging snapshots. It is intentionally available for all
      // QBO connections, even when the AP dashboard module is not enabled.
      try {
        const purchaseReporting = await this.syncVendorPurchaseReporting(detailsStartDate, asOfDate);
        recordsCreated += purchaseReporting.recordsCreated;
        errors.push(...purchaseReporting.errors);
      } catch (error: unknown) {
        errors.push(`QBO vendor purchase reporting sync failed: ${this.errorMessage(error)}`);
      }

      // 3c. Pull customer/vendor dimensions for monthly coverage checks.
      if (isMonthly) {
        if (customersEnabled) {
          try {
            customerMasterCount = await this.getEntityMasterCount('Customer');
          } catch (error: unknown) {
            errors.push(`Customer master sync failed: ${this.errorMessage(error)}`);
          }
        }
        if (vendorsEnabled) {
          try {
            vendorMasterCount = await this.getEntityMasterCount('Vendor');
          } catch (error: unknown) {
            errors.push(`Vendor master sync failed: ${this.errorMessage(error)}`);
          }
        }
      }
      
      // 4. Sync Customer Sales
      if (customersEnabled) {
        try {
        if (frequency === 'daily') {
          const startDate = windowOverride
            ? windowOverride.start
            : this.resolveCashHistoryStartDate(asOfDate, frequencyParam);
          const endDate = windowOverride ? windowOverride.end : asOfDate;
          const buckets = await this.getCustomerSalesDailyBuckets(startDate, endDate);
          for (const bucket of buckets) {
            await prisma.customerSalesSnapshot.deleteMany({
              where: {
                companyId: this.config.companyId,
                frequency,
                snapshotDate: bucket.snapshotDate,
              },
            });
            if (!bucket.rows.length) continue;
            await prisma.customerSalesSnapshot.createMany({
              data: bucket.rows.map((sale) => ({
                companyId: this.config.companyId,
                snapshotDate: bucket.snapshotDate,
                frequency,
                customerId: sale.customerId,
                customerName: sale.customerName,
                revenue: sale.revenue,
                invoiceCount: sale.invoiceCount,
                avgInvoiceSize: sale.avgInvoiceSize,
              })),
            });
            recordsCreated += bucket.rows.length;
            moduleCounts.customers += bucket.rows.length;
          }
        } else {
          const customerSalesWindow = isMonthly
            ? { start: monthWindow.start, end: monthWindow.end }
            : { start: asOfDate, end: asOfDate };
          const customerSales = await this.getCustomerSales(customerSalesWindow.start, customerSalesWindow.end);
          await prisma.customerSalesSnapshot.deleteMany({
            where: {
              companyId: this.config.companyId,
              frequency,
              snapshotDate: asOfDate,
            },
          });
          if (customerSales.length) {
            await prisma.customerSalesSnapshot.createMany({
              data: customerSales.map((sale) => ({
                companyId: this.config.companyId,
                snapshotDate: asOfDate,
                frequency,
                customerId: sale.customerId,
                customerName: sale.customerName,
                revenue: sale.revenue,
                invoiceCount: sale.invoiceCount,
                avgInvoiceSize: sale.avgInvoiceSize ?? (sale.invoiceCount > 0 ? sale.revenue / sale.invoiceCount : null),
              })),
            });
            recordsCreated += customerSales.length;
            moduleCounts.customers += customerSales.length;
          }
        }
        } catch (error: unknown) {
          errors.push(`Customer sales sync failed: ${this.errorMessage(error)}`);
        }
      } else {
        await prisma.customerSalesSnapshot.deleteMany({
          where: {
            companyId: this.config.companyId,
            frequency,
            snapshotDate: asOfDate,
          },
        });
      }
      
      // 5. Sync Product Sales
      if (productsEnabled) {
        try {
          const productSalesWindow = windowOverride
            ? { start: windowOverride.start, end: windowOverride.end }
            : isMonthly
              ? { start: monthWindow.start, end: monthWindow.end }
              : { start: asOfDate, end: asOfDate };
          if (frequency === 'daily') {
            // Product history was never stored for QBO before line-level sales;
            // seed three years once, then follow the normal sync window.
            const hasProductHistory = await prisma.productSalesSnapshot.findFirst({
              where: { companyId: this.config.companyId, frequency: 'daily' },
              select: { id: true },
            });
            const start = hasProductHistory
              ? productSalesWindow.start
              : new Date(Date.UTC(asOfDate.getUTCFullYear() - 3, asOfDate.getUTCMonth(), asOfDate.getUTCDate()));
            const { rows: dailySales, nonProductItemIds } = await this.getDailyProductSales(start, productSalesWindow.end);
            await prisma.productSalesSnapshot.deleteMany({
              where: {
                companyId: this.config.companyId,
                frequency,
                snapshotDate: { gte: this.normalizeDay(start), lte: productSalesWindow.end },
              },
            });
            if (nonProductItemIds.size) {
              await prisma.productSalesSnapshot.deleteMany({
                where: { companyId: this.config.companyId, itemId: { in: [...nonProductItemIds] } },
              });
            }
            if (dailySales.length) {
              await prisma.productSalesSnapshot.createMany({
                data: dailySales.map((product) => ({
                  companyId: this.config.companyId,
                  snapshotDate: product.period,
                  frequency,
                  itemId: product.itemId,
                  itemName: product.itemName,
                  sku: product.sku,
                  quantitySold: product.quantitySold,
                  revenue: product.revenue,
                  cogs: product.cogs,
                  grossMargin: product.grossMargin,
                  grossMarginPct: product.grossMarginPct,
                })),
              });
              recordsCreated += dailySales.length;
              moduleCounts.products += dailySales.length;
            }
          } else {
            const productSales = await this.getProductSales(productSalesWindow.start, productSalesWindow.end);
            await prisma.productSalesSnapshot.deleteMany({
              where: {
                companyId: this.config.companyId,
                frequency,
                snapshotDate: asOfDate,
              },
            });
            if (productSales.length) {
              await prisma.productSalesSnapshot.createMany({
                data: productSales.map((product) => ({
                  companyId: this.config.companyId,
                  snapshotDate: asOfDate,
                  frequency,
                  itemId: product.itemId,
                  itemName: product.itemName,
                  sku: product.sku,
                  quantitySold: product.quantitySold,
                  revenue: product.revenue,
                  cogs: product.cogs,
                  grossMargin: product.grossMargin,
                  grossMarginPct: product.grossMarginPct,
                })),
              });
              recordsCreated += productSales.length;
              moduleCounts.products += productSales.length;
            }
          }
        } catch (error: unknown) {
          if (this.isOptionalProductSalesError(error)) {
            console.warn('Skipping product sales sync (optional program or QBO permission):', this.errorMessage(error));
          } else {
            errors.push(`Product sales sync failed: ${this.errorMessage(error)}`);
          }
        }
      } else {
        console.log('Skipping product sales sync: Products program disabled in QuickBooks Online settings.');
      }
      
      // 6. Sync Inventory
      if (await isFoodReadyInventorySource(this.config.companyId)) {
        console.log('Skipping inventory sync: FoodReady supplies inventory for this company.');
      } else if (reconstructHistoricalQboAging) {
        // QBO exposes only current quantity on hand, so a past backfill month
        // cannot have a truthful inventory position.
        console.log('Skipping inventory sync for historical QBO backfill window.');
      } else {
        try {
          const inventory = await this.getInventory();
          const inventoryDate = utcMidnightForEstDate(formatEstDate());
          await prisma.inventorySnapshot.deleteMany({
            where: {
              companyId: this.config.companyId,
              frequency,
              snapshotDate: inventoryDate,
            },
          });
          if (inventory.length) {
            await prisma.inventorySnapshot.createMany({
              data: inventory.map((item) => ({
                companyId: this.config.companyId,
                snapshotDate: inventoryDate,
                frequency,
                itemId: item.itemId,
                itemName: item.itemName,
                sku: item.sku,
                qtyOnHand: item.qtyOnHand,
                assetValue: item.assetValue,
                avgCost: item.avgCost,
              })),
            });
            recordsCreated += inventory.length;
            moduleCounts.inventory += inventory.length;
          }
        } catch (error: unknown) {
          errors.push(`Inventory sync failed: ${this.errorMessage(error)}`);
        }
      }

      if (isMonthly) {
        if (arEnabled && !arAgingSaved) errors.push(`Monthly QBO dataset missing: AR aging snapshot (${monthWindow.monthKey}).`);
        if (apEnabled && !apAgingSaved) errors.push(`Monthly QBO dataset missing: AP aging snapshot (${monthWindow.monthKey}).`);
        if (arEnabled && arOpenItemRows <= 0) errors.push(`Monthly QBO dataset missing: AR open-item detail (${monthWindow.monthKey}).`);
        if (apEnabled && apOpenItemRows <= 0) errors.push(`Monthly QBO dataset missing: AP open-item detail (${monthWindow.monthKey}).`);
        if (customersEnabled && customerMasterCount <= 0) errors.push(`Monthly QBO dataset missing: customer master (${monthWindow.monthKey}).`);
        if (vendorsEnabled && vendorMasterCount <= 0) errors.push(`Monthly QBO dataset missing: vendor master (${monthWindow.monthKey}).`);
      }

      if (isMonthly) {
        const existingMetadata =
          this.config.connectionMetadata && typeof this.config.connectionMetadata === 'object' && !Array.isArray(this.config.connectionMetadata)
            ? (this.config.connectionMetadata as Record<string, unknown>)
            : {};
        const monthlyCoverage = {
          month: monthWindow.monthKey,
          asOfDate: asOfDate.toISOString().slice(0, 10),
          required: {
            arAging: !arEnabled ? null : arAgingSaved,
            apAging: !apEnabled ? null : apAgingSaved,
            arOpenItems: !arEnabled ? null : arOpenItemRows > 0,
            apOpenItems: !apEnabled ? null : apOpenItemRows > 0,
            customerMaster: !customersEnabled ? null : customerMasterCount > 0,
            vendorMaster: !vendorsEnabled ? null : vendorMasterCount > 0,
          },
          counts: {
            arOpenItemRows,
            apOpenItemRows,
            customerMasterCount,
            vendorMasterCount,
            customerSalesRows: moduleCounts.customers,
          },
          status: errors.length === 0 ? 'success' : 'error',
          updatedAt: new Date().toISOString(),
        };
        await prisma.accountingConnection.update({
          where: { id: this.config.connectionId },
          data: {
            connectionMetadata: {
              ...existingMetadata,
              quickbooksMonthlyOperationalCoverage: monthlyCoverage,
            } as Prisma.InputJsonValue,
          },
        });
      }
      
      return {
        success: errors.length === 0,
        recordsCreated,
        moduleCounts,
        errors: errors.length > 0 ? errors : undefined,
        timestamp: new Date()
      };
    } catch (error: unknown) {
      return {
        success: false,
        recordsCreated,
        moduleCounts,
        errors: [this.errorMessage(error)],
        timestamp: new Date()
      };
    }
  }
  
  /**
   * Pull the general ledger for an EST calendar window (YYYY-MM-DD) and
   * rebuild daily financial snapshots from it.
   */
  async syncDailyFinancialsFromGeneralLedger(startYmd: string, endYmd: string): Promise<QboDailyFinancialsSyncResult> {
    return syncQuickBooksDailyFinancialsFromGL({
      companyId: this.config.companyId,
      request: async (endpoint) => (await this.makeRequest(endpoint)).json(),
      startYmd,
      endYmd,
    });
  }

  /**
   * Make authenticated request to QuickBooks API
   */
  private async makeRequest(endpoint: string): Promise<Response> {
    if (!this.config.realmId) {
      throw new Error('QuickBooks realmId is missing on this connection.');
    }
    const url = `${this.baseUrl}/${this.config.realmId}${endpoint}`;

    if (this.tokenExpiresSoon()) {
      await this.refreshAccessToken('expiring soon before API call');
    }

    let tokenRetried = false;
    let rateLimitRetry = 0;

    while (true) {
      const response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${this.config.accessToken}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
      });

      if (response.ok) return response;

      if ((response.status === 401 || response.status === 403) && !tokenRetried) {
        tokenRetried = true;
        await this.refreshAccessToken(`received ${response.status}`);
        continue;
      }

      if (response.status === 429 && rateLimitRetry < QuickBooksAdapter.MAX_RATE_LIMIT_RETRIES) {
        const retryAfterMs = this.parseRetryAfterMs(response.headers.get('retry-after'));
        const fallbackMs = 1000 * Math.pow(2, rateLimitRetry);
        const waitMs = Math.max(retryAfterMs ?? fallbackMs, fallbackMs);
        rateLimitRetry += 1;
        await this.sleep(waitMs);
        continue;
      }

      const body = await response.text().catch(() => '');
      const detail = body ? ` - ${body.slice(0, 500)}` : '';
      throw new Error(`QuickBooks API error: ${response.status} ${response.statusText}${detail}`);
    }
  }

  private isOptionalProductSalesError(error: unknown): boolean {
    const message = this.errorMessage(error).toLowerCase();
    return (
      message.includes('does not track') ||
      message.includes('not track') ||
      message.includes('permission denied') ||
      message.includes('insufficient permission') ||
      message.includes('access denied')
    );
  }

}

