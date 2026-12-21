import prisma from '@/lib/prisma';
import { Prisma } from '@prisma/client';
import { callInforIonApi } from '@/lib/infor-m3/client';
import { getInforM3CredentialsWithOptionalEnvFallback, type InforM3Credentials } from '@/lib/infor-m3/credentials';
import { normalizeInforSystem } from '@/lib/infor-m3/system';
import { createHash, randomUUID } from 'node:crypto';
import { computeDailyPnlMovementsFromGL } from '@/lib/financial/daily-bs-from-gl';
import { syncErpDailyFinancialsFromGL } from '@/lib/financial/sync-erp-daily-financials';
import { captureFilledOrderLines, ensureCustomerOrderLineFilledTables, type FilledOrderLineInput } from '@/lib/operations/product-order-filled';
import { ensureProductRevenueTables } from '@/lib/operations/product-revenue-actual-db';
import {
  isApprovedInvoiceAdjustment,
  isExcludedProductInvoice,
  isNonProductItem,
} from '@/lib/operations/company-specific-reports';
import { estCalendarDateUtc } from '@/lib/time/eastern';
import { ensureUnmappedInforAccountMappings } from '@/lib/infor-m3/account-mapping-seed';

type InforProgramRow = {
  module: string;
  miProgram?: string;
  transactions: string[];
  cono?: string;
  divi?: string;
  endpointPath?: string;
  mongooseConfig?: string;
  site?: string;
  recordCap?: number;
  properties?: string[];
  enabled: boolean;
};

type InforOperationalSyncResult = {
  success: boolean;
  recordsCreated: number;
  errors: string[];
  credentialSource: 'database' | 'env' | null;
  hasMore: boolean;
  nextProgramOffset: number | null;
  continuation: {
    programOffset: number;
    requestOffset: number;
    bookmark: string | null;
    programEndOffset?: number;
  } | null;
  totalProgramRows: number;
};

type SyncMode = 'daily_overlap' | 'backfill' | 'manual';
type SyncWindow = {
  startDate: Date;
  endDate: Date;
  mode: SyncMode;
};
type SyncOptions = {
  snapshotDateOverride?: Date;
  preserveCashSnapshot?: boolean;
  skipPrune?: boolean;
  syncRunId?: string;
  /** Explicit IDO scope supplied by a user-initiated targeted sync. */
  programIds?: string[];
  salesOnly?: boolean;
  ingestOnly?: boolean;
  businessDayFanout?: boolean;
  arOnlyBackfill?: boolean;
  /** Explicit opt-in for a one-time AR fact-history backfill. */
  fullArFactHistory?: boolean;
  /**
   * Restrict the run to AP programs. Explicit opt-in only: unlike
   * arOnlyBackfill this never defaults on, so a normal daily backfill is
   * unaffected. Takes precedence over arOnlyBackfill when both resolve true.
   */
  apOnlyBackfill?: boolean;
  skipDailySnapshotHydration?: boolean;
  deferDailySnapshotHydration?: boolean;
  programOffset?: number;
  programLimit?: number;
  programEndOffset?: number;
  requestOffset?: number;
  bookmark?: string | null;
};

type SitePolicy = 'required' | 'optional' | 'none';

function envTrue(name: string): boolean {
  const raw = String(process.env[name] || '')
    .trim()
    .toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'y' || raw === 'on';
}

const DEFAULT_CSI_PROGRAM_ROWS: InforProgramRow[] = [
  {
    module: 'Customers',
    miProgram: 'SLCustomers',
    endpointPath: '/APR_PRD/CSI/IDORequestService/ido/load/SLCustomers?properties=CustNum,Name&recordCap=500',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
  {
    module: 'Sales',
    miProgram: 'SLCustomerItems',
    endpointPath: '/APR_PRD/CSI/IDORequestService/ido/load/SLCustomerItems?properties=CustNum,Item,CustItem,Description,RowPointer&recordCap=1000',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
  {
    module: 'AR',
    miProgram: 'SLCustDrfts',
    endpointPath:
      '/APR_PRD/CSI/IDORequestService/ido/load/SLCustDrfts?properties=CustNum,InvNum,InvDate,DueDate,DomAmt,BalDue,CurrCode,RecordDate&recordCap=1000',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
  {
    module: 'AR',
    miProgram: 'SLArtrans',
    endpointPath: '/APR_PRD/CSI/IDORequestService/ido/load/SLArtrans?recordCap=1000',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
  {
    module: 'AP',
    miProgram: 'SLAptrx',
    endpointPath: '/APR_PRD/CSI/IDORequestService/ido/load/SLAptrx?recordCap=1000',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
  {
    module: 'Sales',
    miProgram: 'SLCos',
    endpointPath: '/APR_PRD/CSI/IDORequestService/ido/load/SLCos?properties=CoNum,CustNum,DerCustNoName,Stat,OrderDate,DueDate&recordCap=1000',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
  {
    module: 'Sales',
    miProgram: 'SLCohdrs',
    endpointPath: '/APR_PRD/CSI/IDORequestService/ido/load/SLCohdrs?properties=CoNum,CustNum,DerCustNoName,Stat,OrderDate,DueDate&recordCap=1000',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
  {
    module: 'Sales',
    miProgram: 'SLCoitems',
    endpointPath: '/APR_PRD/CSI/IDORequestService/ido/load/SLCoitems?properties=CoNum,CoLine,CoRelease,CustNum,CustItem,Item,Description,QtyOrdered,QtyShipped,QtyInvoiced,QtyReturned,Price,ExtPrice,Cost,MatlCost,ExtMatlCost,Disc,RepPrice,Whse,Stat,DueDate,PromiseDate,OrderDate,ShipDate,RecordDate,RowPointer&recordCap=1000',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
  {
    module: 'Sales',
    miProgram: 'SLInvItemAlls',
    endpointPath: '/APR_PRD/CSI/IDORequestService/ido/load/SLInvItemAlls?properties=InvNum,InvSeq,InvLine,CoNum,CoLine,CoRelease,Item,QtyInvoiced,Price,DerExtendedPrice,InvhdrInvDate,InvhdrCustNum,CustaddrName,InvhdrBillType,RecordDate,RowPointer&recordCap=1000',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
  {
    module: 'Sales',
    miProgram: 'SLInvHdrs',
    endpointPath: '/APR_PRD/CSI/IDORequestService/ido/load/SLInvHdrs?recordCap=1000',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
  {
    module: 'Inventory',
    miProgram: 'SLItems',
    endpointPath:
      '/APR_PRD/CSI/IDORequestService/ido/load/SLItems?properties=Item,Description,Stat,ProductCode,PMTCode,ChangeDate,RecordDate,AvgUCost,AvgMatlCost,CurUCost,CurMatCost,CurMatlCost,DerUnitCost,DerQtyOnHand,UnitCost,UnitWeight,BoxCubicDim,Height,Width,Length&recordCap=1000',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
  {
    module: 'Inventory',
    miProgram: 'SLItemlocs',
    endpointPath: '/APR_PRD/CSI/IDORequestService/ido/load/SLItemlocs?recordCap=1000',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
  {
    module: 'Cash',
    miProgram: 'SLBankHdrs',
    endpointPath: '/APR_PRD/CSI/IDORequestService/ido/load/SLBankHdrs?recordCap=1000',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
  {
    module: 'Vendors',
    miProgram: 'SLVendors',
    endpointPath:
      '/APR_PRD/CSI/IDORequestService/ido/load/SLVendors?properties=VendNum,Name,RecordDate,LastPaid,LastPurch,PayYtd,PayLstYr,PurchYtd,PurchLstYr,CurrCode,TermsCode,PayType,Phone,Stat,VadAddr_1,VadCity,VadState,VadZip,VadCountry,DerAgeBal1,DerAgeBal2,DerAgeBal3,DerAgeBal4,DerAgeBal5,DerAgeBal6,DerNewAmount,DerOldAmount&recordCap=1000',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
  {
    module: 'Purchasing',
    miProgram: 'SLPos',
    // CSI's PO header IDO. Request the complete supported property set so
    // tenant-specific PO fields can be inspected and mapped without making
    // an invalid-property request on a customized IDO.
    endpointPath: '/APR_PRD/CSI/IDORequestService/ido/load/SLPos?recordCap=1000',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
  {
    module: 'Purchasing',
    miProgram: 'SLPoItems',
    // Includes regular and blanket PO line/release data. Receipt quantities
    // exposed by this IDO will be retained in the raw payload for the later
    // vendor-item order-history normalization.
    endpointPath: '/APR_PRD/CSI/IDORequestService/ido/load/SLPoItems?properties=PoNum,PoLine,PoRelease,Item,Description,QtyOrdered,QtyReceived,ItemCost,RefType,RefNum,RefLineSuf,DueDate,Stat&recordCap=1000',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
  {
    module: 'GL',
    miProgram: 'SLChartAccts',
    endpointPath: '/APR_PRD/CSI/IDORequestService/ido/load/SLChartAccts?properties=Acct,Description,Type,Category&recordCap=1000',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
  {
    module: 'GL',
    miProgram: 'SLGLTRANS',
    endpointPath:
      '/APR_PRD/CSI/IDORequestService/ido/load/SLGLTRANS?properties=*&recordCap=1000',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
  {
    module: 'GL',
    miProgram: 'GLAcctPeriodBalances',
    endpointPath:
      '/APR_PRD/CSI/IDORequestService/ido/load/GLAcctPeriodBalances?properties=Acct,FiscalYear,FiscalPeriod,BegBalance,Debit,Credit,EndBalance,Site&recordCap=200',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
  {
    module: 'GL',
    miProgram: 'SLLedgers',
    endpointPath: '/APR_PRD/CSI/IDORequestService/ido/load/SLLedgers?recordCap=1000',
    mongooseConfig: 'TMSManager',
    site: '',
    transactions: ['CSI_LOAD'],
    enabled: true,
  },
];

type CsiFinancialIdoContract = {
  glTransactionIdo?: string | null;
  accountMasterIdo?: string | null;
  periodBalanceIdo?: string | null;
};

function normalizeIdoName(value: unknown): string {
  return String(value || '').trim();
}

function applyCsiFinancialIdoContract(
  rows: InforProgramRow[],
  contract: CsiFinancialIdoContract | null
): InforProgramRow[] {
  if (!contract) return rows;
  const glTransactionIdo = normalizeIdoName(contract.glTransactionIdo);
  const accountMasterIdo = normalizeIdoName(contract.accountMasterIdo);
  const periodBalanceIdo = normalizeIdoName(contract.periodBalanceIdo);
  if (!glTransactionIdo && !accountMasterIdo && !periodBalanceIdo) return rows;

  return rows.map((row) => {
    const currentProgram = String(row.miProgram || '').trim().toUpperCase();
    const [pathOnly, queryString = ''] = String(row.endpointPath || '').trim().split('?');
    const isCsiLoadPath = /\/ido\/load\//i.test(pathOnly);
    if (!isCsiLoadPath) return row;

    const rewriteIdoPath = (nextIdo: string): string => {
      const normalizedPath = pathOnly.replace(/\/ido\/load\/[^/?]+/i, `/ido/load/${nextIdo}`);
      return queryString ? `${normalizedPath}?${queryString}` : normalizedPath;
    };

    if (glTransactionIdo && (currentProgram === 'SLGLTRANS' || currentProgram === 'SLGLTRN' || currentProgram === 'SLGLTRAN')) {
      return {
        ...row,
        miProgram: glTransactionIdo,
        endpointPath: rewriteIdoPath(glTransactionIdo),
      };
    }
    if (accountMasterIdo && GL_ACCOUNT_MASTER_PROGRAM_IDS.has(currentProgram)) {
      return {
        ...row,
        miProgram: accountMasterIdo,
        endpointPath: rewriteIdoPath(accountMasterIdo),
      };
    }
    if (periodBalanceIdo && currentProgram === 'GLACCTPERIODBALANCES') {
      return {
        ...row,
        miProgram: periodBalanceIdo,
        endpointPath: rewriteIdoPath(periodBalanceIdo),
      };
    }
    return row;
  });
}

function recordSiteValue(record: Record<string, unknown>): string | null {
  return (
    pickString(record, ['Site', 'site', 'SITE']) ||
    pickString(record, ['Whse', 'whse', 'warehouse']) ||
    null
  );
}

function filterRecordsBySiteIfSupported(records: Record<string, unknown>[], site: string | undefined): Record<string, unknown>[] {
  const requested = String(site || '').trim();
  if (!requested) return records;
  const hasSiteField = records.some((record) => recordSiteValue(record) !== null);
  if (!hasSiteField) return records;
  const filtered = records.filter((record) => {
    const value = recordSiteValue(record);
    return Boolean(value && value.toLowerCase() === requested.toLowerCase());
  });
  // Some CSI IDOs expose warehouse/location fields that don't map 1:1 to site code.
  // Avoid dropping an otherwise valid payload when strict site filtering yields nothing.
  return filtered.length > 0 ? filtered : records;
}

const SITE_REQUIRED_CSI_IDOS = new Set(['SLITEMLOCS', 'SLCOITEMS', 'SLINVHDRS', 'SLBANKHDRS']);
const SITE_OPTIONAL_CSI_IDOS = new Set([
  'SLITEMS',
  'SLARTRANS',
  'SLCUSTDRFTS',
  'SLAPTRX',
  'SLAPTRXP',
  'SLAPTRXPS',
  'SLAPTRXS',
  'SLCUSTOMERS',
  'SLVENDORS',
]);

function resolveSitePolicy(row: InforProgramRow, moduleType: ReturnType<typeof classifyModule>): SitePolicy {
  const ido = String(row.miProgram || '').trim().toUpperCase();
  if (SITE_REQUIRED_CSI_IDOS.has(ido)) return 'required';
  if (SITE_OPTIONAL_CSI_IDOS.has(ido)) return 'optional';
  if (moduleType === 'inventory' || moduleType === 'sales' || moduleType === 'cash') return 'optional';
  return 'none';
}

function hasRecordSiteDimension(records: Record<string, unknown>[]): boolean {
  return records.some((record) => recordSiteValue(record) !== null);
}

function classifyArApFlow(moduleType: 'ar' | 'ap', transaction: string): 'payments' | 'open' | 'aging' {
  const tx = transaction.trim().toLowerCase();
  if (moduleType === 'ar') {
    if (tx.includes('pay') || tx.includes('receipt') || tx.includes('settlement') || tx.includes('cash')) return 'payments';
    if (tx.includes('open') || tx.includes('invoice') || tx.includes('outstanding') || tx.includes('cust') || tx.includes('csi')) return 'open';
    return 'aging';
  }
  if (tx.includes('pay') || tx.includes('settlement') || tx.includes('disburs') || tx.includes('cash')) return 'payments';
  if (tx.includes('open') || tx.includes('invoice') || tx.includes('bill') || tx.includes('supplier') || tx.includes('vendor') || tx.includes('csi')) return 'open';
  return 'aging';
}

function aggregateForCompanyRollup(
  records: Record<string, unknown>[],
  moduleType: ReturnType<typeof classifyModule>,
  flow: 'payments' | 'open' | 'aging' | null
): Record<string, unknown>[] {
  if (!records.length) return records;
  const grouped = new Map<string, Record<string, unknown>>();

  const upsert = (key: string, seed: Record<string, unknown>, merge: (acc: Record<string, unknown>) => void) => {
    if (!grouped.has(key)) grouped.set(key, seed);
    const acc = grouped.get(key)!;
    merge(acc);
  };

  for (const record of records) {
    if (moduleType === 'ar' && flow === 'open') {
      const customerName = pickCustomerDisplayName(record) || 'Unknown Customer';
      const customerId = pickString(record, CUSTOMER_ID_KEYS) || '';
      const invoiceNo = pickString(record, AR_INVOICE_NO_KEYS) || '';
      const key = `${customerId}|${customerName}|${invoiceNo}`;
      upsert(
        key,
        {
          customerName,
          customerId,
          invoiceNo,
          invoiceDate: pickString(record, ['invoiceDate', 'date', 'IVDT']) || null,
          dueDate: pickString(record, ['dueDate', 'DUDT']) || null,
          status: pickString(record, ['status', 'STAT']) || null,
          currencyCode: pickString(record, ['currencyCode', 'currency', 'CUCD']) || null,
          amountCurrency: 0,
          amountHome: 0,
          amountDueHome: 0,
          current: 0,
          days1to30: 0,
          days31to60: 0,
          days61to90: 0,
          days90plus: 0,
        },
        (acc) => {
          acc.amountCurrency = Number(acc.amountCurrency || 0) + pickNumber(record, AR_AMOUNT_CURRENCY_KEYS);
          acc.amountHome = Number(acc.amountHome || 0) + pickNumber(record, AR_AMOUNT_HOME_KEYS);
          acc.amountDueHome = Number(acc.amountDueHome || 0) + pickNumber(record, AR_AMOUNT_DUE_KEYS);
          acc.current = Number(acc.current || 0) + pickNumber(record, ['current', 'bucket0']);
          acc.days1to30 = Number(acc.days1to30 || 0) + pickNumber(record, ['days1to30', 'bucket1']);
          acc.days31to60 = Number(acc.days31to60 || 0) + pickNumber(record, ['days31to60', 'bucket2']);
          acc.days61to90 = Number(acc.days61to90 || 0) + pickNumber(record, ['days61to90', 'bucket3']);
          acc.days90plus = Number(acc.days90plus || 0) + pickNumber(record, ['days90plus', 'bucket4']);
        }
      );
      continue;
    }

    if (moduleType === 'ap' && flow === 'open') {
      const vendorName = pickString(record, VENDOR_NAME_KEYS) || 'Unknown Vendor';
      const vendorId = pickString(record, VENDOR_ID_KEYS) || '';
      const billNo = pickString(record, ['billNo', 'billNumber', 'invoiceNo', 'voucher', 'SINO']) || '';
      const key = `${vendorId}|${vendorName}|${billNo}`;
      upsert(
        key,
        {
          vendorName,
          vendorId,
          billNo,
          billDate: pickString(record, ['billDate', 'invoiceDate', 'date', 'IVDT']) || null,
          dueDate: pickString(record, ['dueDate', 'DUDT']) || null,
          status: pickString(record, ['status', 'STAT']) || null,
          currencyCode: pickString(record, ['currencyCode', 'currency', 'CUCD']) || null,
          amountCurrency: 0,
          amountHome: 0,
          amountDueHome: 0,
          current: 0,
          days1to30: 0,
          days31to60: 0,
          days61to90: 0,
          days90plus: 0,
        },
        (acc) => {
          acc.amountCurrency = Number(acc.amountCurrency || 0) + pickNumber(record, ['amountCurrency', 'billAmount', 'CUAM']);
          acc.amountHome = Number(acc.amountHome || 0) + pickNumber(record, ['amountHome', 'homeAmount', 'ACAM']);
          const trueOpen = deriveApTrueOpenBalance(record);
          if (trueOpen !== null) {
            acc.amountDueHome = Number(acc.amountDueHome || 0) + trueOpen;
          }
          acc.current = Number(acc.current || 0) + pickNumber(record, ['current', 'bucket0']);
          acc.days1to30 = Number(acc.days1to30 || 0) + pickNumber(record, ['days1to30', 'bucket1']);
          acc.days31to60 = Number(acc.days31to60 || 0) + pickNumber(record, ['days31to60', 'bucket2']);
          acc.days61to90 = Number(acc.days61to90 || 0) + pickNumber(record, ['days61to90', 'bucket3']);
          acc.days90plus = Number(acc.days90plus || 0) + pickNumber(record, ['days90plus', 'bucket4']);
        }
      );
      continue;
    }

    if (moduleType === 'customer') {
      const customerName = pickString(record, CUSTOMER_NAME_KEYS) || 'Unknown Customer';
      const customerId = pickString(record, CUSTOMER_ID_KEYS) || '';
      const key = `${customerId}|${customerName}`;
      upsert(
        key,
        { customerName, customerId, revenue: 0, invoiceCount: 0 },
        (acc) => {
          const explicitRevenue = pickNumber(record, [
            'revenue',
            'amount',
            'salesAmount',
            'NETA',
            'Amount',
            'Price',
            'ExtPrice',
            'DerOrderBalance',
            'DerPaymentCheckAmount',
          ]);
          const quantity = pickNumber(record, ['quantity', 'qty', 'QTY', 'quantitySold', 'QtyPackages', 'InvSeq']);
          const unitPrice = pickNumber(record, ['unitPrice', 'price', 'Price', 'salesPrice', 'Upri']);
          const inferredRevenue = explicitRevenue !== 0 ? explicitRevenue : quantity * unitPrice;
          const explicitInvoiceCount = pickNumber(record, ['invoiceCount', 'count', 'IVNO_COUNT', 'InvSeq']);
          const inferredInvoiceCount = explicitInvoiceCount > 0 ? Math.round(explicitInvoiceCount) : inferredRevenue !== 0 ? 1 : 0;

          acc.revenue = Number(acc.revenue || 0) + inferredRevenue;
          acc.invoiceCount = Number(acc.invoiceCount || 0) + Math.max(0, inferredInvoiceCount);
        }
      );
      continue;
    }

    if (moduleType === 'sales') {
      const itemName = pickString(record, ['itemName', 'name', 'ITDS', 'Item', 'AddrName', 'DerCustNoName']) || 'Unknown Item';
      const itemId = pickString(record, ['itemId', 'ITNO', 'sku', 'Item', 'CustNum']) || '';
      const sku = pickString(record, ['sku', 'itemCode', 'ITNO', 'Item', 'InvNum', 'CoNum']) || '';
      const key = `${itemId}|${itemName}|${sku}`;
      upsert(
        key,
        { itemName, itemId, sku, quantity: 0, revenue: 0, cogs: 0 },
        (acc) => {
          const metrics = deriveSalesMetrics(record);
          acc.quantity = Number(acc.quantity || 0) + metrics.quantity;
          acc.revenue = Number(acc.revenue || 0) + metrics.revenue;
          acc.cogs = Number(acc.cogs || 0) + metrics.cogs;
        }
      );
      continue;
    }

    if (moduleType === 'inventory') {
      const itemName = pickString(record, ['itemName', 'name', 'ITDS']) || 'Unknown Item';
      const itemId = pickString(record, ['itemId', 'ITNO', 'sku']) || '';
      const sku = pickString(record, ['sku', 'itemCode', 'ITNO']) || '';
      const key = `${itemId}|${itemName}|${sku}`;
      upsert(
        key,
        { itemName, itemId, sku, qtyOnHand: 0, assetValue: 0, avgCost: 0 },
        (acc) => {
          const qty = pickNumber(record, ['qtyOnHand', 'quantity', 'QTY', 'onHand']);
          const avgCost = pickNumber(record, ['avgCost', 'cost', 'averageCost']);
          const value = pickNumber(record, ['assetValue', 'value', 'inventoryValue']) || qty * avgCost;
          acc.qtyOnHand = Number(acc.qtyOnHand || 0) + qty;
          acc.assetValue = Number(acc.assetValue || 0) + value;
          acc.avgCost = Number(acc.qtyOnHand || 0) > 0 ? Number(acc.assetValue || 0) / Number(acc.qtyOnHand || 0) : 0;
        }
      );
      continue;
    }

    if (moduleType === 'cash') {
      const accountName =
        pickString(record, [
          'accountName',
          'bankAccount',
          'name',
          'Name',
          'ACNM',
          'bankName',
          'ChtDescription',
          'ChaDescription',
        ]) || 'Cash Account';
      const accountId = pickString(record, ['accountId', 'accountNumber', 'ACID', 'bankId', 'Acct']) || '';
      const accountNumber = pickString(record, ['accountNumber', 'ACNO', 'Acct']) || '';
      const key = `${accountId}|${accountName}|${accountNumber}`;
      upsert(
        key,
        { accountName, accountId, accountNumber, balance: 0 },
        (acc) => {
          acc.balance =
            Number(acc.balance || 0) +
            pickNumber(record, ['balance', 'cashBalance', 'amount', 'BALA', 'BAL', 'DomBalance', 'ForBalance']);
        }
      );
      continue;
    }

    const fallbackKey = JSON.stringify(record);
    upsert(fallbackKey, { ...record }, () => undefined);
  }

  return Array.from(grouped.values());
}

function normalizeTransactions(row: any): string[] {
  const fromArray = Array.isArray(row?.transactions)
    ? row.transactions
        .map((value: unknown) => (typeof value === 'string' ? value.trim() : ''))
        .filter(Boolean)
    : [];
  if (fromArray.length > 0) return Array.from(new Set(fromArray));
  const legacy = typeof row?.transaction === 'string' ? row.transaction.trim() : '';
  return legacy ? [legacy] : [];
}

const BLOCKED_PROGRAM_PROPERTIES: Record<string, Set<string>> = {
  SLAPPMTS: new Set(['business_identifier_code']),
};

const ENFORCED_PROGRAM_PROPERTIES: Record<string, string[]> = {
  // Prevent CSI tenant default projection from injecting unsupported banking columns.
  SLAPPMTS: [
    'VendNum',
    'InvNum',
    'Type',
    'CheckDate',
    'DistDate',
    'RecordDate',
    'PYDT',
    'RGDT',
    'DomCheckAmt',
    'ForCheckAmt',
    'CUCD',
  ],
};

function inferProgramIdFromEndpointPath(endpointPath: string): string {
  const raw = String(endpointPath || '').trim();
  if (!raw) return '';
  const match = raw.match(/\/load\/([^/?]+)/i);
  return String(match?.[1] || '').trim().toUpperCase();
}

function sanitizeProgramProperties(programId: string, properties: string[]): string[] {
  const blocked = BLOCKED_PROGRAM_PROPERTIES[String(programId || '').trim().toUpperCase()];
  if (!blocked || blocked.size === 0) return properties;
  return properties.filter((property) => !blocked.has(String(property || '').trim().toLowerCase()));
}

function sanitizeEndpointPathProperties(endpointPath: string, explicitProgramId?: string): string {
  const raw = String(endpointPath || '').trim();
  if (!raw) return raw;
  const [path, queryString = ''] = raw.split('?');
  const params = new URLSearchParams(queryString);
  const current = String(params.get('properties') || '').trim();
  if (!current) return raw;
  const programId = String(explicitProgramId || inferProgramIdFromEndpointPath(path)).trim().toUpperCase();
  const blocked = BLOCKED_PROGRAM_PROPERTIES[programId];
  if (!blocked || blocked.size === 0) return raw;
  const filtered = current
    .split(',')
    .map((token) => token.trim())
    .filter((token) => token && !blocked.has(token.toLowerCase()));
  if (filtered.length === 0) {
    params.delete('properties');
  } else {
    params.set('properties', filtered.join(','));
  }
  const next = params.toString();
  return next ? `${path}?${next}` : path;
}

function applyProgramEndpointPropertyPolicy(endpointPath: string, explicitProgramId?: string): string {
  const raw = String(endpointPath || '').trim();
  if (!raw) return raw;
  const [path] = raw.split('?');
  const programId = String(explicitProgramId || inferProgramIdFromEndpointPath(path)).trim().toUpperCase();
  let next = sanitizeEndpointPathProperties(raw, programId);
  if (programId === 'SLITEMS' && /\/IDORequestService\/ido\/load\//i.test(next)) {
    next = unionCsiProperties(next, SLITEMS_FREIGHT_PROPERTIES);
  }
  if (programId === 'SLCUSTOMERS' && /\/IDORequestService\/ido\/load\//i.test(next)) {
    next = unionCsiProperties(next, SLCUSTOMERS_GROUP_PROPERTIES);
  }
  const enforced = ENFORCED_PROGRAM_PROPERTIES[programId];
  if (enforced && /\/IDORequestService\/ido\/load\//i.test(next)) {
    next = ensureCsiProperties(next, enforced);
    next = sanitizeEndpointPathProperties(next, programId);
  }
  return next;
}

function parsePrograms(value: unknown): InforProgramRow[] {
  if (!Array.isArray(value)) return [];
  const rows: InforProgramRow[] = [];
  for (const row of value) {
    const moduleName = typeof row?.module === 'string' ? row.module.trim() : '';
    const miProgramRaw = typeof row?.miProgram === 'string' ? row.miProgram.trim() : '';
    const miProgram = miProgramRaw;
    const transactions = normalizeTransactions(row);
    const cono = typeof row?.cono === 'string' ? row.cono.trim() : '';
    const divi = typeof row?.divi === 'string' ? row.divi.trim() : '';
    const endpointPathRaw = typeof row?.endpointPath === 'string' ? row.endpointPath.trim() : '';
    const inferredProgramId = String(miProgram || inferProgramIdFromEndpointPath(endpointPathRaw)).trim().toUpperCase();
    const endpointPath = applyProgramEndpointPropertyPolicy(endpointPathRaw, inferredProgramId);
    const mongooseConfig = typeof row?.mongooseConfig === 'string' ? row.mongooseConfig.trim() : '';
    const site = typeof row?.site === 'string' ? row.site.trim() : '';
    const recordCap = Number.isFinite(Number(row?.recordCap)) ? Number(row.recordCap) : undefined;
    const rawProperties = Array.isArray(row?.properties)
      ? row.properties
          .map((value: unknown) => (typeof value === 'string' ? value.trim() : ''))
          .filter(Boolean)
      : [];
    const properties = sanitizeProgramProperties(inferredProgramId, rawProperties);
    const enabled = typeof row?.enabled === 'boolean' ? row.enabled : true;
    if (!enabled || !moduleName) continue;
    if (!endpointPath && !miProgram) continue;
    rows.push({
      module: moduleName,
      miProgram: miProgram || undefined,
      endpointPath: endpointPath || undefined,
      transactions,
      cono: cono || undefined,
      divi: divi || undefined,
      mongooseConfig: mongooseConfig || undefined,
      site: site || undefined,
      recordCap,
      properties: properties.length ? Array.from(new Set(properties)) : undefined,
      enabled,
    });
  }
  return rows;
}

function extractRecords(body: unknown): Record<string, unknown>[] {
  if (!body || typeof body !== 'object') return [];
  const data = body as Record<string, unknown>;
  if (Array.isArray(data.results)) return data.results as Record<string, unknown>[];
  if (Array.isArray(data.records)) return data.records as Record<string, unknown>[];
  if (Array.isArray(data.Items)) return data.Items as Record<string, unknown>[];
  if (Array.isArray(data.items)) return data.items as Record<string, unknown>[];
  if (Array.isArray(data.MIRecord)) return data.MIRecord as Record<string, unknown>[];
  return [];
}

function isTransportAndPayloadSuccess(response: { ok: boolean; body: Record<string, unknown> | string }): boolean {
  if (!response.ok) return false;
  if (!response.body || typeof response.body !== 'object') return true;
  const payload = response.body as Record<string, unknown>;
  if (typeof payload.Success === 'boolean') {
    return payload.Success;
  }
  return true;
}

function extractResponseMessage(body: Record<string, unknown> | string): string {
  if (typeof body === 'string') return body;
  if (!body || typeof body !== 'object') return '';
  return String((body.Message as string | undefined) || (body.error as string | undefined) || '').trim();
}

function asBoolean(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'y';
  }
  if (typeof value === 'number') return value !== 0;
  return false;
}

function extractPagingState(body: Record<string, unknown> | string): { moreRowsExist: boolean; bookmark: string | null } {
  if (!body || typeof body !== 'object') return { moreRowsExist: false, bookmark: null };
  const payload = body as Record<string, unknown>;
  const bookmark =
    typeof payload.Bookmark === 'string'
      ? payload.Bookmark.trim()
      : typeof payload.bookmark === 'string'
        ? payload.bookmark.trim()
        : '';
  return {
    moreRowsExist: asBoolean(payload.MoreRowsExist ?? payload.moreRowsExist),
    bookmark: bookmark || null,
  };
}

function normalizeCsiLoadPaging(endpointPath: string, mode: 'FIRST' | 'NEXT', bookmark?: string | null): string {
  const [path, queryString = ''] = endpointPath.split('?');
  const params = new URLSearchParams(queryString);
  params.set('loadtype', mode);
  if (mode === 'NEXT' && bookmark && bookmark.trim()) {
    params.set('bookmark', bookmark.trim());
  } else {
    params.delete('bookmark');
  }
  const nextQuery = params.toString();
  return nextQuery ? `${path}?${nextQuery}` : path;
}

function appendBookmarkToEndpoint(endpointPath: string, bookmark: string): string {
  return normalizeCsiLoadPaging(endpointPath, 'NEXT', bookmark);
}

function formatCsiDateLiteral(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatCsiCompactDateLiteral(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}${month}${day}`;
}

/**
 * Exclusive upper bound for CSI date filters, i.e. the day after `date`.
 *
 * CSI date columns carry a time component ('20260903 16:40:32.357'), so
 * comparing one to a date-only literal treats that literal as midnight and
 * `<= end` silently drops every row stamped during the end day. Windows end on
 * the day being synced, so this discarded the newest business day on every run:
 * Atlantic's 2 AM Sep 5 sync ended Sep 4, filtered `RecordDate <= '20260904'`,
 * and returned nothing past Sep 3 16:40 — the AP check run was in CSI the whole
 * time. Re-syncing could never recover it because each backfill chunk applied
 * the same bound. Always pair this with `<` rather than `<=`.
 */
function nextUtcDay(date: Date): Date {
  return new Date(startOfUtcDay(date).getTime() + 86400000);
}

function formatCsiCompactDateLiteralExclusiveEnd(date: Date): string {
  return formatCsiCompactDateLiteral(nextUtcDay(date));
}

function formatCsiDateLiteralExclusiveEnd(date: Date): string {
  return formatCsiDateLiteral(nextUtcDay(date));
}

function formatCsiDateTimeLiteral(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  const hour = String(date.getUTCHours()).padStart(2, '0');
  const minute = String(date.getUTCMinutes()).padStart(2, '0');
  const second = String(date.getUTCSeconds()).padStart(2, '0');
  const millisecond = String(date.getUTCMilliseconds()).padStart(3, '0');
  return `${year}-${month}-${day} ${hour}:${minute}:${second}.${millisecond}`;
}

function buildSlInvHdrsWindowFilter(window?: SyncWindow, field = 'InvDate'): string | null {
  if (!window) return null;
  const start = formatCsiDateLiteral(window.startDate);
  const endExclusive = formatCsiDateLiteralExclusiveEnd(window.endDate);
  return `(${field} >= '${start}' and ${field} < '${endExclusive}')`;
}

/**
 * Invoices dated in the window, plus any created or changed in it. Clients key
 * invoices and memos days or weeks after their invoice date (Atlantic's
 * #202605804 is dated Oct 12 but was entered Nov 2), so an invoice-date window
 * alone never sees them once that date's pull has run.
 */
function buildInvoiceWindowFilter(window: SyncWindow | undefined, dateField: string): string | null {
  const invoiceDateFilter = buildSlInvHdrsWindowFilter(window, dateField);
  const recordDateFilter = buildSlInvHdrsWindowFilter(window, 'RecordDate');
  if (!invoiceDateFilter || !recordDateFilter) return null;
  return `(${invoiceDateFilter} or ${recordDateFilter})`;
}

// SLInvItems does not exist in every CSI tenant; SLInvItemAlls carries the
// same posted invoice lines with the header date and customer joined in.
function isInvoiceLineProgram(programId: string | null | undefined): boolean {
  const upper = String(programId || '').trim().toUpperCase();
  return upper === 'SLINVITEMS' || upper === 'SLINVITEMALLS';
}

function buildSlLedgersPeriodFilter(window?: SyncWindow, site?: string): string | null {
  if (!window) return null;
  const startYear = window.startDate.getUTCFullYear();
  const startPeriod = window.startDate.getUTCMonth() + 1;
  const endYear = window.endDate.getUTCFullYear();
  const endPeriod = window.endDate.getUTCMonth() + 1;
  const pad = (value: number) => String(Math.max(1, Math.floor(value))).padStart(2, '0');
  const startPeriodToken = pad(startPeriod);
  const endPeriodToken = pad(endPeriod);

  // Daily overlap keeps fetch scope tight to the current accounting period.
  // Backfill/manual must span a period range across months/years.
  const periodClause =
    window.mode === 'daily_overlap'
      ? `(ControlYear='${endYear}' and ControlPeriod='${endPeriodToken}')`
      : `(
          (ControlYear > '${startYear}' or (ControlYear='${startYear}' and ControlPeriod >= '${startPeriodToken}'))
          and
          (ControlYear < '${endYear}' or (ControlYear='${endYear}' and ControlPeriod <= '${endPeriodToken}'))
        )`;
  // SLLedgers is the accounting ledger source. Period-close/posting workflows can
  // create entries for a ControlYear/ControlPeriod after the calendar month end,
  // so adding a TransDate window here drops late-posted period activity. Filter by
  // accounting period only and let downstream transforms use TransDate for facts.
  const clauses = [periodClause];
  const siteValue = String(site || '').trim();
  if (siteValue) {
    const safeSite = siteValue.replace(/'/g, "''");
    clauses.unshift(`Site='${safeSite}'`);
  }
  return `(${clauses.join(' and ')})`;
}

function buildSlGlTransWindowFilter(window?: SyncWindow, site?: string): string | null {
  if (!window) return null;
  const start = formatCsiDateLiteral(window.startDate);
  const end = formatCsiDateLiteral(window.endDate);
  const clauses = [`(TransDate >= '${start}' and TransDate <= '${end}')`];
  const siteValue = String(site || '').trim();
  if (siteValue) {
    const safeSite = siteValue.replace(/'/g, "''");
    clauses.unshift(`Site='${safeSite}'`);
  }
  return `(${clauses.join(' and ')})`;
}

function buildGlAcctPeriodBalancesWindowFilter(window?: SyncWindow, site?: string): string | null {
  if (!window) return null;
  const startYear = window.startDate.getUTCFullYear();
  const startPeriod = window.startDate.getUTCMonth() + 1;
  const endYear = window.endDate.getUTCFullYear();
  const endPeriod = window.endDate.getUTCMonth() + 1;
  if (endYear < startYear || (endYear === startYear && endPeriod < startPeriod)) return null;
  // Keep this filter compact and numeric-only; some CSI tenants reject long
  // OR chains and quoted numeric period operands with IllegalFilterException.
  return `(
    (FiscalYear > ${startYear} or (FiscalYear = ${startYear} and FiscalPeriod >= ${startPeriod}))
    and
    (FiscalYear < ${endYear} or (FiscalYear = ${endYear} and FiscalPeriod <= ${endPeriod}))
  )`;
}

function buildSlArtransWindowFilter(window?: SyncWindow, site?: string): string | null {
  if (!window) return null;
  const start = formatCsiDateLiteral(window.startDate);
  const endExclusive = formatCsiDateLiteralExclusiveEnd(window.endDate);
  const clauses = [`(InvDate >= '${start}' and InvDate < '${endExclusive}')`];
  const siteValue = String(site || '').trim();
  if (siteValue) {
    const safeSite = siteValue.replace(/'/g, "''");
    clauses.unshift(`Site='${safeSite}'`);
  }
  return `(${clauses.join(' and ')})`;
}

function buildSlArtransAsOfFilter(
  window?: SyncWindow,
  site?: string,
  includeFullArFactHistory = false
): string | null {
  if (!window) return null;
  const collectibleStartDate = includeFullArFactHistory
    ? new Date(Date.UTC(2023, 0, 1))
    : new Date(
        startOfUtcDay(window.endDate).getTime() -
          AR_EOD_COLLECTIBLE_LOOKBACK_DAYS * 24 * 60 * 60 * 1000
      );
  const collectibleStart = formatCsiCompactDateLiteral(collectibleStartDate);
  const endExclusive = formatCsiCompactDateLiteralExclusiveEnd(window.endDate);
  const clauses = [`(RecordDate < '${endExclusive}')`, `(InvDate >= '${collectibleStart}')`];
  return `(${clauses.join(' and ')})`;
}

function buildSlCustDrftsAsOfFilter(window?: SyncWindow, site?: string): string | null {
  if (!window) return null;
  const endExclusive = formatCsiCompactDateLiteralExclusiveEnd(window.endDate);
  const clauses = [`(InvDate < '${endExclusive}')`];
  return `(${clauses.join(' and ')})`;
}

/** As-of window for AP open-item / collectible pulls (mirrors SLArtrans as-of). */
function buildSlAptrxAsOfFilter(window?: SyncWindow, site?: string): string | null {
  if (!window) return null;
  const AP_OPEN_COLLECTIBLE_LOOKBACK_DAYS = 150;
  // Vouchers arrive via SLVchHdrs, which carries full history, while payments
  // arrive only through this filter. A 150-day payment window against an
  // unbounded voucher feed leaves any voucher whose payment fell outside the
  // covered slices looking permanently open — Atlantic accumulated ~200 such
  // vouchers a year, $5.8M in total. Reach back to the AP history floor so the
  // two feeds have matching depth; there is no point requesting payments older
  // than the earliest bill we retain. Daily incremental pulls are unaffected:
  // they use buildCsiRecordDateWindowFilter, not this as-of branch.
  const lookbackStartDate = new Date(
    Date.UTC(
      window.endDate.getUTCFullYear(),
      window.endDate.getUTCMonth(),
      window.endDate.getUTCDate() - AP_OPEN_COLLECTIBLE_LOOKBACK_DAYS
    )
  );
  const collectibleStartDate = new Date(
    Math.min(lookbackStartDate.getTime(), AP_MIN_BILL_DATE.getTime())
  );
  const collectibleStart = formatCsiCompactDateLiteral(collectibleStartDate);
  const endExclusive = formatCsiCompactDateLiteralExclusiveEnd(window.endDate);
  // Do not inject a Site predicate here, for the same reason as SLVCHHDRS: the
  // IDO does not expose Site, so CSI rejects the entire filter with
  // IllegalFilterException and the pull returns nothing. Site is already
  // scoped by the request header. The daily incremental path for this IDO
  // omits Site too; only this as-of branch carried it.
  const clauses = [`(RecordDate < '${endExclusive}')`, `(RecordDate >= '${collectibleStart}')`];
  return `(${clauses.join(' and ')})`;
}

function buildCsiRecordDateWindowFilter(params: {
  window?: SyncWindow;
  field?: string;
  site?: string;
  includeSitePredicate?: boolean;
}): string | null {
  if (!params.window) return null;
  const field = String(params.field || 'RecordDate').trim() || 'RecordDate';
  const start = formatCsiCompactDateLiteral(params.window.startDate);
  const endExclusive = formatCsiCompactDateLiteralExclusiveEnd(params.window.endDate);
  const clauses = [`(${field} >= '${start}' and ${field} < '${endExclusive}')`];
  if (params.includeSitePredicate) {
    const siteValue = String(params.site || '').trim();
    if (siteValue) {
      const safeSite = siteValue.replace(/'/g, "''");
      clauses.unshift(`Site='${safeSite}'`);
    }
  }
  return `(${clauses.join(' and ')})`;
}

const SL_VCHHDRS_SAFE_PROPERTIES = [
  'VendNum',
  'VadName',
  'Voucher',
  'VouchSeq',
  'InvNum',
  'InvDate',
  'DistDate',
  'RecordDate',
  'Type',
  'InvAmt',
  'DiscPct',
  'TermsCode',
  'ExchRate',
  'PreRegister',
  'InWorkflow',
  'PostFromPo',
  'ApAcct',
];

function buildSlVchHdrsAsOfFilter(window?: SyncWindow, site?: string): string | null {
  if (!window || window.mode === 'daily_overlap') return null;
  // SLVCHHDRS in this CSI tenant accepts compact numeric date literals for RecordDate
  // more reliably than hyphenated dates during filtered backfills.
  const historyStart = formatCsiCompactDateLiteral(AP_MIN_BILL_DATE);
  const endExclusive = formatCsiCompactDateLiteralExclusiveEnd(window.endDate);
  // Do not inject Site predicates here. This tenant succeeds with the site header,
  // but can reject or ignore explicit Site clauses on SLVCHHDRS filters.
  const clauses = [`(RecordDate >= '${historyStart}')`, `(RecordDate < '${endExclusive}')`];
  return `(${clauses.join(' and ')})`;
}

function buildCanonicalSlVchHdrsBaseEndpointPath(
  endpointPath: string,
  window?: SyncWindow,
  site?: string,
  options?: { noFullPulls?: boolean; useApVoucherHistoryFloor?: boolean }
): string {
  const [path] = endpointPath.split('?');
  const params = new URLSearchParams();
  const asOfFilter =
    window && (options?.noFullPulls || window.mode === 'daily_overlap' || !options?.useApVoucherHistoryFloor)
      ? buildCsiRecordDateWindowFilter({ window, field: 'RecordDate', includeSitePredicate: false })
      : buildSlVchHdrsAsOfFilter(window, site);
  if (asOfFilter) params.set('filter', asOfFilter);
  params.set('recordCap', '1000');
  params.set('orderby', 'RecordDate desc, Voucher desc');
  const withBaseParams = params.toString() ? `${path}?${params.toString()}` : path;
  return ensureCsiProperties(withBaseParams, SL_VCHHDRS_SAFE_PROPERTIES);
}

function assertSlVchHdrsCanonicalEndpointPath(endpointPath: string, window?: SyncWindow): string {
  const [path, queryString = ''] = endpointPath.split('?');
  if (!/\/IDORequestService\/ido\/load\/SLVchHdrs/i.test(path)) {
    throw new Error(`SLVCHHDRS canonical path mismatch: ${endpointPath}`);
  }

  const params = new URLSearchParams(queryString);
  const filter = String(params.get('filter') || '').trim();
  if (window && window.mode !== 'daily_overlap' && !/RecordDate/i.test(filter)) {
    throw new Error(`SLVCHHDRS canonical path missing RecordDate filter: ${endpointPath}`);
  }

  const orderBy = String(params.get('orderby') || params.get('orderBy') || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (orderBy !== 'recorddate desc, voucher desc') {
    throw new Error(`SLVCHHDRS canonical path missing orderby invariant: ${endpointPath}`);
  }

  const properties = new Set(
    String(params.get('properties') || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)
  );
  const missingProperties = SL_VCHHDRS_SAFE_PROPERTIES.filter((property) => !properties.has(property));
  if (missingProperties.length > 0) {
    throw new Error(
      `SLVCHHDRS canonical path missing properties [${missingProperties.join(', ')}]: ${endpointPath}`
    );
  }

  return endpointPath;
}

function classifySlVchHdrsBookmarkShape(bookmark: string | null | undefined): 'empty' | 'legacy' | 'canonical' | 'unknown' {
  if (!bookmark) return 'empty';
  const raw = String(bookmark).trim();
  if (!raw) return 'empty';

  const hasRecordDate = /RecordDate/i.test(raw);
  const hasVoucher = /Voucher/i.test(raw);
  const hasVendNum = /VendNum/i.test(raw);
  const hasRowPointer = /RowPointer/i.test(raw);

  if (hasVoucher && hasVendNum && !hasRecordDate) return 'legacy';
  if (hasRecordDate && hasVoucher && hasRowPointer) return 'canonical';
  return 'unknown';
}

function assertSlVchHdrsCanonicalBookmark(bookmark: string | null | undefined): string | null {
  if (!bookmark) return null;
  const normalizedBookmark = String(bookmark).trim();
  if (!normalizedBookmark) return null;

  const shape = classifySlVchHdrsBookmarkShape(normalizedBookmark);
  if (shape === 'legacy') {
    throw new Error(`SLVCHHDRS received legacy/raw bookmark shape: ${normalizedBookmark}`);
  }
  if (shape !== 'canonical') {
    throw new Error(`SLVCHHDRS bookmark is not canonical: ${normalizedBookmark}`);
  }

  return normalizedBookmark;
}

function isSlVchHdrsProgramLike(params: {
  programId?: string | null;
  row?: Pick<InforProgramRow, 'miProgram' | 'endpointPath'> | null;
  endpointPath?: string | null;
}): boolean {
  const normalizedProgramId = String(params.programId || '').trim().toUpperCase();
  if (normalizedProgramId === 'SLVCHHDRS') return true;

  const normalizedRowProgram = String(params.row?.miProgram || '').trim().toUpperCase();
  if (normalizedRowProgram === 'SLVCHHDRS') return true;

  const endpointCandidates = [params.endpointPath, params.row?.endpointPath];
  return endpointCandidates.some((value) =>
    /\/IDORequestService\/ido\/load\/SLVchHdrs(?:[/?]|$)/i.test(String(value || '').trim())
  );
}

function assertSlVchHdrsPersistedBatchPath(endpointPath: string | null | undefined, sourcePath: string, window?: SyncWindow): string | null {
  if (!endpointPath) return null;
  const normalizedEndpointPath = assertSlVchHdrsCanonicalEndpointPath(String(endpointPath), window);
  const [, queryString = ''] = normalizedEndpointPath.split('?');
  const searchParams = new URLSearchParams(queryString);
  assertSlVchHdrsCanonicalBookmark(searchParams.get('bookmark'));
  console.error(
    JSON.stringify({
      event: 'slvchhdrs_rawbatch_write',
      sourcePath,
      endpointPath: normalizedEndpointPath,
      bookmarkShape: classifySlVchHdrsBookmarkShape(searchParams.get('bookmark')),
      stack: new Error().stack,
    })
  );
  return normalizedEndpointPath;
}

function buildCanonicalSlVchHdrsEndpointPath(
  endpointPath: string,
  window?: SyncWindow,
  site?: string,
  bookmark?: string | null,
  options?: { noFullPulls?: boolean; useApVoucherHistoryFloor?: boolean }
): string {
  const canonicalBaseEndpointPath = assertSlVchHdrsCanonicalEndpointPath(
    buildCanonicalSlVchHdrsBaseEndpointPath(endpointPath, window, site, options),
    window
  );
  const canonicalEndpointPath = bookmark
    ? appendBookmarkToEndpoint(canonicalBaseEndpointPath, bookmark)
    : normalizeCsiLoadPaging(canonicalBaseEndpointPath, 'FIRST');
  return assertSlVchHdrsCanonicalEndpointPath(canonicalEndpointPath, window);
}

type SlVchHdrsFetchResult = {
  initialEndpointPath: string;
  effectiveEndpointPath: string;
  response: Awaited<ReturnType<typeof callInforIonApi>>;
  rawRecords: Record<string, unknown>[];
  pagesFetched: number;
  paginationTruncated: boolean;
  paginationBookmarkStalled: boolean;
  paginationState: { moreRowsExist: boolean; bookmark: string | null };
};

async function fetchSlVchHdrsCanonicalPages(params: {
  credentials: InforM3Credentials;
  baseEndpointPath: string;
  window?: SyncWindow;
  site?: string;
  inputBookmark?: string | null;
  noFullPulls?: boolean;
  requestTimeoutMs: number;
  headers?: Record<string, string>;
  maxPagesPerRequest: number;
  debugSync: boolean;
  syncRunId: string;
  snapshotDate: Date;
  absoluteProgramOffset: number;
  reqIndex: number;
  startedAt: number;
}): Promise<SlVchHdrsFetchResult> {
  const canonicalBaseEndpointPath = assertSlVchHdrsCanonicalEndpointPath(
    buildCanonicalSlVchHdrsBaseEndpointPath(params.baseEndpointPath, params.window, params.site, {
      noFullPulls: params.noFullPulls === true,
    }),
    params.window
  );
  const describeEndpoint = (endpointPath: string) => {
    const [, queryString = ''] = endpointPath.split('?');
    const searchParams = new URLSearchParams(queryString);
    const orderBy = String(searchParams.get('orderby') || searchParams.get('orderBy') || '');
    return {
      filterPresent: /RecordDate/i.test(String(searchParams.get('filter') || '')),
      orderByPresent: /RecordDate/i.test(orderBy) && /Voucher/i.test(orderBy),
    };
  };

  const buildEndpointForBookmark = (bookmark: string | null, phase: 'initial' | 'next', priorEndpointPath?: string): string => {
    const canonicalBookmark = assertSlVchHdrsCanonicalBookmark(bookmark);
    const nextEndpointPath = assertSlVchHdrsCanonicalEndpointPath(
      canonicalBookmark
        ? appendBookmarkToEndpoint(canonicalBaseEndpointPath, canonicalBookmark)
        : normalizeCsiLoadPaging(canonicalBaseEndpointPath, 'FIRST'),
      params.window
    );
    if (params.debugSync) {
      const endpointShape = describeEndpoint(nextEndpointPath);
      const bookmarkShape = classifySlVchHdrsBookmarkShape(canonicalBookmark);
      console.log(
        JSON.stringify({
          event: 'slvchhdrs_endpoint_mutation',
          phase,
          syncRunId: params.syncRunId,
          snapshotDate: params.snapshotDate.toISOString(),
          absoluteProgramOffset: params.absoluteProgramOffset,
          reqIndex: params.reqIndex,
          canonicalBaseEndpointPath,
          priorEndpointPath: priorEndpointPath || null,
          bookmark: canonicalBookmark,
          bookmarkShape,
          filterPresent: endpointShape.filterPresent,
          orderByPresent: endpointShape.orderByPresent,
          nextEndpointPath,
        })
      );
    }
    return nextEndpointPath;
  };

  const initialEndpointPath = buildEndpointForBookmark(params.inputBookmark || null, 'initial');
  let effectiveEndpointPath = initialEndpointPath;
  let response = await callInforIonApi(params.credentials, initialEndpointPath, {
    timeoutMs: params.requestTimeoutMs,
    headers: params.headers,
    meta: {
      programId: 'SLVCHHDRS',
      sourcePath: 'slvchhdrs.pagination.initial',
      syncRunId: params.syncRunId,
      businessDateIso: params.snapshotDate.toISOString().slice(0, 10),
    },
  });
  if (params.debugSync) {
    console.log(
      JSON.stringify({
        event: 'sync_request_first_response',
        syncRunId: params.syncRunId,
        moduleType: 'ap',
        programId: 'SLVCHHDRS',
        absoluteProgramOffset: params.absoluteProgramOffset,
        reqIndex: params.reqIndex,
        responseStatus: response.status,
        elapsedMs: Date.now() - params.startedAt,
      })
    );
  }

  let rawRecords = extractRecords(response.body);
  let pagesFetched = 1;
  let paginationTruncated = false;
  let paginationBookmarkStalled = false;
  let paginationState =
    /\/IDORequestService\/ido\/load\//i.test(effectiveEndpointPath) && isTransportAndPayloadSuccess(response)
      ? extractPagingState(response.body)
      : { moreRowsExist: false, bookmark: null };

  while (
    paginationState.moreRowsExist &&
    paginationState.bookmark &&
    pagesFetched < params.maxPagesPerRequest
  ) {
    const priorBookmark = paginationState.bookmark;
    const nextEndpointPath = buildEndpointForBookmark(priorBookmark, 'next', effectiveEndpointPath);
    const nextResponse = await callInforIonApi(params.credentials, nextEndpointPath, {
      timeoutMs: params.requestTimeoutMs,
      headers: params.headers,
      meta: {
        programId: 'SLVCHHDRS',
        sourcePath: 'slvchhdrs.pagination.next',
        syncRunId: params.syncRunId,
        businessDateIso: params.snapshotDate.toISOString().slice(0, 10),
      },
    });
    if (!isTransportAndPayloadSuccess(nextResponse)) {
      paginationTruncated = true;
      break;
    }
    const nextRecords = extractRecords(nextResponse.body);
    rawRecords = rawRecords.concat(nextRecords);
    response = nextResponse;
    effectiveEndpointPath = nextEndpointPath;
    pagesFetched += 1;
    paginationState = extractPagingState(nextResponse.body);
    if (
      paginationState.moreRowsExist &&
      paginationState.bookmark &&
      paginationState.bookmark === priorBookmark
    ) {
      paginationBookmarkStalled = true;
      paginationTruncated = true;
      break;
    }
  }

  if (params.debugSync) {
    console.log(
      JSON.stringify({
        event: 'sync_request_paging_complete',
        syncRunId: params.syncRunId,
        moduleType: 'ap',
        programId: 'SLVCHHDRS',
        absoluteProgramOffset: params.absoluteProgramOffset,
        reqIndex: params.reqIndex,
        pagesFetched,
        paginationTruncated,
        rawRecordCount: rawRecords.length,
        elapsedMs: Date.now() - params.startedAt,
      })
    );
  }

  return {
    initialEndpointPath,
    effectiveEndpointPath,
    response,
    rawRecords,
    pagesFetched,
    paginationTruncated,
    paginationBookmarkStalled,
    paginationState,
  };
}

function applyCsiSourceWindowAndSort(
  endpointPath: string,
  row: InforProgramRow,
  moduleType: ReturnType<typeof classifyModule>,
  window?: SyncWindow,
  options?: { noFullPulls?: boolean; includeFullArFactHistory?: boolean; useApVoucherHistoryFloor?: boolean }
): { endpointPath: string; applied: boolean; allowRetryWithoutSourceWindow: boolean } {
  if (!/\/IDORequestService\/ido\/load\//i.test(endpointPath)) {
    return { endpointPath, applied: false, allowRetryWithoutSourceWindow: true };
  }

  const noFullPulls = options?.noFullPulls === true;

  // Start with known high-volume CSI sources where narrowing by window materially
  // reduces repeated page scans and aligns payload coverage to the requested run.
  const ido = String(row.miProgram || '').trim().toUpperCase();
  const [path, queryString = ''] = endpointPath.split('?');
  const params = new URLSearchParams(queryString);
  if (ido === 'SLITEMVENDS' || ido === 'SLITEMVENDPRICES') {
    const filter = buildCsiRecordDateWindowFilter({ window, field: 'RecordDate', includeSitePredicate: false });
    if (filter) params.set('filter', filter);
    if (!params.get('orderby') && !params.get('orderBy')) params.set('orderby', 'RecordDate desc');
    if (!params.get('recordCap')) params.set('recordCap', '1000');
    const next = params.toString();
    return { endpointPath: next ? `${path}?${next}` : path, applied: true, allowRetryWithoutSourceWindow: !filter };
  }
  if (moduleType === 'sales' && ido === 'SLCOITEMS') {
    if (noFullPulls && window) {
      const filter = buildCsiRecordDateWindowFilter({ window, field: 'RecordDate', includeSitePredicate: false });
      if (filter) params.set('filter', filter);
    }
    // SLCoitems must page deterministically across the full order-line universe.
    // Do not rely on implicit backend ordering.
    if (!params.get('orderby') && !params.get('orderBy')) {
      // Prefer newest order-number band first so overlap with SLCos can be validated quickly.
      params.set('orderby', 'CoNum desc, CoLine desc, CoRelease desc');
    }
    if (!params.get('recordCap')) params.set('recordCap', '1000');
    const next = params.toString();
    return { endpointPath: next ? `${path}?${next}` : path, applied: true, allowRetryWithoutSourceWindow: true };
  }
  if (moduleType === 'sales' && ido === 'SLINVHDRS') {
    const filter = buildInvoiceWindowFilter(window, 'InvDate');
    if (!filter) return { endpointPath, applied: false, allowRetryWithoutSourceWindow: true };
    if (!params.get('filter')) params.set('filter', filter);
    if (!params.get('orderby') && !params.get('orderBy')) params.set('orderby', 'InvDate desc, RecordDate desc');
    const next = params.toString();
    return { endpointPath: next ? `${path}?${next}` : path, applied: true, allowRetryWithoutSourceWindow: false };
  }
  if (moduleType === 'sales' && isInvoiceLineProgram(ido)) {
    const dateField = ido === 'SLINVITEMALLS' ? 'InvhdrInvDate' : 'InvDate';
    const filter = buildInvoiceWindowFilter(window, dateField);
    if (!filter) return { endpointPath, applied: false, allowRetryWithoutSourceWindow: true };
    if (!params.get('filter')) params.set('filter', filter);
    if (!params.get('orderby') && !params.get('orderBy')) params.set('orderby', `${dateField} desc, RecordDate desc`);
    if (!params.get('recordCap')) params.set('recordCap', '1000');
    const next = params.toString();
    return { endpointPath: next ? `${path}?${next}` : path, applied: true, allowRetryWithoutSourceWindow: false };
  }

  if (moduleType === 'gl' && ido === 'SLLEDGERS') {
    const filter = buildSlLedgersPeriodFilter(window, row.site);
    if (!filter) return { endpointPath, applied: false, allowRetryWithoutSourceWindow: true };
    // For SLLedgers, extract by accounting period instead of RecordDate ranges.
    // This avoids sparse month coverage and aligns to financial reporting periods.
    params.set('filter', filter);
    params.set('recordCap', '1000');
    if (!params.get('orderby') && !params.get('orderBy')) params.set('orderby', 'Site asc,TransNum asc');
    const next = params.toString();
    return { endpointPath: next ? `${path}?${next}` : path, applied: true, allowRetryWithoutSourceWindow: false };
  }

  // SLBankHdrs in this CSI tenant rejects filter expressions with
  // IllegalFilterException (including Site/RecordDate predicates).
  // Keep the request unfiltered and rely on downstream logic/sources.

  if (moduleType === 'gl' && ido === 'SLGLTRANS') {
    const filter = buildSlGlTransWindowFilter(window, row.site);
    if (!filter) return { endpointPath, applied: false, allowRetryWithoutSourceWindow: true };
    params.set('filter', filter);
    params.set('recordCap', '500');
    if (!params.get('orderby') && !params.get('orderBy')) params.set('orderby', 'TransDate desc, RecordDate desc');
    const next = params.toString();
    return { endpointPath: next ? `${path}?${next}` : path, applied: true, allowRetryWithoutSourceWindow: false };
  }
  if (moduleType === 'gl' && ido === 'GLACCTPERIODBALANCES') {
    const filter = buildGlAcctPeriodBalancesWindowFilter(window, row.site);
    if (!filter) return { endpointPath, applied: false, allowRetryWithoutSourceWindow: true };
    params.set('filter', filter);
    params.set('recordCap', '1000');
    if (!params.get('orderby') && !params.get('orderBy')) params.set('orderby', 'FiscalYear desc, FiscalPeriod desc, Acct asc');
    const next = params.toString();
    return { endpointPath: next ? `${path}?${next}` : path, applied: true, allowRetryWithoutSourceWindow: false };
  }

  if (moduleType === 'ar' && ido === 'SLARTRANS') {
    // SLArtrans snapshots need prior-period transactions to preserve historical open-item carryover.
    // For non-overlap runs, apply an as-of RecordDate cap (<= endDate) rather than a same-day InvDate slice.
    if (window && noFullPulls) {
      // This IDO is scoped by the CSI request site header, but rejects a Site
      // predicate combined with its RecordDate range (IllegalFilterException).
      const filter = buildCsiRecordDateWindowFilter({
        window,
        field: 'RecordDate',
        includeSitePredicate: false,
      });
      if (filter) params.set('filter', filter);
    } else if (window && window.mode !== 'daily_overlap') {
      const asOfFilter = buildSlArtransAsOfFilter(
        window,
        row.site,
        options?.includeFullArFactHistory === true
      );
      if (asOfFilter) params.set('filter', asOfFilter);
    }
    params.set('recordCap', '1000');
    if (!params.get('orderby') && !params.get('orderBy')) {
      params.set(
        'orderby',
        options?.includeFullArFactHistory === true ? 'RowPointer asc' : 'RecordDate desc, InvDate desc'
      );
    }
    const next = params.toString();
    return { endpointPath: next ? `${path}?${next}` : path, applied: true, allowRetryWithoutSourceWindow: false };
  }
  if (moduleType === 'ar' && ido === 'SLCUSTDRFTS') {
    if (window && noFullPulls) {
      const filter = buildCsiRecordDateWindowFilter({ window, field: 'RecordDate', includeSitePredicate: false });
      if (filter) params.set('filter', filter);
    } else if (window && window.mode !== 'daily_overlap') {
      const asOfFilter = buildSlCustDrftsAsOfFilter(window, row.site);
      if (asOfFilter) params.set('filter', asOfFilter);
    }
    params.set('recordCap', '1000');
    if (!params.get('orderby') && !params.get('orderBy')) params.set('orderby', 'CustNum asc, InvNum asc');
    const next = params.toString();
    return { endpointPath: next ? `${path}?${next}` : path, applied: true, allowRetryWithoutSourceWindow: false };
  }
  if (
    moduleType === 'ap' &&
    (ido === 'SLAPTRX' || ido === 'SLAPTRXP' || ido === 'SLAPTRXPS' || ido === 'SLAPTRXS')
  ) {
    if (window && noFullPulls) {
      // Daily incremental: activity for the RecordDate window (vouchers/payments that moved).
      const filter = buildCsiRecordDateWindowFilter({ window, field: 'RecordDate', includeSitePredicate: false });
      if (filter) params.set('filter', filter);
    } else if (window && window.mode !== 'daily_overlap') {
      // Backfill / as-of: collectible AP window so open-item fields can cover
      // unpaid bills older than "today" (not just same-day activity).
      const asOfFilter = buildSlAptrxAsOfFilter(window, row.site);
      if (asOfFilter) params.set('filter', asOfFilter);
    }
    params.set('recordCap', '1000');
    if (!params.get('orderby') && !params.get('orderBy')) params.set('orderby', 'RecordDate desc, Voucher desc');
    const next = params.toString();
    return { endpointPath: next ? `${path}?${next}` : path, applied: true, allowRetryWithoutSourceWindow: false };
  }
  if (isSlVchHdrsProgramLike({ programId: ido, row, endpointPath })) {
    return {
      endpointPath: buildCanonicalSlVchHdrsEndpointPath(endpointPath, window, row.site, null, {
        noFullPulls,
        useApVoucherHistoryFloor: options?.useApVoucherHistoryFloor,
      }),
      applied: true,
      allowRetryWithoutSourceWindow: false,
    };
  }

  return { endpointPath, applied: false, allowRetryWithoutSourceWindow: true };
}

const SLINVHDRS_KEYSET_PREFIX = 'slinvhdrs-keyset:';
type SlInvHdrsKeyset = {
  invDate: string;
  recordDate: string | null;
};
const SLCUSTOMERS_KEYSET_PREFIX = 'slcustomers-keyset:';
type SlCustomersKeyset = {
  custNum: string;
  custSeq: string;
};
const SLARTRANS_KEYSET_PREFIX = 'slartrans-keyset:';
type SlArtransKeyset = {
  rowPointer: string;
};
const SLLEDGERS_KEYSET_PREFIX = 'slledgers-keyset:';
type SlLedgersKeyset = {
  site: string;
  transNum: string;
};
const AR_EOD_COLLECTIBLE_LOOKBACK_DAYS = 150;

function encodeSlInvHdrsKeysetBookmark(value: SlInvHdrsKeyset): string {
  const encoded = Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  return `${SLINVHDRS_KEYSET_PREFIX}${encoded}`;
}

function decodeSlInvHdrsKeysetBookmark(value: string | null): SlInvHdrsKeyset | null {
  if (!value || !value.startsWith(SLINVHDRS_KEYSET_PREFIX)) return null;
  const encoded = value.slice(SLINVHDRS_KEYSET_PREFIX.length).trim();
  if (!encoded) return null;
  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<SlInvHdrsKeyset>;
    if (!decoded || typeof decoded.invDate !== 'string' || !decoded.invDate.trim()) return null;
    return {
      invDate: decoded.invDate.trim(),
      recordDate: typeof decoded.recordDate === 'string' && decoded.recordDate.trim() ? decoded.recordDate.trim() : null,
    };
  } catch {
    return null;
  }
}

function applySlInvHdrsKeysetCursor(endpointPath: string, keyset: SlInvHdrsKeyset): string {
  const [path, queryString = ''] = endpointPath.split('?');
  const params = new URLSearchParams(queryString);
  const existingFilter = params.get('filter');
  const continuationCondition = keyset.recordDate
    ? `((InvDate < '${keyset.invDate}') or (InvDate = '${keyset.invDate}' and RecordDate < '${keyset.recordDate}'))`
    : `(InvDate < '${keyset.invDate}')`;
  params.set('filter', existingFilter ? `(${existingFilter}) and ${continuationCondition}` : continuationCondition);
  params.delete('bookmark');
  const next = params.toString();
  return next ? `${path}?${next}` : path;
}

function buildSlInvHdrsKeysetBookmarkFromRecords(records: Record<string, unknown>[]): string | null {
  if (!records.length) return null;
  const lastRecord = records[records.length - 1];
  const invDate = parseMaybeDate(pickString(lastRecord, ['InvDate', 'invoiceDate', 'date']));
  if (!invDate) return null;
  const recordDate = parseMaybeDate(pickString(lastRecord, ['RecordDate', 'recordDate']));
  return encodeSlInvHdrsKeysetBookmark({
    invDate: formatCsiDateLiteral(invDate),
    recordDate: recordDate ? formatCsiDateTimeLiteral(recordDate) : null,
  });
}

function encodeSlCustomersKeysetBookmark(value: SlCustomersKeyset): string {
  const encoded = Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  return `${SLCUSTOMERS_KEYSET_PREFIX}${encoded}`;
}

function decodeSlCustomersKeysetBookmark(value: string | null): SlCustomersKeyset | null {
  if (!value || !value.startsWith(SLCUSTOMERS_KEYSET_PREFIX)) return null;
  const encoded = value.slice(SLCUSTOMERS_KEYSET_PREFIX.length).trim();
  if (!encoded) return null;
  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<SlCustomersKeyset>;
    if (!decoded || typeof decoded.custNum !== 'string' || !decoded.custNum.trim()) return null;
    const custNum = decoded.custNum.trim();
    const custSeq = typeof decoded.custSeq === 'string' && decoded.custSeq.trim() ? decoded.custSeq.trim() : '0';
    return { custNum, custSeq };
  } catch {
    return null;
  }
}

function applySlCustomersKeysetCursor(endpointPath: string, keyset: SlCustomersKeyset): string {
  const [path, queryString = ''] = endpointPath.split('?');
  const params = new URLSearchParams(queryString);
  const existingFilter = params.get('filter');
  const continuationCondition = `((CustNum > '${keyset.custNum}') or (CustNum = '${keyset.custNum}' and CustSeq > ${keyset.custSeq}))`;
  params.set('filter', existingFilter ? `(${existingFilter}) and ${continuationCondition}` : continuationCondition);
  if (!params.get('orderby') && !params.get('orderBy')) params.set('orderby', 'CustNum asc, CustSeq asc');
  params.delete('bookmark');
  const next = params.toString();
  return next ? `${path}?${next}` : path;
}

function buildSlCustomersKeysetBookmarkFromRecords(records: Record<string, unknown>[]): string | null {
  if (!records.length) return null;
  const lastRecord = records[records.length - 1];
  const custNum = pickString(lastRecord, ['CustNum', 'customerId', 'CUNO']);
  if (!custNum) return null;
  const custSeq = pickString(lastRecord, ['CustSeq', 'customerSeq']) || '0';
  return encodeSlCustomersKeysetBookmark({ custNum: custNum.trim(), custSeq: custSeq.trim() || '0' });
}

function encodeSlArtransKeysetBookmark(value: SlArtransKeyset): string {
  const encoded = Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  return `${SLARTRANS_KEYSET_PREFIX}${encoded}`;
}

function decodeSlArtransKeysetBookmark(value: string | null): SlArtransKeyset | null {
  if (!value || !value.startsWith(SLARTRANS_KEYSET_PREFIX)) return null;
  const encoded = value.slice(SLARTRANS_KEYSET_PREFIX.length).trim();
  if (!encoded) return null;
  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<SlArtransKeyset>;
    if (!decoded || typeof decoded.rowPointer !== 'string' || !decoded.rowPointer.trim()) return null;
    return { rowPointer: decoded.rowPointer.trim() };
  } catch {
    return null;
  }
}

function applySlArtransKeysetCursor(endpointPath: string, keyset: SlArtransKeyset): string {
  const [path, queryString = ''] = endpointPath.split('?');
  const params = new URLSearchParams(queryString);
  const existingFilter = params.get('filter');
  const continuationCondition = `(RowPointer > '${keyset.rowPointer}')`;
  params.set('filter', existingFilter ? `(${existingFilter}) and ${continuationCondition}` : continuationCondition);
  if (!params.get('orderby') && !params.get('orderBy')) params.set('orderby', 'RowPointer asc');
  params.delete('bookmark');
  const next = params.toString();
  return next ? `${path}?${next}` : path;
}

function buildSlArtransKeysetBookmarkFromRecords(records: Record<string, unknown>[]): string | null {
  if (!records.length) return null;
  const lastRecord = records[records.length - 1];
  const rowPointer = pickString(lastRecord, ['RowPointer', '_ItemId']);
  if (!rowPointer) return null;
  return encodeSlArtransKeysetBookmark({ rowPointer: rowPointer.trim() });
}

function encodeSlLedgersKeysetBookmark(value: SlLedgersKeyset): string {
  const encoded = Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  return `${SLLEDGERS_KEYSET_PREFIX}${encoded}`;
}

function decodeSlLedgersKeysetBookmark(value: string | null): SlLedgersKeyset | null {
  if (!value || !value.startsWith(SLLEDGERS_KEYSET_PREFIX)) return null;
  const encoded = value.slice(SLLEDGERS_KEYSET_PREFIX.length).trim();
  if (!encoded) return null;
  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<SlLedgersKeyset>;
    const site = typeof decoded.site === 'string' ? decoded.site.trim() : '';
    const transNum = typeof decoded.transNum === 'string' ? decoded.transNum.trim() : '';
    if (!site || !transNum) return null;
    return { site, transNum };
  } catch {
    return null;
  }
}

function applySlLedgersKeysetCursor(endpointPath: string, keyset: SlLedgersKeyset): string {
  const [path, queryString = ''] = endpointPath.split('?');
  const params = new URLSearchParams(queryString);
  const existingFilter = params.get('filter');
  const safeSite = keyset.site.replace(/'/g, "''");
  const transNumRaw = keyset.transNum.trim();
  const safeTransNum = transNumRaw.replace(/'/g, "''");
  const transNumExpr = /^-?\d+(\.\d+)?$/.test(transNumRaw) ? safeTransNum : `'${safeTransNum}'`;
  const continuationCondition = `((Site > '${safeSite}') or (Site = '${safeSite}' and TransNum > ${transNumExpr}))`;
  params.set('filter', existingFilter ? `(${existingFilter}) and ${continuationCondition}` : continuationCondition);
  params.set('orderby', 'Site asc,TransNum asc');
  params.delete('bookmark');
  const next = params.toString();
  return next ? `${path}?${next}` : path;
}

function buildSlLedgersKeysetBookmarkFromRecords(records: Record<string, unknown>[]): string | null {
  if (!records.length) return null;
  const lastRecord = records[records.length - 1];
  const site = pickString(lastRecord, ['Site', 'site']);
  const transNum = pickString(lastRecord, ['TransNum', 'transNum']);
  if (!site || !transNum || !/^\d+$/.test(transNum.trim())) return null;
  return encodeSlLedgersKeysetBookmark({ site: site.trim(), transNum: transNum.trim() });
}

function buildSlLedgersKeysetBookmarkFromCsiBookmark(bookmark: string | null): string | null {
  if (!bookmark) return null;
  const candidates = [bookmark];
  try {
    const decoded = decodeURIComponent(bookmark);
    if (decoded !== bookmark) candidates.push(decoded);
  } catch {}
  for (const candidate of candidates) {
    const fBlockMatch = candidate.match(/<F>([\s\S]*?)<\/F>/i) || candidate.match(/<L>([\s\S]*?)<\/L>/i);
    const fieldBlock = fBlockMatch?.[1];
    if (!fieldBlock) continue;
    const values = Array.from(fieldBlock.matchAll(/<v>([\s\S]*?)<\/v>/gi))
      .map((m) => String(m?.[1] || '').trim())
      .filter(Boolean);
    if (values.length < 2) continue;
    const site = values[0];
    const transNum = values[1];
    if (!site || !transNum) continue;
    return encodeSlLedgersKeysetBookmark({ site, transNum });
  }
  return null;
}

function resolveSlaPtrxFallbackPath(endpointPath: string): string | null {
  if (!/\/load\/SLAptrx|\/load\/SLAptrxp|\/load\/SLAptrxps/i.test(endpointPath)) return null;
  if (/\/load\/SLAptrx(?=\?|$)/i.test(endpointPath)) {
    return endpointPath.replace(/\/load\/SLAptrx(?=\?|$)/gi, '/load/SLAptrxps');
  }
  if (/\/load\/SLAptrxp(?=\?|$)/i.test(endpointPath)) {
    return endpointPath.replace(/\/load\/SLAptrxp(?=\?|$)/gi, '/load/SLAptrxps');
  }
  return endpointPath.replace(/\/load\/SLAptrxps/gi, '/load/SLAptrx');
}

const SLA_PTRXP_SAFE_PROPERTIES = [
  'VendNum',
  'VendaddrName',
  'UbVendName',
  'InvNum',
  'Voucher',
  'Type',
  'InvDate',
  'DueDate',
  'DistDate',
  'RecordDate',
  'CurrCode',
  'AmtPaid',
  'InvAmt',
  'DerAmtBal',
  'UbPayment',
  'UbOpening',
];
const SLA_PTRX_SAFE_PROPERTIES = ['VendNum', 'InvNum', 'InvDate', 'DueDate', 'CurrCode', 'Amount'];
const AP_IDO_CANDIDATES = ['SLAptrxps', 'SLAptrxp', 'SLAptrx', 'SLAptrxs', 'Aptrxps', 'Aptrxp', 'Aptrx', 'Aptrxs'];
const GL_TRANSACTION_SAFE_PROPERTIES = [
  'Acct',
  'TransDate',
  'DistDate',
  'DomAmount',
  'ForAmount',
  'Amount',
  'DrCr',
  'RecordDate',
  'Site',
  'TransNum',
  'Ref',
];
const GL_TRANSACTION_IDO_CANDIDATES = [
  'SLGlTrans',
  'SLGLTran',
  'SLGLDist',
  'SLJournalTrans',
  'SLTrans',
  'GLTran',
  'GLDist',
  'JournalTrans',
  'GlTrans',
  'SLLedgers',
];
const SL_COITEMS_SAFE_PROPERTIES = [
  'CoNum',
  'CoLine',
  'CoRelease',
  'CustNum',
  'CustItem',
  'OrderDate',
  'Item',
  'Stat',
  'Price',
  'Cost',
  'MatlCost',
  'QtyOrdered',
  'QtyShipped',
  'QtyInvoiced',
  'ExtPrice',
  'InvNum',
  'Whse',
  'DueDate',
];
const SL_POITEMS_SAFE_PROPERTIES = [
  'PoNum',
  'PoLine',
  'PoRelease',
  'Item',
  'Description',
  'QtyOrdered',
  'QtyReceived',
  'ItemCost',
  'RefType',
  'RefNum',
  'RefLineSuf',
  'DueDate',
  'Stat',
];
const MAX_CSI_PAGES_PER_REQUEST = 20;
// Required by the SGP Freight report. These are unioned with a company's saved
// SLItems projection at request time, preserving any company-specific fields.
const SLITEMS_FREIGHT_PROPERTIES = [
  'Item', 'Description', 'Stat', 'ProductCode', 'PMTCode', 'ChangeDate', 'RecordDate',
  'AvgUCost', 'AvgMatlCost', 'CurUCost', 'CurMatCost', 'CurMatlCost', 'DerUnitCost',
  'DerQtyOnHand', 'UnitCost', 'UnitWeight', 'BoxCubicDim', 'Height', 'Width', 'Length',
  'HtsCode', 'DerNonNettableStock', 'DerSafetyStock', 'DerQtyOrdered', 'OrderMult',
  'OrderMin', 'Revision', 'Country', 'Origin', 'CostType', 'CostMethod', 'PlanCode',
  'RatePerDay', 'LeadTime', 'ReasonCode', 'StatusChgUserCode',
];
// Corporate customer drives the customer group on the product and vendor pages.
const SLCUSTOMERS_GROUP_PROPERTIES = ['CustNum', 'Name', 'CustSeq', 'CorpCust', 'CorpadrName'];
const OPTIONAL_CSI_GL_SUMMARY_PROGRAMS = new Set([
  'GLACCTPERIODBALANCES',
  'SLGLACCTPERIODBALANCES',
  'GLACCOUNTBALANCES',
  'GLLEDGERPERIODS',
  'SLGLLEDGERPERIODS',
  'LEDGERBALANCES',
]);

function ensureCsiProperties(endpointPath: string, properties: string[]): string {
  const [path, queryString = ''] = endpointPath.split('?');
  const params = new URLSearchParams(queryString);
  params.set('properties', properties.join(','));
  if (!params.get('recordCap')) params.set('recordCap', '1000');
  const next = params.toString();
  return next ? `${path}?${next}` : path;
}

function unionCsiProperties(endpointPath: string, requiredProperties: string[]): string {
  const [path, queryString = ''] = endpointPath.split('?');
  const params = new URLSearchParams(queryString);
  const current = String(params.get('properties') || '')
    .split(',')
    .map((property) => property.trim())
    .filter(Boolean);
  const present = new Set(current.map((property) => property.toLowerCase()));
  const merged = [...current];
  for (const property of requiredProperties) {
    if (!present.has(property.toLowerCase())) {
      merged.push(property);
      present.add(property.toLowerCase());
    }
  }
  params.set('properties', merged.join(','));
  if (!params.get('recordCap')) params.set('recordCap', '1000');
  const next = params.toString();
  return next ? `${path}?${next}` : path;
}

function resolveSlaPtrxSafePropertyPath(endpointPath: string): string | null {
  if (!/\/load\/SLAptrx|\/load\/SLAptrxp|\/load\/SLAptrxps/i.test(endpointPath)) return null;
  const isXpsFamily = /\/load\/SLAptrxps|\/load\/SLAptrxp(?=\?|$)/i.test(endpointPath);
  return ensureCsiProperties(endpointPath, isXpsFamily ? SLA_PTRXP_SAFE_PROPERTIES : SLA_PTRX_SAFE_PROPERTIES);
}

// CSI has reported a missing IDO both as "IDO not found" and as
// "IDO 'SLGLTRANS' not found." Fallbacks to alternate IDOs depend on both.
function isCsiIdoNotFoundMessage(message: string): boolean {
  return /\bido\b(?:\s+'[^']*')?\s+not found/i.test(message);
}

function parseMissingPropertyFromMessage(message: string): string | null {
  const missingPropertyMatch = message.match(/Property\s+'?([A-Za-z0-9_]+)'?\s+not found/i);
  if (missingPropertyMatch?.[1]) return String(missingPropertyMatch[1]).trim();
  const invalidColumnMatch = message.match(/Invalid\s+column\s+name\s+'([A-Za-z0-9_]+)'/i);
  if (invalidColumnMatch?.[1]) return String(invalidColumnMatch[1]).trim();
  return null;
}

function removePropertyFromEndpoint(endpointPath: string, propertyName: string): string | null {
  const [path, queryString = ''] = endpointPath.split('?');
  const params = new URLSearchParams(queryString);
  const current = params.get('properties');
  if (!current) return null;
  const entries = current
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (!entries.length) return null;

  const filtered = entries.filter((entry) => entry.toLowerCase() !== propertyName.toLowerCase());
  if (filtered.length === entries.length || filtered.length === 0) return null;

  params.set('properties', filtered.join(','));
  const next = params.toString();
  return next ? `${path}?${next}` : path;
}

function buildApSlaPtrxCandidatePaths(endpointPath: string): string[] {
  if (!/\/load\//i.test(endpointPath)) return [];
  const candidates: string[] = [];
  const baseWithoutProperties = removePropertyFromEndpoint(endpointPath, '__noop__') || endpointPath;
  for (const ido of AP_IDO_CANDIDATES) {
    const pathWithIdo = baseWithoutProperties.replace(/\/load\/[^/?]+/i, `/load/${ido}`);
    const isXpsFamily = /xps$/i.test(ido);
    const safeProperties = isXpsFamily ? SLA_PTRXP_SAFE_PROPERTIES : SLA_PTRX_SAFE_PROPERTIES;
    candidates.push(ensureCsiProperties(pathWithIdo, safeProperties));
    candidates.push(ensureCsiProperties(pathWithIdo, ['VendNum', 'InvNum', 'InvDate', 'DueDate', 'Amount']));
  }
  return Array.from(new Set(candidates));
}

function buildGlTransactionCandidatePaths(endpointPath: string): string[] {
  if (!/\/load\//i.test(endpointPath)) return [];
  const candidates: string[] = [];
  const [path, queryString = ''] = endpointPath.split('?');
  const originalParams = new URLSearchParams(queryString);
  for (const ido of GL_TRANSACTION_IDO_CANDIDATES) {
    const candidatePath = path.replace(/\/load\/[^/?]+/i, `/load/${ido}`);
    const params = new URLSearchParams(originalParams.toString());
    params.set('properties', GL_TRANSACTION_SAFE_PROPERTIES.join(','));
    if (!params.get('recordCap')) params.set('recordCap', '1000');
    if (!params.get('orderby') && !params.get('orderBy')) {
      params.set('orderby', 'TransDate desc, RecordDate desc');
    }
    const nextQuery = params.toString();
    candidates.push(nextQuery ? `${candidatePath}?${nextQuery}` : candidatePath);
  }
  return Array.from(new Set(candidates));
}

function resolveSlCoitemsSafePath(endpointPath: string): string | null {
  if (!/\/load\/SLCoitems/i.test(endpointPath)) return null;
  return ensureCsiProperties(endpointPath, SL_COITEMS_SAFE_PROPERTIES);
}

function resolveSlPoItemsSafePath(endpointPath: string): string | null {
  if (!/\/load\/SLPoItems/i.test(endpointPath)) return null;
  return ensureCsiProperties(endpointPath, SL_POITEMS_SAFE_PROPERTIES);
}

function resolveCsiProgramId(row: InforProgramRow, endpointPath?: string): string {
  const configured = String(row.miProgram || '').trim();
  if (configured) return configured.toUpperCase();
  const sourcePath = String(endpointPath || row.endpointPath || '').trim();
  const match = sourcePath.match(/\/ido\/load\/([^/?]+)/i);
  return String(match?.[1] || '').trim().toUpperCase();
}

function shouldRetryWithoutSourceWindowHint(message: string): boolean {
  const normalized = message.trim().toLowerCase();
  if (!normalized) return false;
  return (
    normalized.includes('invalid parameter') ||
    normalized.includes('parameter') ||
    normalized.includes('syntax') ||
    normalized.includes('filter') ||
    normalized.includes('orderby') ||
    normalized.includes('column name')
  );
}

function shouldRetryWithoutMongooseConfig(message: string): boolean {
  const normalized = message.trim().toLowerCase();
  if (!normalized) return false;
  return (
    normalized.includes('invalidcredentials') ||
    normalized.includes('invalid credentials') ||
    normalized.includes('error authenticating user')
  );
}

function isOptionalCsiGlSummaryIdoMissing(params: {
  moduleType: ReturnType<typeof classifyModule>;
  row: InforProgramRow;
  endpointPath: string;
  payloadMessage: string;
}): boolean {
  const msg = params.payloadMessage.trim().toLowerCase();
  const program = String(params.row.miProgram || '').trim().toUpperCase();
  const endpoint = params.endpointPath.toLowerCase();

  // Optional GL summary IDOs can be absent on some tenants.
  if (params.moduleType === 'gl') {
    if (!isCsiIdoNotFoundMessage(msg)) return false;
    if (program && OPTIONAL_CSI_GL_SUMMARY_PROGRAMS.has(program)) return true;
    // Tenants without SLGLTRANS / chart-of-accounts IDOs source GL from SLLedgers.
    // A missing IDO cannot succeed on retry, and failing the task makes the
    // queue re-run the whole chunk, replaying already-persisted sources.
    if (program === 'SLGLTRANS' || GL_ACCOUNT_MASTER_PROGRAM_IDS.has(program)) return true;
    return (
      endpoint.includes('/load/glacctperiodbalances') ||
      endpoint.includes('/load/slglacctperiodbalances') ||
      endpoint.includes('/load/glaccountbalances') ||
      endpoint.includes('/load/glledgerperiods') ||
      endpoint.includes('/load/slglledgerperiods') ||
      endpoint.includes('/load/ledgerbalances')
    );
  }

  // SLCustDrfts is optional. Property variance by tenant (e.g., BalDue missing)
  // should not fail the whole AR chunk/run.
  if (params.moduleType === 'ar') {
    const isSlCustDrftsProgram = program === 'SLCUSTDRFTS' || endpoint.includes('/load/slcustdrfts');
    if (!isSlCustDrftsProgram) return false;
    const propertyMissing = msg.includes('property') && msg.includes('not found');
    return propertyMissing;
  }

  return false;
}

function isOptionalCsiGlPeriodBalancesFilterUnsupported(params: {
  moduleType: ReturnType<typeof classifyModule>;
  programId: string | null;
  payloadMessage: string;
}): boolean {
  if (params.moduleType !== 'gl') return false;
  if (String(params.programId || '').trim().toUpperCase() !== 'GLACCTPERIODBALANCES') return false;
  const msg = params.payloadMessage.trim().toLowerCase();
  return msg.includes('illegalfilterexception') || (msg.includes('loadcollection') && msg.includes('filter'));
}

function classifyModule(moduleName: string): 'cash' | 'ar' | 'ap' | 'customer' | 'sales' | 'inventory' | 'gl' | 'other' {
  const m = moduleName.trim().toLowerCase();
  if (m === 'cash' || m.includes('cash') || m.includes('bank')) return 'cash';
  if (m === 'ar' || m.includes('ar') || m.includes('receivable')) return 'ar';
  if (m === 'ap' || m.includes('ap') || m.includes('payable')) return 'ap';
  if (m === 'customer' || m.includes('customer')) return 'customer';
  if (m === 'sales' || m.includes('sales') || m.includes('invoice') || m.includes('order')) return 'sales';
  if (m === 'inventory' || m.includes('inventory') || m.includes('item')) return 'inventory';
  if (m === 'gl' || m.includes('ledger') || m.includes('general ledger')) return 'gl';
  return 'other';
}

function classifyModuleFromProgramId(
  programIdRaw: string | null | undefined
): ReturnType<typeof classifyModule> | null {
  const programId = String(programIdRaw || '').trim().toUpperCase();
  if (!programId) return null;

  if (
    programId === 'SLGLTRANS' ||
    programId === 'SLLEDGERS' ||
    programId === 'GLACCTPERIODBALANCES' ||
    GL_ACCOUNT_MASTER_PROGRAM_IDS.has(programId)
  ) return 'gl';
  if (programId === 'SLARTRANS' || programId === 'SLCUSTDRFTS') return 'ar';
  if (
    programId === 'SLAPTRX' ||
    programId === 'SLAPTRXPS' ||
    programId === 'SLAPTRXS' ||
    programId === 'SLVCHHDRS' ||
    programId === 'SLAPPMTS' ||
    programId === 'SLAPTRXP'
  )
    return 'ap';
  if (programId === 'SLCUSTOMERS') return 'customer';
  if (programId === 'SLBANKHDRS' || programId === 'SLBANKHDR') return 'cash';
  if (programId === 'SLITEMLOCS' || programId === 'SLITEMS' || programId === 'SLITEMWHSES') return 'inventory';
  if (programId === 'SLCOITEMS' || programId === 'SLCOS' || programId === 'SLCOHDRS' || programId === 'SLINVHDRS' || isInvoiceLineProgram(programId))
    return 'sales';

  return null;
}

function resolveRawCompletenessSourceKey(
  moduleType: 'cash' | 'ar' | 'ap' | 'customer' | 'sales' | 'inventory' | 'gl' | 'other'
): 'cash' | 'inventory' | 'sales' | 'ar' | 'ap' | null {
  if (moduleType === 'cash') return 'cash';
  if (moduleType === 'inventory') return 'inventory';
  if (moduleType === 'sales' || moduleType === 'customer') return 'sales';
  if (moduleType === 'ar') return 'ar';
  if (moduleType === 'ap') return 'ap';
  return null;
}

/**
 * Hard floor for any business event date we will INGEST into InforRawRecord.
 *
 * Anything older than this is dropped at the ingest boundary so the prod DB
 * never accumulates pre-cutoff history again. Existing pre-cutoff data is
 * removed by `tmp/drop-pre-cutoff.ts`.
 *
 * Programs without a meaningful business date (reference data: customers,
 * vendors, items, charts, banks, item locations, inventory headers) are
 * NEVER filtered — they represent current state.
 */
const INFOR_RAW_MIN_BUSINESS_DATE_COMPACT = '20230101'; // YYYYMMDD

const INFOR_RAW_DATE_FIELDS_BY_PROGRAM: Record<string, string[]> = {
  SLARTRANS: ['InvDate', 'RecordDate'],
  SLINVITEMS: ['InvDate', 'RecordDate'],
  SLINVITEMALLS: ['InvhdrInvDate', 'RecordDate'],
  SLAPTRX: ['InvDate', 'DistDate', 'RecordDate'],
  SLVCHHDRS: ['InvDate', 'RecordDate', 'DistDate'],
  SLAPTRXPS: ['InvDate', 'DistDate', 'RecordDate'],
  SLAPPMTS: ['CheckDate', 'DistDate', 'RecordDate'],
  SLCOS: ['OrderDate', 'RecordDate'],
  SLCOITEMS: ['OrderDate', 'DueDate', 'RecordDate'],
  SLGLTRANS: ['TransDate', 'DistDate', 'RecordDate'],
  SLLEDGERS: ['TransDate', 'RecordDate'],
  GLACCTPERIODBALANCES: ['PeriodEnd', 'PeriodEndDate'],
};

/**
 * Returns the YYYYMMDD prefix of the first non-empty CSI date field on the
 * record, or null if none of the configured fields carry a value.
 *
 * CSI emits dates as fixed-width 'YYYYMMDD HH:MM:SS.ms' strings, so a simple
 * substring on the leading 8 chars is sufficient and lexicographically
 * comparable to other YYYYMMDD strings.
 */
function extractRecordBusinessDateYyyymmdd(
  record: Record<string, unknown>,
  miProgram: string | null | undefined
): string | null {
  const upper = String(miProgram || '').trim().toUpperCase();
  const fields = INFOR_RAW_DATE_FIELDS_BY_PROGRAM[upper];
  if (!fields || fields.length === 0) return null;
  for (const field of fields) {
    const value = record[field];
    const token = typeof value === 'string' ? value.trim() : String(value || '').trim();
    if (!token) continue;
    const compact = token.slice(0, 8);
    if (/^\d{8}$/.test(compact)) return compact;
  }
  return null;
}

/**
 * True iff the record carries a business date AND that date is strictly less
 * than INFOR_RAW_MIN_BUSINESS_DATE_COMPACT. Records without a configured
 * business date (or missing the date in the payload) are NOT filtered — we
 * only drop rows we can prove are pre-cutoff.
 */
function recordIsBeforeMinBusinessDate(
  record: Record<string, unknown>,
  miProgram: string | null | undefined
): boolean {
  const compact = extractRecordBusinessDateYyyymmdd(record, miProgram);
  if (!compact) return false;
  return compact < INFOR_RAW_MIN_BUSINESS_DATE_COMPACT;
}

function resolveRawSourceRecordId(record: Record<string, unknown>): string | null {
  // CSI emits a globally-stable identifier on every payload via `_ItemId`,
  // shaped like `PBT=[artran] art.DT=[2024-01-02 07:38:15.067] art.ID=[<uuid>]`.
  // We must prefer it so re-syncs of the same source row dedupe via the
  // partial unique index `(companyId, platform, miProgram, sourceRecordId)`.
  // Without `_ItemId` first, programs like SLArtrans / SLVchHdrs fell back to
  // InvNum / Voucher — which is shared across the row's lifetime updates and
  // produced 19x-207x duplication in InforRawRecord.
  const candidates = [
    '_ItemId',
    'RowPointer',
    'rowPointer',
    'ID',
    'id',
    'TransNum',
    'transNum',
    'InvNum',
    'invNum',
    'CoNum',
    'coNum',
    'Voucher',
    'voucher',
  ];
  for (const key of candidates) {
    const value = record[key];
    const token = String(value || '').trim();
    if (token) return token.slice(0, 255);
  }
  return null;
}

function shouldPersistGlobalRawSourceRecordId(miProgram: string | null | undefined): boolean {
  const programId = String(miProgram || '').trim().toUpperCase();
  if (!programId) return true;
  // Current-state/reference IDOs reuse the same source row identity across
  // sync runs and business dates. The production DB has a global partial
  // unique index on sourceRecordId, so persisting _ItemId for these programs
  // makes later business-day slices silently skip raw rows. Let the
  // per-run/date/sourceRecordHash unique key handle idempotency instead.
  return ![
    'SLBANKHDRS',
    'SLITEMS',
    'SLITEMLOCS',
    'SLCUSTOMERS',
    'SLVENDORS',
    'SLCHARTACCTS',
    'SLCHARTS',
    // Journal IDOs reuse the same _ItemId across re-syncs of the same period.
    // Persisting it hits the production partial unique index
    // (companyId, platform, miProgram, sourceRecordId) and createMany
    // skipDuplicates then stores 0 children. Transform is scoped to the
    // current syncRunId, so GL never updates (Atlantic April 2026 Cost of
    // Sales stayed at the old SLLedgers total after a "successful" pull).
    'SLLEDGERS',
    'SLGLTRANS',
    'SLCOITEMS',
    'SLCOS',
    // AP transaction/payment IDOs behave the same way: a payment application
    // keeps its _ItemId across re-syncs, so the partial unique index skips it
    // and the run stores 0 children. Atlantic's payment feed reported healthy
    // pulls (28,914 rows fetched) while persisting nothing, leaving vouchers
    // permanently unpaid and the aging-rule reconstruction at ~2x books.
    'SLAPTRX',
    'SLAPTRXP',
    'SLAPTRXPS',
    'SLAPTRXS',
    'SLAPPMTS',
    // Voucher headers are also re-read during targeted AP recoveries. Their
    // stable CSI _ItemId must not trip the global raw-record unique index,
    // because the AP transform reads records scoped to the current recovery run.
    'SLVCHHDRS',
  ].includes(programId);
}

function buildCsiEndpointPath(row: InforProgramRow): string | null {
  if (row.endpointPath && row.endpointPath.length > 0) {
    const explicitProgramId = String(row.miProgram || inferProgramIdFromEndpointPath(row.endpointPath)).trim().toUpperCase();
    const raw = applyProgramEndpointPropertyPolicy(row.endpointPath, explicitProgramId);
    if (/\/IDORequestService\/ido\/load\//i.test(raw)) {
      // Force explicit FIRST mode for initial calls and strip stale bookmarks.
      return normalizeCsiLoadPaging(raw, 'FIRST');
    }
    return raw;
  }
  if (!row.miProgram) return null;
  const params = new URLSearchParams();
  if (row.properties && row.properties.length > 0) {
    params.set('properties', row.properties.join(','));
  }
  const cap = row.recordCap && row.recordCap > 0 ? row.recordCap : 1000;
  params.set('recordCap', String(cap));
  return applyProgramEndpointPropertyPolicy(normalizeCsiLoadPaging(
    `/APR_PRD/CSI/IDORequestService/ido/load/${row.miProgram}?${params.toString()}`,
    'FIRST'
  ));
}

function asString(value: unknown): string | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const wrapped = value as Record<string, unknown>;
    if ('value' in wrapped) return asString(wrapped.value);
    if ('Value' in wrapped) return asString(wrapped.Value);
  }
  if (typeof value === 'string') {
    const v = value.trim();
    return v.length > 0 ? v : null;
  }
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  return null;
}

function toNumber(value: unknown): number {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const wrapped = value as Record<string, unknown>;
    if ('value' in wrapped) return toNumber(wrapped.value);
    if ('Value' in wrapped) return toNumber(wrapped.Value);
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const cleaned = value.replace(/,/g, '').trim();
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function lookupRecordValue(record: Record<string, unknown>, key: string): unknown {
  if (key in record) return record[key];
  const target = key.toLowerCase();
  const directKey = Object.keys(record).find((entry) => entry.toLowerCase() === target);
  if (directKey) return record[directKey];
  // Some IDO payloads can return name/value property arrays.
  const propsCandidate =
    (record as any).Properties ||
    (record as any).properties ||
    (record as any).PropertyValues ||
    (record as any).propertyValues;
  if (Array.isArray(propsCandidate)) {
    for (const prop of propsCandidate) {
      if (!prop || typeof prop !== 'object') continue;
      const property = prop as Record<string, unknown>;
      const name = asString(property.Name) || asString(property.name) || asString(property.Property) || asString(property.property);
      if (!name || name.toLowerCase() !== target) continue;
      if ('Value' in property) return property.Value;
      if ('value' in property) return property.value;
      return null;
    }
  }
  return undefined;
}

function pickNumber(record: Record<string, unknown>, keys: string[]): number {
  for (const key of keys) {
    const raw = lookupRecordValue(record, key);
    if (raw !== undefined && raw !== null && raw !== '') {
      return toNumber(raw);
    }
  }
  return 0;
}

/** When absent, returns `undefined` so callers can distinguish "missing" from explicit zero. */
function pickNumberIfPresent(record: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const raw = lookupRecordValue(record, key);
    if (raw !== undefined && raw !== null && raw !== '') {
      return toNumber(raw);
    }
  }
  return undefined;
}

/** CSI fields that mean "amount still owed" — never InvAmt / invoice total. */
const AP_TRUE_OPEN_BALANCE_KEYS = [
  'amountDueHome',
  'amountDue',
  'openAmount',
  'openBalance',
  'DerAmtBal',
  'UbOpening',
  'BalDue',
  'DomAmtDue',
];

/**
 * Remaining AP owed from explicit open-balance fields only.
 * Returns null when CSI did not send a remaining-balance field so callers
 * must not invent open AP from InvAmt (activity feeds often have AmtPaid=0
 * on Type=V creates, which previously stamped every voucher as fully open).
 */
function deriveApTrueOpenBalance(record: Record<string, unknown>): number | null {
  const present = pickNumberIfPresent(record, AP_TRUE_OPEN_BALANCE_KEYS);
  if (present === undefined || !Number.isFinite(present)) return null;
  return Math.max(0, Number(present));
}

function pickString(record: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const raw = lookupRecordValue(record, key);
    if (raw !== undefined) {
      const value = asString(raw);
      if (value) return value;
    }
  }
  return null;
}

const CUSTOMER_NAME_KEYS = ['customerName', 'name', 'Name', 'CUNM', 'customer'];
const CUSTOMER_ID_KEYS = ['customerId', 'CustNum', 'CUNO', 'customerNumber', 'customerNo'];
const VENDOR_NAME_KEYS = [
  'vendorName',
  'name',
  'Name',
  'VendName',
  'VendaddrName',
  'UbVendName',
  'VadName',
  'SUNM',
  'vendor',
  'supplier',
];
const VENDOR_ID_KEYS = ['vendorId', 'VendNum', 'supplierId', 'SUNO', 'vendorNo'];
const AR_INVOICE_NO_KEYS = ['invoiceNo', 'invoiceNumber', 'InvNum', 'IVNO', 'voucher', 'ApplyToInvNum', 'DerApplyToInvNum'];
const AR_AMOUNT_DUE_KEYS = [
  'amountDueHome',
  'amountDue',
  'openAmount',
  'balance',
  'Balance',
  'Amount',
  'DerPaymentCheckAmount',
  'DerOrderBalance',
  'CUAM',
  'ACAM',
  'BalDue',
];
const AR_AMOUNT_HOME_KEYS = ['amountHome', 'homeAmount', 'Amount', 'ACAM', 'CUAM', 'DomAmt'];
const AR_AMOUNT_CURRENCY_KEYS = ['amountCurrency', 'invoiceAmount', 'Amount', 'CUAM'];
const AR_APPLY_TO_INVOICE_KEYS = ['DerApplyToInvNum', 'ApplyToInvNum', 'ApplyToInv', 'applyToInvoiceNo'];
const AR_CHARGE_AMOUNT_HOME_KEYS = [
  'amountDueHome',
  'amountDue',
  'openAmount',
  'balance',
  'Balance',
  'ACAM',
  'CUAM',
  'BalDue',
  'DomAmt',
  'amountHome',
  'homeAmount',
  'Amount',
];
const AR_REDUCTION_AMOUNT_HOME_KEYS = [
  'DerPaymentCheckAmount',
  'paidAmountHome',
  'paidAmount',
  'PYAM',
  'ACAM',
  'CUAM',
  'Amount',
  'DomAmt',
  'amountHome',
  'homeAmount',
];
const AR_CHARGE_AMOUNT_CURRENCY_KEYS = ['amountCurrency', 'invoiceAmount', 'CUAM', 'Amount'];
const AR_REDUCTION_AMOUNT_CURRENCY_KEYS = ['DerPaymentCheckAmount', 'paidAmount', 'amountCurrency', 'PYAM', 'CUAM', 'Amount'];
const GL_ACCOUNT_MASTER_PROGRAM_IDS = new Set(['SLCHARTACCTS', 'SLCHARTOFACCOUNTS', 'SLGLACCOUNTS', 'SLACCT']);
type GlAccountMasterEntry = {
  accountId: string;
  accountName: string | null;
  accountType: string | null;
  accountCategory: string | null;
};
const normalizeGlAccountKey = (value: unknown): string =>
  String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[\s\-_.]+/g, '');
const isGenericAccountLabel = (label: string | null, accountId: string | null): boolean => {
  const normalized = String(label || '').trim().toLowerCase();
  if (!normalized) return false;
  const compact = normalized.replace(/\s+/g, ' ');
  if (/^account\s+[a-z0-9_-]+$/i.test(compact)) return true;
  const accountToken = String(accountId || '').trim().toLowerCase();
  return Boolean(accountToken) && compact === `account ${accountToken}`;
};
const parseGlAccountMasterEntry = (record: Record<string, unknown>): GlAccountMasterEntry | null => {
  const accountId =
    pickString(record, ['Acct', 'AcctNum', 'Account', 'AccountNo', 'GLAccount', 'ACNO', 'ACID']) ||
    pickString(record, ['accountId', 'accountCode', 'accountNumber']);
  if (!accountId) return null;
  const accountName =
    pickString(record, ['Description', 'AcctDesc', 'Name', 'accountName', 'description', 'name', 'ACNM']) || null;
  const accountType =
    pickString(record, ['Type', 'AcctType', 'AccountType', 'classification', 'type', 'NormalBalance']) || null;
  const accountCategory =
    pickString(record, ['Category', 'AcctClass', 'AccountClass', 'Class', 'category', 'class']) || null;
  return {
    accountId,
    accountName,
    accountType,
    accountCategory,
  };
};

async function seedUnmappedAccountsFromGlSources(
  companyId: string,
  glAccountMasterById: Map<string, GlAccountMasterEntry>
): Promise<void> {
  const discovered = Array.from(glAccountMasterById.values())
    .filter((row) => String(row.accountId || '').trim())
    .map((row) => ({
      accountId: row.accountId,
      accountName: row.accountName,
      classification: row.accountType,
    }));
  await ensureUnmappedInforAccountMappings(companyId, discovered);
}

function looksLikeLedgerPayloadInsteadOfProgram(
  record: Record<string, unknown>,
  expectedProgram: 'accountMaster' | 'periodBalance'
): boolean {
  const hasLedgerShape = Boolean(
    pickString(record, ['TransDate', 'transDate', 'Ref', 'ref', 'PBT', 'TransNum', 'transNum']) ||
      pickNumberIfPresent(record, ['DomAmount', 'DerSumDomAmount', 'Amount']) !== undefined
  );
  if (!hasLedgerShape) return false;

  if (expectedProgram === 'accountMaster') {
    return !Boolean(
      pickString(record, ['Type', 'AcctType', 'AccountType', 'Category', 'AcctClass'])
    );
  }

  return !Boolean(
    pickString(record, ['FiscalYear', 'FiscalPeriod', 'PeriodEnd', 'PeriodEndDate']) ||
      pickNumberIfPresent(record, ['BegBalance', 'Debit', 'Credit', 'EndBalance']) !== undefined
  );
}

function warnIfUnexpectedLedgerPayload(
  companyId: string,
  programId: string,
  records: Record<string, unknown>[],
  expectedProgram: 'accountMaster' | 'periodBalance'
): void {
  if (records.length === 0) return;
  const ledgerShapedCount = records.reduce(
    (count, record) => count + (looksLikeLedgerPayloadInsteadOfProgram(record, expectedProgram) ? 1 : 0),
    0
  );
  if (ledgerShapedCount === 0) return;

  console.warn('[infor-csi] GL IDO returned ledger-shaped rows for non-ledger program', {
    companyId,
    programId,
    expectedProgram,
    rowsChecked: records.length,
    ledgerShapedCount,
    action:
      'Leaving rows as raw diagnostics only; balance sheet anchors must come from a trusted account-balance source.',
  });
}

type PeriodBalanceAnchorRow = {
  anchorDate: Date;
  accountId: string;
  accountName: string | null;
  accountCode: string | null;
  openingBalance: number;
};

function periodEndDateFromBalanceRecord(record: Record<string, unknown>): Date | null {
  const explicitDate = parseMaybeDate(
    pickString(record, ['PeriodEndDate', 'periodEndDate', 'PeriodEnd', 'periodEnd', 'EndDate', 'endDate'])
  );
  if (explicitDate) return startOfUtcDay(explicitDate);

  const year = pickNumberIfPresent(record, ['FiscalYear', 'fiscalYear', 'ControlYear', 'controlYear']);
  const period = pickNumberIfPresent(record, ['FiscalPeriod', 'fiscalPeriod', 'ControlPeriod', 'controlPeriod']);
  if (
    year === undefined ||
    period === undefined ||
    !Number.isFinite(year) ||
    !Number.isFinite(period) ||
    year < 1900 ||
    period < 1 ||
    period > 12
  ) {
    return null;
  }

  return new Date(Date.UTC(Math.trunc(year), Math.trunc(period), 0));
}

function signedEndingBalanceFromPeriodRecord(record: Record<string, unknown>): number | null {
  const explicitEnding = pickNumberIfPresent(record, [
    'EndBalance',
    'endBalance',
    'EndingBalance',
    'endingBalance',
    'PeriodEndBalance',
    'periodEndBalance',
    'YtdBalance',
    'ytdBalance',
  ]);
  if (explicitEnding !== undefined && Number.isFinite(explicitEnding)) return explicitEnding;

  const beginning = pickNumberIfPresent(record, ['BegBalance', 'begBalance', 'BeginningBalance', 'beginningBalance']);
  const debit = pickNumberIfPresent(record, ['Debit', 'debit', 'DebitAmount', 'debitAmount']);
  const credit = pickNumberIfPresent(record, ['Credit', 'credit', 'CreditAmount', 'creditAmount']);
  if (beginning === undefined && debit === undefined && credit === undefined) return null;

  return Number(beginning || 0) + Number(debit || 0) - Number(credit || 0);
}

function parsePeriodBalanceAnchorRows(
  records: Record<string, unknown>[],
  glAccountMasterById?: Map<string, GlAccountMasterEntry>
): PeriodBalanceAnchorRow[] {
  const rowsByKey = new Map<string, PeriodBalanceAnchorRow>();

  for (const record of records) {
    const anchorDate = periodEndDateFromBalanceRecord(record);
    if (!anchorDate) continue;

    const accountId =
      pickString(record, ['Acct', 'AcctNum', 'Account', 'AccountNo', 'GLAccount', 'ACNO', 'ACID']) ||
      pickString(record, ['accountId', 'accountCode', 'accountNumber']);
    if (!accountId) continue;

    const openingBalance = signedEndingBalanceFromPeriodRecord(record);
    if (openingBalance === null || !Number.isFinite(openingBalance)) continue;

    const accountMaster = glAccountMasterById?.get(normalizeGlAccountKey(accountId)) || null;
    const accountName =
      pickString(record, ['Description', 'AcctDesc', 'Name', 'accountName', 'description', 'name', 'ACNM']) ||
      accountMaster?.accountName ||
      null;
    const key = `${anchorDate.toISOString().slice(0, 10)}|${accountId}`;
    const existing = rowsByKey.get(key);
    if (existing) {
      existing.openingBalance += openingBalance;
      existing.accountName = existing.accountName || accountName;
      existing.accountCode = existing.accountCode || accountId;
      continue;
    }

    rowsByKey.set(key, {
      anchorDate,
      accountId,
      accountName,
      accountCode: accountId,
      openingBalance,
    });
  }

  return Array.from(rowsByKey.values());
}

async function saveBalanceSheetAccountAnchorsFromPeriodBalances(
  companyId: string,
  records: Record<string, unknown>[],
  context: { miProgram: string; transaction: string },
  glAccountMasterById?: Map<string, GlAccountMasterEntry>
): Promise<number> {
  const rows = parsePeriodBalanceAnchorRows(records, glAccountMasterById);
  if (rows.length === 0) return 0;

  const source = `INFOR_CSI_${String(context.miProgram || 'GLAcctPeriodBalances').toUpperCase()}_PERIOD_BALANCE`;
  const notes = `Imported from ${context.miProgram || 'GLAcctPeriodBalances'} ${context.transaction || 'CSI_LOAD'} on ${new Date().toISOString()}`;
  const batchSize = 200;
  let written = 0;

  for (let index = 0; index < rows.length; index += batchSize) {
    const batch = rows.slice(index, index + batchSize);
    await prisma.$transaction(
      batch.map((row) =>
        prisma.balanceSheetAccountAnchor.upsert({
          where: {
            companyId_anchorDate_accountId: {
              companyId,
              anchorDate: row.anchorDate,
              accountId: row.accountId,
            },
          },
          update: {
            accountName: row.accountName,
            accountCode: row.accountCode,
            openingBalance: row.openingBalance,
            source,
            notes,
          },
          create: {
            companyId,
            anchorDate: row.anchorDate,
            accountId: row.accountId,
            accountName: row.accountName,
            accountCode: row.accountCode,
            openingBalance: row.openingBalance,
            source,
            notes,
          },
        })
      )
    );
    written += batch.length;
  }

  if (written > 0) {
    await prisma.$executeRawUnsafe(
      `DELETE FROM "LoanActivityCache" WHERE "companyId" = $1`,
      companyId
    ).catch(() => undefined);
  }

  return written;
}

const extractSignedGlAmount = (
  record: Record<string, unknown>
): { signedAmount: number; debitAmount: number; creditAmount: number; drCrToken: string } => {
  const drCrToken =
    normalizeToken(record['DrCr']) ||
    normalizeToken(record['drCr']) ||
    normalizeToken(record['drcr']) ||
    '';
  const debitAmountRaw = pickNumber(record, ['DerDomAmountDebit', 'DomAmountDebit', 'Debit', 'debit']);
  const creditAmountRaw = pickNumber(record, ['DerDomAmountCredit', 'DomAmountCredit', 'Credit', 'credit']);
  const explicitSigned = pickNumber(record, ['DomAmount', 'DerSumDomAmount', 'domAmount']);
  const unsignedAmount = pickNumber(record, ['Amount', 'amount', 'ForAmount', 'forAmount']);
  const signedAmount = (() => {
    if (Number.isFinite(explicitSigned) && explicitSigned !== 0) return explicitSigned;
    if (
      (Number.isFinite(debitAmountRaw) && debitAmountRaw !== 0) ||
      (Number.isFinite(creditAmountRaw) && creditAmountRaw !== 0)
    ) {
      return debitAmountRaw - creditAmountRaw;
    }
    if (!Number.isFinite(unsignedAmount) || unsignedAmount === 0) return 0;
    if (drCrToken.startsWith('c')) return -Math.abs(unsignedAmount);
    if (drCrToken.startsWith('d')) return Math.abs(unsignedAmount);
    return unsignedAmount;
  })();
  // Some CSI IDOs (notably SLGLTRANS in certain configs) provide only a signed
  // amount and omit explicit debit/credit columns. Downstream cash/BS rebuilds
  // frequently sum debit-credit, so ensure those are available when possible.
  const derivedDebitAmount =
    Number.isFinite(debitAmountRaw) && debitAmountRaw !== 0
      ? debitAmountRaw
      : Number.isFinite(signedAmount) && signedAmount > 0
        ? signedAmount
        : 0;
  const derivedCreditAmount =
    Number.isFinite(creditAmountRaw) && creditAmountRaw !== 0
      ? creditAmountRaw
      : Number.isFinite(signedAmount) && signedAmount < 0
        ? Math.abs(signedAmount)
        : 0;
  return {
    signedAmount,
    debitAmount: derivedDebitAmount,
    creditAmount: derivedCreditAmount,
    drCrToken,
  };
};

function parseBooleanToken(value: unknown): boolean | null {
  const token = normalizeToken(value);
  if (!token) return null;
  if (['1', 'true', 't', 'yes', 'y', 'posted', 'post', 'closed', 'final'].includes(token)) return true;
  if (['0', 'false', 'f', 'no', 'n', 'unposted', 'open', 'draft'].includes(token)) return false;
  return null;
}

function shouldIncludePostedGlRecord(record: Record<string, unknown>): boolean {
  const posted = parseBooleanToken(
    pickString(record, ['Posted', 'posted', 'IsPosted', 'isPosted', 'PostFlag', 'postFlag'])
  );
  if (posted === false) return false;
  const inWorkflow = parseBooleanToken(
    pickString(record, ['InWorkflow', 'inWorkflow', 'Workflow', 'workflow'])
  );
  if (inWorkflow === true) return false;
  return true;
}

const SALES_QTY_KEYS = [
  'quantity',
  'qty',
  'QTY',
  'quantitySold',
  'QtyPackages',
  'QtyOrdered',
  'qtyOrdered',
  'QtyShipped',
  'qtyShipped',
  'QtyInvoiced',
  'qtyInvoiced',
  'InvSeq',
];
// NOTE: Price is a unit price in CSI order-line feeds; do not treat it as extended revenue.
const SALES_REVENUE_KEYS = [
  'revenue',
  'amount',
  'salesAmount',
  'NETA',
  'Amount',
  'ExtPrice',
  'ExtAmt',
  'LineAmount',
  'invoicedAmount',
  'InvoicedAmount',
  'InvoiceAmount',
];
const SALES_UNIT_PRICE_KEYS = ['unitPrice', 'price', 'Price', 'salesPrice', 'Upri'];
const SALES_EXT_COST_KEYS = ['ExtCost', 'extendedCost', 'costAmount', 'LineCost', 'CostAmount', 'ExtMatlCost'];
const SALES_UNIT_COST_KEYS = ['UnitCost', 'unitCost', 'MatlCost', 'Cost'];

function deriveSalesMetrics(record: Record<string, unknown>): { quantity: number; revenue: number; cogs: number } {
  const quantity = pickNumber(record, SALES_QTY_KEYS);
  const explicitRevenue = pickNumber(record, SALES_REVENUE_KEYS);
  const unitPrice = pickNumber(record, SALES_UNIT_PRICE_KEYS);
  const revenue = explicitRevenue !== 0 ? explicitRevenue : quantity * unitPrice;

  const extCost = pickNumber(record, SALES_EXT_COST_KEYS);
  const rawUnitCost = pickNumber(record, SALES_UNIT_COST_KEYS);
  let cogs = 0;
  if (extCost !== 0) {
    cogs = extCost;
  } else if (rawUnitCost !== 0) {
    cogs = quantity > 0 ? rawUnitCost * quantity : rawUnitCost;
  }

  return { quantity, revenue, cogs };
}

function parseCustomerNameFromComposite(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  const splitToken = ' - ';
  const splitIndex = trimmed.indexOf(splitToken);
  if (splitIndex === -1) return null;
  const namePortion = trimmed.slice(splitIndex + splitToken.length).trim();
  return namePortion || null;
}

function parseCustomerIdFromComposite(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  const splitToken = ' - ';
  const splitIndex = trimmed.indexOf(splitToken);
  if (splitIndex === -1) return null;
  const idPortion = trimmed.slice(0, splitIndex).trim();
  return idPortion || null;
}

function normalizeOrderJoinKey(value: string | null | undefined): string {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const noPadding = raw.replace(/^0+/, '');
  return noPadding || '0';
}

function pickCustomerDisplayName(record: Record<string, unknown>): string | null {
  return (
    parseCustomerNameFromComposite(pickString(record, ['DerCustNoName'])) ||
    pickString(record, ['CadName', 'DerCustName', 'UbCustName']) ||
    pickString(record, CUSTOMER_NAME_KEYS)
  );
}

function parseMaybeDate(value: string | null): Date | null {
  if (!value) return null;
  const raw = value.trim();
  if (!raw) return null;
  if (/^\d{8}$/.test(raw)) {
    const year = Number(raw.slice(0, 4));
    const month = Number(raw.slice(4, 6));
    const day = Number(raw.slice(6, 8));
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  // CSI often returns compact timestamp strings like:
  // "20170404 00:00:00.000" or "20170404 00:00:00"
  const compactWithTime = raw.match(
    /^(\d{4})(\d{2})(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/
  );
  if (compactWithTime) {
    const year = Number(compactWithTime[1]);
    const month = Number(compactWithTime[2]);
    const day = Number(compactWithTime[3]);
    const hour = Number(compactWithTime[4]);
    const minute = Number(compactWithTime[5]);
    const second = Number(compactWithTime[6]);
    const millisecond = Number((compactWithTime[7] || '0').padEnd(3, '0'));
    const parsed = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millisecond));
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function isPostgresDeadlockError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error || '');
  return message.includes('40P01') || message.toLowerCase().includes('deadlock detected');
}

function isTransientPostgresWriteError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error || '');
  const lower = message.toLowerCase();
  return (
    isPostgresDeadlockError(error) ||
    lower.includes('server has closed the connection') ||
    lower.includes('connection terminated') ||
    lower.includes('terminating connection') ||
    lower.includes('connection reset') ||
    lower.includes('socket hang up') ||
    lower.includes('timeout')
  );
}

async function retryOnDeadlock<T>(operationName: string, fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!isPostgresDeadlockError(error) || attempt >= maxAttempts) {
        throw error;
      }
      const backoffMs = 150 * attempt + Math.floor(Math.random() * 75);
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`${operationName} failed`);
}

async function retryOnTransientPostgresWrite<T>(
  operationName: string,
  fn: () => Promise<T>,
  maxAttempts = 4
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!isTransientPostgresWriteError(error) || attempt >= maxAttempts) {
        throw error;
      }
      const backoffMs = 250 * attempt + Math.floor(Math.random() * 150);
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`${operationName} failed`);
}

function isWithinWindow(date: Date, window: SyncWindow): boolean {
  return date.getTime() >= window.startDate.getTime() && date.getTime() <= window.endDate.getTime();
}

function firstRecordDate(record: Record<string, unknown>, keys: string[]): Date | null {
  for (const key of keys) {
    const parsed = parseMaybeDate(pickString(record, [key]));
    if (parsed) return parsed;
  }
  return null;
}

function filterRecordsByDateWindow(
  records: Record<string, unknown>[],
  moduleType: ReturnType<typeof classifyModule>,
  window?: SyncWindow
): Record<string, unknown>[] {
  if (!window || records.length === 0) return records;
  const transactionalModules = new Set<ReturnType<typeof classifyModule>>(['ar', 'ap', 'sales', 'inventory', 'gl']);
  if (!transactionalModules.has(moduleType)) return records;

  const dateKeysByModule: Record<string, string[]> = {
    ar: ['InvDate', 'invoiceDate', 'DueDate', 'dueDate', 'RecordDate', 'date'],
    ap: ['InvDate', 'invoiceDate', 'DistDate', 'DueDate', 'dueDate', 'RecordDate', 'date'],
    sales: ['OrderDate', 'orderDate', 'InvDate', 'InvhdrInvDate', 'invoiceDate', 'DueDate', 'dueDate', 'ShipDate', 'RecordDate', 'date'],
    inventory: ['ItemChangeDate', 'ChangeDate', 'RecordDate', 'SSDATE', 'date'],
    gl: ['PostDate', 'PostingDate', 'TransDate', 'transDate', 'RecordDate', 'date'],
  };
  const keys = dateKeysByModule[moduleType] || [];
  if (keys.length === 0) return records;

  const isPeriodWithinWindow = (record: Record<string, unknown>): boolean | null => {
    if (moduleType !== 'gl') return null;
    const fiscalYear = Number(
      pickString(record, ['FiscalYear', 'fiscalYear', 'ControlYear', 'controlYear']) || NaN
    );
    const fiscalPeriod = Number(
      pickString(record, ['FiscalPeriod', 'fiscalPeriod', 'ControlPeriod', 'controlPeriod']) || NaN
    );
    if (!Number.isFinite(fiscalYear) || !Number.isFinite(fiscalPeriod)) return null;
    if (fiscalPeriod < 1 || fiscalPeriod > 12) return null;
    const rowMonth = Date.UTC(Math.floor(fiscalYear), Math.floor(fiscalPeriod) - 1, 1);
    const startMonth = Date.UTC(window.startDate.getUTCFullYear(), window.startDate.getUTCMonth(), 1);
    const endMonth = Date.UTC(window.endDate.getUTCFullYear(), window.endDate.getUTCMonth(), 1);
    return rowMonth >= startMonth && rowMonth <= endMonth;
  };

  const hasUndatedSalesSignal = (record: Record<string, unknown>): boolean => {
    const orderId = pickString(record, ['CoNum', 'CONUM', 'coNum', 'orderNo', 'orderNumber', 'OrderNum']);
    const invoiceNo = pickString(record, ['InvNum', 'invoiceNo', 'invoiceNumber', 'DerInvNum', 'IVNO']);
    const customerHint = pickString(record, ['CustNum', 'DerCustNoName', 'customerComposite', 'CustNumName']);
    const amountHint = pickNumber(record, [
      'Amount',
      'amount',
      'ExtPrice',
      'extPrice',
      'LineAmount',
      'lineAmount',
      'InvoicedAmount',
      'invoicedAmount',
      'AmtInvoiced',
    ]);
    return Boolean(orderId || invoiceNo || customerHint || amountHint !== 0);
  };

  // Keep records lacking any parseable date to avoid dropping valid rows from sparse payloads.
  return records.filter((record) => {
    const date = firstRecordDate(record, keys);
    const periodMatch = isPeriodWithinWindow(record);
    if (!date && periodMatch !== null) return periodMatch;
    // For sales windows (bookings/order slices), missing dates break period attribution.
    // Exclude undated rows so backfill/manual windows cannot replay full snapshot payloads.
    if (!date) {
      if ((moduleType === 'ar' || moduleType === 'ap') && window.mode !== 'daily_overlap') {
        return false;
      }
      if (moduleType === 'sales' && window.mode !== 'daily_overlap') {
        // For explicit/backfill slices, keep undated sales rows when they still carry
        // order/invoice/customer or amount signals. Some CSI tenants omit date fields
        // on SLCOITEMS/SLCOS rows even though they are valid sales inputs.
        return hasUndatedSalesSignal(record);
      }
      return moduleType === 'sales' ? false : true;
    }
    return isWithinWindow(date, window);
  });
}

type AgingTotals = {
  total: number;
  current: number;
  days1to30: number;
  days31to60: number;
  days61to90: number;
  days90plus: number;
};

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function calculateAgingTotalsFromTransactions(
  records: Record<string, unknown>[],
  options: {
    dueDateKeys: string[];
    balanceKeys: string[];
    amountKeys: string[];
    openFlagKeys: string[];
    statusKeys: string[];
    asOfDate?: Date;
  }
): AgingTotals {
  const asOf = startOfUtcDay(options.asOfDate || new Date()).getTime();
  const totals: AgingTotals = {
    total: 0,
    current: 0,
    days1to30: 0,
    days31to60: 0,
    days61to90: 0,
    days90plus: 0,
  };

  for (const record of records) {
    if (!isOpenAgingRecord(record, { openFlagKeys: options.openFlagKeys, statusKeys: options.statusKeys })) {
      continue;
    }
    const dueDate = parseMaybeDate(pickString(record, options.dueDateKeys));
    if (!dueDate) continue;

    const rawBalance = pickNumber(record, options.balanceKeys);
    const fallbackAmount = pickNumber(record, options.amountKeys);
    const outstanding = Math.abs(rawBalance !== 0 ? rawBalance : fallbackAmount);
    if (!Number.isFinite(outstanding) || outstanding === 0) continue;

    const due = startOfUtcDay(dueDate).getTime();
    const daysOutstanding = Math.floor((asOf - due) / (1000 * 60 * 60 * 24));

    totals.total += outstanding;
    // Standard 5-bucket scheme: <0 = Current (not yet due); 0-30 = 1-30; etc.
    if (daysOutstanding < 0) {
      totals.current += outstanding;
    } else if (daysOutstanding <= 30) {
      totals.days1to30 += outstanding;
    } else if (daysOutstanding <= 60) {
      totals.days31to60 += outstanding;
    } else if (daysOutstanding <= 90) {
      totals.days61to90 += outstanding;
    } else {
      totals.days90plus += outstanding;
    }
  }

  return totals;
}

function normalizeToken(value: unknown): string | null {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized || null;
  }
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
    return String(value).trim().toLowerCase();
  }
  return null;
}

function readOpenFlag(record: Record<string, unknown>, keys: string[]): boolean | null {
  for (const key of keys) {
    if (!(key in record)) continue;
    const token = normalizeToken(record[key]);
    if (!token) continue;
    if (['1', 'true', 't', 'yes', 'y', 'open', 'o'].includes(token)) return true;
    if (['0', 'false', 'f', 'no', 'n', 'closed', 'c'].includes(token)) return false;
  }
  return null;
}

function readStatusToken(record: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    if (!(key in record)) continue;
    const token = normalizeToken(record[key]);
    if (token) return token;
  }
  return null;
}

function isOpenAgingRecord(
  record: Record<string, unknown>,
  options: { openFlagKeys: string[]; statusKeys: string[] }
): boolean {
  const explicitOpen = readOpenFlag(record, options.openFlagKeys);
  if (explicitOpen === false) return false;
  if (explicitOpen === true) return true;

  const status = readStatusToken(record, options.statusKeys);
  if (!status) return true;
  if (
    status.includes('closed') ||
    status.includes('paid') ||
    status.includes('void') ||
    status.includes('cancel') ||
    status.includes('settled') ||
    status.includes('history')
  ) {
    return false;
  }
  return true;
}

export async function pruneCompanyOperationalData(companyId: string): Promise<void> {
  const cutoff = new Date();
  cutoff.setFullYear(cutoff.getFullYear() - 3);
  const glFactDelegate = (prisma as any).gLTransactionFact;

  await Promise.all([
    prisma.cashSnapshot.deleteMany({ where: { companyId, snapshotDate: { lt: cutoff } } }),
    prisma.aRAgingSnapshot.deleteMany({ where: { companyId, snapshotDate: { lt: cutoff } } }),
    prisma.aPAgingSnapshot.deleteMany({ where: { companyId, snapshotDate: { lt: cutoff } } }),
    (prisma as any).vendorSnapshot?.deleteMany ? (prisma as any).vendorSnapshot.deleteMany({ where: { companyId, snapshotDate: { lt: cutoff } } }) : Promise.resolve(),
    prisma.customerSalesSnapshot.deleteMany({ where: { companyId, snapshotDate: { lt: cutoff } } }),
    prisma.productSalesSnapshot.deleteMany({ where: { companyId, snapshotDate: { lt: cutoff } } }),
    prisma.inventorySnapshot.deleteMany({ where: { companyId, snapshotDate: { lt: cutoff } } }),
    prisma.aROpenInvoiceSnapshot.deleteMany({ where: { companyId, snapshotDate: { lt: cutoff } } }),
    prisma.aRPaymentFact.deleteMany({ where: { companyId, paymentDate: { lt: cutoff } } }),
    (prisma as any).aPOpenBillSnapshot.deleteMany({ where: { companyId, snapshotDate: { lt: cutoff } } }),
    (prisma as any).aPPaymentFact.deleteMany({ where: { companyId, paymentDate: { lt: cutoff } } }),
    glFactDelegate?.deleteMany ? glFactDelegate.deleteMany({ where: { companyId, transDate: { lt: cutoff } } }) : Promise.resolve(),
  ]);
}

/**
 * Compute the running balance per account at a given as-of date, summed over
 * GLTransactionFact (debit - credit). Returns a map keyed by accountId; missing
 * accountIds are populated with 0.
 *
 * Used by the GL-derived CashSnapshot pipeline. We treat GL as the system of
 * record because Infor's bank header IDOs (SLBankHdrs) return a snapshot of
 * the *current* bank balance only — they cannot answer "what was the balance
 * on a historical date" and, in practice, can drift from GL when bank-level
 * adjustments aren't posted back to the bank record.
 */
async function computeCashBalancesFromGL(
  companyId: string,
  accountIds: string[],
  asOfDate: Date
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (accountIds.length === 0) return out;
  for (const id of accountIds) out.set(id, 0);

  const rows = await prisma.$queryRaw<{ accountId: string; balance: number | null }[]>`
    SELECT
      "accountId",
      SUM(COALESCE("debitAmount", 0) - COALESCE("creditAmount", 0))::float AS balance
    FROM "GLTransactionFact"
    WHERE "companyId" = ${companyId}
      AND "accountId" = ANY(${accountIds}::text[])
      AND "transDate" <= ${asOfDate}
    GROUP BY "accountId"
  `;
  for (const row of rows) {
    out.set(row.accountId, Number(row.balance) || 0);
  }
  return out;
}

/**
 * Resolve display metadata (name, latest seen number) for a set of cash
 * accountIds from GLTransactionFact. Falls back to the AccountMapping's
 * accountName label if no GL row exists for that account yet.
 */
async function resolveCashAccountDisplay(
  companyId: string,
  accountIds: string[],
  mappingNames: Map<string, string>
): Promise<Map<string, { accountName: string; accountNumber: string | null }>> {
  const out = new Map<string, { accountName: string; accountNumber: string | null }>();
  if (accountIds.length === 0) return out;

  const rows = await prisma.$queryRaw<
    { accountId: string; accountName: string | null }[]
  >`
    SELECT DISTINCT ON ("accountId") "accountId", "accountName"
    FROM "GLTransactionFact"
    WHERE "companyId" = ${companyId}
      AND "accountId" = ANY(${accountIds}::text[])
    ORDER BY "accountId", "transDate" DESC
  `;
  const glNameByAccount = new Map<string, string | null>();
  for (const row of rows) glNameByAccount.set(row.accountId, row.accountName || null);

  for (const accountId of accountIds) {
    const glName = glNameByAccount.get(accountId) || null;
    const mappingName = mappingNames.get(accountId) || null;
    const accountName =
      (mappingName && mappingName.trim()) ||
      (glName && glName.trim()) ||
      accountId;
    out.set(accountId, { accountName, accountNumber: accountId });
  }
  return out;
}

/**
 * Persist the cash snapshot for a single (companyId, snapshotDate, frequency)
 * by deriving each cash-mapped account's balance from GLTransactionFact.
 *
 * The `records` argument (cash IDO payload, typically SLBankHdrs) is now
 * intentionally ignored for balance values — see computeCashBalancesFromGL
 * for the rationale. The argument is retained for call-site compatibility.
 */
async function saveCash(
  companyId: string,
  snapshotDate: Date,
  frequency: 'daily' | 'weekly' | 'monthly',
  records: Record<string, unknown>[]
): Promise<number> {
  void records;
  const cashMappings = await prisma.accountMapping.findMany({
    where: {
      companyId,
      targetField: { in: ['cash', 'otherCA'] },
    },
    select: {
      accountName: true,
      accountId: true,
      accountCode: true,
    },
  });

  // Build a stable set of accountId candidates from the mapping. We probe
  // multiple mapping fields (accountId, accountCode, accountName) because
  // Infor companies sometimes carry the GL account number in any of those
  // slots depending on how the connection was originally configured.
  const accountIdCandidates = new Set<string>();
  const mappingNames = new Map<string, string>();
  for (const mapping of cashMappings) {
    for (const candidate of [mapping.accountId, mapping.accountCode, mapping.accountName]) {
      const trimmed = String(candidate || '').trim();
      if (trimmed) {
        accountIdCandidates.add(trimmed);
        if (mapping.accountName && !mappingNames.has(trimmed)) {
          mappingNames.set(trimmed, String(mapping.accountName).trim());
        }
      }
    }
  }

  await prisma.cashSnapshot.deleteMany({ where: { companyId, frequency, snapshotDate } });

  if (accountIdCandidates.size === 0) return 0;

  const accountIds = Array.from(accountIdCandidates);
  const [balances, displayMeta] = await Promise.all([
    computeCashBalancesFromGL(companyId, accountIds, snapshotDate),
    resolveCashAccountDisplay(companyId, accountIds, mappingNames),
  ]);

  const rows = accountIds
    .map((accountId) => {
      const balance = balances.get(accountId) ?? 0;
      const display = displayMeta.get(accountId) || {
        accountName: mappingNames.get(accountId) || accountId,
        accountNumber: accountId,
      };
      return {
        companyId,
        snapshotDate,
        frequency,
        accountId,
        accountName: display.accountName,
        accountNumber: display.accountNumber,
        cashBalance: balance,
        changeAmount: null as number | null,
        changePercent: null as number | null,
      };
    })
    .filter((row) => Number.isFinite(row.cashBalance));

  if (rows.length === 0) return 0;
  await prisma.cashSnapshot.createMany({ data: rows });
  return rows.length;
}

/**
 * Recompute CashSnapshot rows from GLTransactionFact for every date in
 * [startDate, endDate] inclusive, at the given frequency. Idempotent:
 * existing snapshots for each (companyId, frequency, snapshotDate) are
 * deleted and rewritten from current GL state.
 *
 * Returns the total number of CashSnapshot rows written across the range.
 */
export async function rebuildAllCashSnapshotsFromGL(
  companyId: string,
  startDate: Date,
  endDate: Date,
  frequency: 'daily' | 'weekly' | 'monthly' = 'daily'
): Promise<{ datesProcessed: number; rowsWritten: number }> {
  if (!(startDate instanceof Date) || Number.isNaN(startDate.getTime())) {
    throw new Error('rebuildAllCashSnapshotsFromGL: invalid startDate');
  }
  if (!(endDate instanceof Date) || Number.isNaN(endDate.getTime())) {
    throw new Error('rebuildAllCashSnapshotsFromGL: invalid endDate');
  }
  if (startDate.getTime() > endDate.getTime()) {
    throw new Error('rebuildAllCashSnapshotsFromGL: startDate must be <= endDate');
  }

  let datesProcessed = 0;
  let rowsWritten = 0;
  const cursor = new Date(
    Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate())
  );
  const stop = new Date(
    Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate())
  );

  while (cursor.getTime() <= stop.getTime()) {
    const written = await saveCash(companyId, new Date(cursor.getTime()), frequency, []);
    rowsWritten += written;
    datesProcessed += 1;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return { datesProcessed, rowsWritten };
}

/** Prefer GL posting date when present; otherwise transaction / record date. */
function pickGlPostingOrTransDate(record: Record<string, unknown>): Date | null {
  const posting = parseMaybeDate(
    pickString(record, ['PostDate', 'PostingDate', 'GLPostDate', 'PostedDate', 'PostDateTime'])
  );
  if (posting) return posting;
  return parseMaybeDate(
    pickString(record, ['TransDate', 'transDate', 'CheckDate', 'FRDerDate', 'RecordDate', 'date'])
  );
}

async function saveGLTransactionFacts(
  companyId: string,
  records: Record<string, unknown>[],
  context: { miProgram: string; transaction: string; cono?: string | null; divi?: string | null },
  glAccountMasterById?: Map<string, GlAccountMasterEntry>
): Promise<number> {
  if (records.length === 0) return 0;
  const rowsRaw = records
    .map((record) => {
      if (!shouldIncludePostedGlRecord(record)) return null;
      // Financial fact date: GL posting date when available (aligns with mapped movement buckets).
      const transDateRaw = pickGlPostingOrTransDate(record);
      // Store at UTC midnight so repeated syncs cannot insert duplicates that differ only by time-of-day.
      const transDate = transDateRaw ? startOfUtcDay(transDateRaw) : null;
      const accountId =
        pickString(record, ['Acct', 'AcctNum', 'Account', 'AccountNo', 'GLAccount', 'ACNO', 'ACID']) ||
        pickString(record, ['accountId', 'accountCode', 'accountNumber']);
      if (!transDate || !accountId) return null;
      const { signedAmount, debitAmount, creditAmount, drCrToken } = extractSignedGlAmount(record);
      if (!Number.isFinite(signedAmount) || signedAmount === 0) return null;
      const accountMaster = glAccountMasterById?.get(normalizeGlAccountKey(accountId));
      const distDateRaw = parseMaybeDate(pickString(record, ['DistDate', 'distDate']));
      const controlPeriodRaw = pickNumber(record, ['ControlPeriod', 'controlPeriod', 'FiscalPeriod', 'fiscalPeriod']);
      const controlYearRaw = pickNumber(record, ['ControlYear', 'controlYear', 'FiscalYear', 'fiscalYear']);
      const sourceProgram = context.miProgram || null;
      const rawTransNum = pickString(record, ['TransNum', 'transNum']) || null;
      const rowIdentity = pickString(record, ['RowPointer', 'rowPointer', '_ItemId']);
      const factIdentity =
        String(sourceProgram || '').trim().toUpperCase() === 'SLLEDGERS' && rowIdentity
          ? [rawTransNum, rowIdentity].filter(Boolean).join(':')
          : rawTransNum;
      return {
        companyId,
        transDate,
        distDate: distDateRaw ? startOfUtcDay(distDateRaw) : null,
        accountId: String(accountId),
        accountName:
          pickString(record, ['ChaDescription', 'ChtDescription', 'Description', 'AcctDesc', 'accountName', 'name']) ||
          accountMaster?.accountName ||
          null,
        accountType: accountMaster?.accountType || null,
        accountCategory: accountMaster?.accountCategory || null,
        signedAmount,
        debitAmount: Number.isFinite(debitAmount) && debitAmount !== 0 ? debitAmount : null,
        creditAmount: Number.isFinite(creditAmount) && creditAmount !== 0 ? creditAmount : null,
        drCr: drCrToken || null,
        transNum: factIdentity || null,
        ref: pickString(record, ['Ref', 'ref', 'reference']) || null,
        description: pickString(record, ['Description', 'description', 'TransDesc']) ?? '',
        site: pickString(record, ['Site', 'site']) || null,
        sourcePlatform: 'INFOR_M3',
        sourceProgram,
        sourceTransaction: context.transaction || null,
        controlPeriod: Number.isFinite(controlPeriodRaw) && controlPeriodRaw > 0 ? controlPeriodRaw : null,
        controlYear: Number.isFinite(controlYearRaw) && controlYearRaw > 0 ? controlYearRaw : null,
        cono: context.cono || null,
        divi: context.divi || null,
      };
    })
    .filter(Boolean) as Array<Record<string, unknown>>;
  if (rowsRaw.length === 0) return 0;
  // In-run de-duplication guardrail.
  const dedupedRows = new Map<string, Record<string, unknown>>();
  for (const row of rowsRaw) {
    const transDate =
      row.transDate instanceof Date
        ? startOfUtcDay(row.transDate).toISOString().slice(0, 10)
        : String(row.transDate || '');
    const key = [
      String(row.companyId || companyId).trim(),
      transDate,
      String(row.accountId || '').trim(),
      String(row.transNum || '').trim(),
      String(row.ref || '').trim(),
      String(row.description || '').trim(),
      String(Number(row.signedAmount || 0)),
      String(Number(row.debitAmount || 0)),
      String(Number(row.creditAmount || 0)),
    ].join('|');
    if (!dedupedRows.has(key)) dedupedRows.set(key, row);
  }
  const rows = Array.from(dedupedRows.values());
  if (rows.length === 0) return 0;
  const rowDates = rows
    .map((row) => (row.transDate instanceof Date ? startOfUtcDay(row.transDate) : parseMaybeDate(String(row.transDate || ''))))
    .filter((date): date is Date => Boolean(date && !Number.isNaN(date.getTime())));
  const cleanupStartDate =
    rowDates.length > 0 ? new Date(Math.min(...rowDates.map((date) => date.getTime()))) : null;
  const cleanupEndDate =
    rowDates.length > 0
      ? new Date(Math.max(...rowDates.map((date) => date.getTime())) + 24 * 60 * 60 * 1000)
      : null;
  // Runtime safety fallback: some Prisma client builds in this environment do not
  // expose the GLTransactionFact delegate. Insert via SQL so SLGLTRANS ingestion
  // still persists raw ledger facts.
  const sqlRows = rows.map((row) => ({
    id: randomUUID(),
    companyId: String(row.companyId || companyId),
    transDate: row.transDate instanceof Date ? row.transDate.toISOString() : String(row.transDate || ''),
    accountId: String(row.accountId || ''),
    accountName: row.accountName == null ? null : String(row.accountName),
    accountType: row.accountType == null ? null : String(row.accountType),
    accountCategory: row.accountCategory == null ? null : String(row.accountCategory),
    signedAmount: Number(row.signedAmount || 0),
    debitAmount: row.debitAmount == null ? null : Number(row.debitAmount),
    creditAmount: row.creditAmount == null ? null : Number(row.creditAmount),
    drCr: row.drCr == null ? null : String(row.drCr),
    transNum: row.transNum == null ? null : String(row.transNum),
    ref: row.ref == null ? null : String(row.ref),
    description: row.description == null || row.description === '' ? '' : String(row.description),
    site: row.site == null ? null : String(row.site),
    sourcePlatform: row.sourcePlatform == null ? null : String(row.sourcePlatform),
    sourceProgram: row.sourceProgram == null ? null : String(row.sourceProgram),
    sourceTransaction: row.sourceTransaction == null ? null : String(row.sourceTransaction),
    controlPeriod: row.controlPeriod == null ? null : Number(row.controlPeriod),
    controlYear: row.controlYear == null ? null : Number(row.controlYear),
    cono: row.cono == null ? null : String(row.cono),
    divi: row.divi == null ? null : String(row.divi),
  }));
  const GL_FACT_INSERT_CHUNK = 400;
  for (let offset = 0; offset < sqlRows.length; offset += GL_FACT_INSERT_CHUNK) {
    const chunk = sqlRows.slice(offset, offset + GL_FACT_INSERT_CHUNK);
    await prisma.$executeRawUnsafe(
    `
      INSERT INTO "GLTransactionFact" (
        "id",
        "companyId",
        "transDate",
        "accountId",
        "accountName",
        "accountType",
        "accountCategory",
        "signedAmount",
        "debitAmount",
        "creditAmount",
        "drCr",
        "transNum",
        "ref",
        "description",
        "site",
        "sourcePlatform",
        "sourceProgram",
        "sourceTransaction",
        "controlPeriod",
        "controlYear",
        "cono",
        "divi"
      )
      SELECT
        x."id",
        x."companyId",
        x."transDate",
        x."accountId",
        x."accountName",
        x."accountType",
        x."accountCategory",
        x."signedAmount",
        x."debitAmount",
        x."creditAmount",
        x."drCr",
        x."transNum",
        x."ref",
        x."description",
        x."site",
        x."sourcePlatform",
        x."sourceProgram",
        x."sourceTransaction",
        x."controlPeriod",
        x."controlYear",
        x."cono",
        x."divi"
      FROM jsonb_to_recordset($1::jsonb) AS x(
        "id" text,
        "companyId" text,
        "transDate" timestamptz,
        "accountId" text,
        "accountName" text,
        "accountType" text,
        "accountCategory" text,
        "signedAmount" double precision,
        "debitAmount" double precision,
        "creditAmount" double precision,
        "drCr" text,
        "transNum" text,
        "ref" text,
        "description" text,
        "site" text,
        "sourcePlatform" text,
        "sourceProgram" text,
        "sourceTransaction" text,
        "controlPeriod" integer,
        "controlYear" integer,
        "cono" text,
        "divi" text
      )
      -- Drop rows without a transNum: they cannot participate in the new
      -- (companyId, transDate, accountId, transNum) unique key. Today this is
      -- a no-op (verified 0/256,041 on prod, 0/12,838 on dev) but it guards
      -- against a future IDO change that omits TransNum.
      WHERE x."transNum" IS NOT NULL AND x."transNum" <> ''
      ON CONFLICT ("companyId", "transDate", "accountId", "transNum") DO UPDATE
        SET
          -- Backfills must be able to repair earlier partial GL rows (for example
          -- SLGLTRANS rows that arrived without debit/credit columns populated).
          -- Only fill when the existing value is missing/zero and the incoming
          -- value is non-zero.
          "signedAmount" = CASE
                            WHEN (COALESCE("GLTransactionFact"."signedAmount", 0) = 0)
                              AND (COALESCE(EXCLUDED."signedAmount", 0) <> 0)
                              THEN EXCLUDED."signedAmount"
                            ELSE "GLTransactionFact"."signedAmount"
                          END,
          "debitAmount" = CASE
                            WHEN (COALESCE("GLTransactionFact"."debitAmount", 0) = 0)
                              AND (COALESCE(EXCLUDED."debitAmount", 0) <> 0)
                              THEN EXCLUDED."debitAmount"
                            ELSE "GLTransactionFact"."debitAmount"
                          END,
          "creditAmount" = CASE
                             WHEN (COALESCE("GLTransactionFact"."creditAmount", 0) = 0)
                               AND (COALESCE(EXCLUDED."creditAmount", 0) <> 0)
                               THEN EXCLUDED."creditAmount"
                             ELSE "GLTransactionFact"."creditAmount"
                           END,
          "drCr" = CASE
                     WHEN COALESCE("GLTransactionFact"."drCr", '') = ''
                       AND COALESCE(EXCLUDED."drCr", '') <> ''
                       THEN EXCLUDED."drCr"
                     ELSE "GLTransactionFact"."drCr"
                   END,
          -- Enrich existing rows with fiscal-period stamps when SLLedgers fills
          -- in fields that an earlier SLGLTRANS row left null. Never overwrite
          -- an already-populated value with NULL.
          "controlPeriod" = COALESCE("GLTransactionFact"."controlPeriod", EXCLUDED."controlPeriod"),
          "controlYear"   = COALESCE("GLTransactionFact"."controlYear",   EXCLUDED."controlYear"),
          "distDate"      = COALESCE("GLTransactionFact"."distDate",      EXCLUDED."distDate"),
          "accountName"   = COALESCE("GLTransactionFact"."accountName",   EXCLUDED."accountName"),
          "accountType"   = COALESCE("GLTransactionFact"."accountType",   EXCLUDED."accountType"),
          "accountCategory" = COALESCE("GLTransactionFact"."accountCategory", EXCLUDED."accountCategory"),
          "description"   = CASE
                              WHEN COALESCE("GLTransactionFact"."description", '') = ''
                                THEN EXCLUDED."description"
                              ELSE "GLTransactionFact"."description"
                            END,
          -- Promote sourceProgram to SLLedgers when it provides the richer payload
          -- so downstream queries can prefer SLLedgers-sourced rows reliably.
          "sourceProgram" = CASE
                              WHEN EXCLUDED."sourceProgram" = 'SLLedgers'
                                THEN 'SLLedgers'
                              ELSE "GLTransactionFact"."sourceProgram"
                            END
    `,
      JSON.stringify(chunk)
    );
  }
  if (cleanupStartDate && cleanupEndDate) {
    await dedupeGLTransactionFactsForDateRange(companyId, cleanupStartDate, cleanupEndDate);
  }
  return rows.length;
}

async function dedupeGLTransactionFactsForDateRange(companyId: string, startDate: Date, endDate: Date): Promise<number> {
  const result = await prisma.$executeRaw`
    WITH ranked AS (
      SELECT
        "id",
        ROW_NUMBER() OVER (
          PARTITION BY
            "companyId",
            DATE_TRUNC('day', "transDate" AT TIME ZONE 'UTC'),
            "accountId",
            COALESCE("transNum", ''),
            COALESCE("ref", ''),
            ROUND("signedAmount"::numeric, 2)
          ORDER BY
            CASE WHEN "sourceProgram" = 'SLLedgers' THEN 0 ELSE 1 END,
            CASE WHEN "sourceTransaction" = 'CSI_LOAD' THEN 0 ELSE 1 END,
            CASE WHEN "controlYear" IS NOT NULL AND "controlPeriod" IS NOT NULL THEN 0 ELSE 1 END,
            CASE WHEN "transDate" = (DATE_TRUNC('day', "transDate" AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') THEN 0 ELSE 1 END,
            "createdAt" ASC,
            "id" ASC
        ) AS rn
      FROM "GLTransactionFact"
      WHERE "companyId" = ${companyId}
        AND "transDate" >= ${startDate}
        AND "transDate" < ${endDate}
    )
    DELETE FROM "GLTransactionFact" gl
    USING ranked
    WHERE gl."id" = ranked."id"
      AND ranked.rn > 1
  `;
  return Number(result || 0);
}

async function saveBalanceMovementsFromGl(
  companyId: string,
  frequency: 'daily' | 'weekly' | 'monthly',
  records: Record<string, unknown>[],
  glAccountMasterById?: Map<
    string,
    {
      accountId: string;
      accountName: string | null;
      accountType: string | null;
      accountCategory: string | null;
    }
  >
): Promise<number> {
  const mappedLineDelegate = (prisma as any).dailyFinancialMappedLine;
  if (!mappedLineDelegate || records.length === 0) return 0;

  let accountMappings: Array<{
    sourceAccountName: string | null;
    sourceAccountId: string | null;
    sourceAccountCode: string | null;
    targetField: string | null;
  }> = [];
  try {
    const rawMappings = await prisma.accountMapping.findMany({
      where: {
        companyId,
        targetField: { notIn: ['', 'unmapped', 'UNMAPPED', 'ignored', 'IGNORED'] },
      },
      select: {
        accountName: true,
        accountId: true,
        accountCode: true,
        targetField: true,
      },
    });
    // NOTE: accountMapping uses historical qb* column names as generic source-account
    // tokens across all platforms (including Infor). Keep these aliases local to avoid
    // leaking QuickBooks terminology into Infor error paths.
    accountMappings = rawMappings.map((row) => ({
      sourceAccountName: row.accountName,
      sourceAccountId: row.accountId,
      sourceAccountCode: row.accountCode,
      targetField: row.targetField,
    }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Do not abort GL sync when accountMapping metadata is missing/mismatched.
    // We can still persist raw GLTransactionFact rows and rely on COA fallback
    // classification where available.
    console.warn(
      `GL mapping lookup failed; continuing with empty account mappings. Original error: ${message}`
    );
    accountMappings = [];
  }

  const tokenToTargetFields = new Map<string, Set<string>>();
  for (const mapping of accountMappings) {
    const targetField = String(mapping.targetField || '').trim();
    if (!targetField) continue;
    const tokens = [mapping.sourceAccountName, mapping.sourceAccountId, mapping.sourceAccountCode]
      .map((value) => String(value || '').trim().toLowerCase())
      .filter(Boolean);
    for (const token of tokens) {
      if (!tokenToTargetFields.has(token)) tokenToTargetFields.set(token, new Set<string>());
      tokenToTargetFields.get(token)!.add(targetField);
    }
  }
  const deriveTargetFieldsFromAccountMaster = (entry: {
    accountType: string | null;
    accountCategory: string | null;
    accountName: string | null;
  }): string[] => {
    const accountTypeText = String(entry.accountType || '').toLowerCase().trim();
    const accountCategoryText = String(entry.accountCategory || '').toLowerCase().trim();
    const accountNameText = String(entry.accountName || '').toLowerCase().trim();
    const text = `${accountTypeText} ${accountCategoryText} ${accountNameText}`
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
    const normalizedWordText = text.replace(/[^a-z0-9]+/g, ' ').trim();
    const targets = new Set<string>();
    const has = (token: string): boolean => text.includes(token);
    const hasWord = (token: string): boolean => {
      const escaped = String(token || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (!escaped) return false;
      return new RegExp(`\\b${escaped}\\b`, 'i').test(normalizedWordText);
    };

    const indicatesAsset =
      accountTypeText.startsWith('a') ||
      has('asset') ||
      has('cash') ||
      has('receivable') ||
      has('inventory') ||
      has('bank');
    const indicatesLiability =
      accountTypeText.startsWith('l') ||
      has('liability') ||
      has('payable') ||
      has('line of credit') ||
      has('long term debt');
    const indicatesEquity =
      accountTypeText.startsWith('e') && !has('expense') ||
      has('equity') ||
      has('capital') ||
      has('retained earnings') ||
      has('common stock') ||
      has('preferred stock');
    const indicatesRevenue =
      accountTypeText.startsWith('r') ||
      has('revenue') ||
      has('sales') ||
      (has('income') && !has('expense'));
    const indicatesExpense =
      accountTypeText.startsWith('x') ||
      has('expense') ||
      has('payroll') ||
      has('rent') ||
      has('insurance') ||
      has('depreciation') ||
      has('interest');

    if (indicatesRevenue) targets.add('revenue');
    if (has('cost of goods') || has('costofgoods') || has(' cogs') || has('cogs ')) targets.add('cogsTotal');
    if (indicatesExpense) targets.add('expense');
    if (indicatesAsset) {
      targets.add('totalAssets');
      if (has('cash') || has('bank')) targets.add('cash');
      if (has('receivable') || has('a/r') || has(' ar')) targets.add('ar');
      if (has('inventory')) targets.add('inventory');
      if (has('fixed')) targets.add('fixedAssets');
      if (has('current asset') || has('other current')) targets.add('otherCA');
      if (has('other asset') || has('intangible') || has('prepaid')) targets.add('otherAssets');
    }
    if (indicatesLiability) {
      targets.add('totalLiab');
      if (has('payable') || has('a/p') || has(' ap')) targets.add('ap');
      // Avoid accidental matches like "allocation" or "local".
      if (has('line of credit') || hasWord('loc')) targets.add('loc');
      if (has('long term') || has('long-term') || has('non current')) targets.add('ltd');
      if (has('current liab') || has('other current')) targets.add('otherCL');
    }
    if (indicatesEquity) {
      targets.add('totalEquity');
      if (has('owner') && has('capital')) targets.add('ownersCapital');
      if (has('owner') && has('draw')) targets.add('ownersDraw');
      if (has('common stock')) targets.add('commonStock');
      if (has('preferred stock')) targets.add('preferredStock');
      if (has('retained earnings')) targets.add('retainedEarnings');
      if (has('treasury')) targets.add('treasuryStock');
    }
    return Array.from(targets);
  };

  const movementByKey = new Map<
    string,
    {
      snapshotDate: Date;
      sourceAccountName: string;
      sourceAccountId: string | null;
      sourceAccountType: string | null;
      amount: number;
      targetField: string;
    }
  >();

  for (const record of records) {
    const accountId =
      pickString(record, ['Acct', 'accountId', 'accountNumber', 'ACID']) ||
      pickString(record, ['ChaAccount', 'GLAccount']) ||
      null;
    const accountMaster =
      glAccountMasterById && accountId
        ? glAccountMasterById.get(normalizeGlAccountKey(accountId)) || null
        : null;
    const rawAccountName =
      pickString(record, ['ChaDescription', 'ChtDescription', 'accountName', 'name', 'Name']) || null;
    const preferredAccountName =
      accountMaster?.accountName && String(accountMaster.accountName).trim()
        ? String(accountMaster.accountName).trim()
        : null;
    const accountName =
      preferredAccountName && (isGenericAccountLabel(rawAccountName, accountId) || !rawAccountName)
        ? preferredAccountName
        : rawAccountName || preferredAccountName || (accountId ? `Account ${accountId}` : null);
    const matchingTokens = [accountId, accountName]
      .map((value) => String(value || '').trim().toLowerCase())
      .filter(Boolean);
    const matchedTargetFields = new Set<string>();
    for (const token of matchingTokens) {
      const fields = tokenToTargetFields.get(token);
      if (!fields) continue;
      fields.forEach((field) => matchedTargetFields.add(field));
    }
    if (matchedTargetFields.size === 0 && accountMaster) {
      for (const field of deriveTargetFieldsFromAccountMaster(accountMaster)) {
          matchedTargetFields.add(field);
      }
    }
    if (matchedTargetFields.size === 0) continue;

    const transDate = pickGlPostingOrTransDate(record);
    if (!transDate) continue;
    const snapshotDate = startOfUtcDay(transDate);
    const { signedAmount } = extractSignedGlAmount(record);
    if (!Number.isFinite(signedAmount) || signedAmount === 0) continue;

    const sourceAccountName = String(accountName || accountId || 'Cash Account');
    const sourceAccountId = accountId ? String(accountId) : null;
    const sourceAccountType = accountMaster?.accountType || null;
    matchedTargetFields.forEach((mappedTargetField) => {
      const targetField = `balance_movement:${mappedTargetField}`;
      const normalizedTarget = String(mappedTargetField || '').trim().toLowerCase();
      const isExpenseLike =
        normalizedTarget === 'cogstotal' ||
        normalizedTarget.startsWith('cogs') ||
        normalizedTarget === 'expense' ||
        normalizedTarget === 'otherexpense' ||
        normalizedTarget.includes('expense');
      const isRevenueLike =
        normalizedTarget === 'revenue' ||
        normalizedTarget.startsWith('rev_') ||
        (normalizedTarget.includes('income') && !isExpenseLike);
      const normalizedAmount = isRevenueLike ? -signedAmount : signedAmount;
      if (!Number.isFinite(normalizedAmount) || normalizedAmount === 0) return;
      const key = `${snapshotDate.toISOString()}|${targetField}|${sourceAccountName}`;
      if (!movementByKey.has(key)) {
        movementByKey.set(key, {
          snapshotDate,
          sourceAccountName,
          sourceAccountId,
          sourceAccountType,
          amount: 0,
          targetField,
        });
      }
      const acc = movementByKey.get(key)!;
      acc.amount += normalizedAmount;
      if (!acc.sourceAccountId && sourceAccountId) acc.sourceAccountId = sourceAccountId;
      if (!acc.sourceAccountType && sourceAccountType) acc.sourceAccountType = sourceAccountType;
    });
  }

  const movementRows = Array.from(movementByKey.values());
  if (movementRows.length === 0) return 0;

  const affectedDateAndTargets = Array.from(
    new Set(movementRows.map((row) => `${row.snapshotDate.toISOString()}|${row.targetField}`))
  );
  await Promise.all(
    affectedDateAndTargets.map((token) => {
      const [dateIso, targetField] = token.split('|');
      return mappedLineDelegate.deleteMany({
        where: {
          companyId,
          frequency,
          targetField,
          snapshotDate: new Date(dateIso),
        },
      });
    })
  );

  await mappedLineDelegate.createMany({
    data: movementRows.map((row) => ({
      companyId,
      snapshotDate: row.snapshotDate,
      frequency,
      sourceAccountName: row.sourceAccountName,
      sourceAccountId: row.sourceAccountId,
      sourceAccountType: row.sourceAccountType || 'gl_balance_account',
      targetField: row.targetField,
      amount: row.amount,
      sourcePlatform: 'INFOR_M3',
    })),
    skipDuplicates: true,
  });

  return movementRows.length;
}

async function saveARAging(
  companyId: string,
  snapshotDate: Date,
  frequency: 'daily' | 'weekly' | 'monthly',
  records: Record<string, unknown>[]
): Promise<number> {
  const persistedOpenRows = await prisma.aROpenInvoiceSnapshot.findMany({
    where: {
      companyId,
      frequency,
      snapshotDate,
      amountDueHome: { gt: 0 },
    },
    select: {
      amountDueHome: true,
      invoiceDate: true,
      dueDate: true,
      current: true,
      days1to30: true,
      days31to60: true,
      days61to90: true,
      days90plus: true,
    },
  });
  if (persistedOpenRows.length > 0) {
    const totals = persistedOpenRows.reduce(
      (acc, row) => {
        const amountDueHome = Number(row.amountDueHome || 0);
        if (!Number.isFinite(amountDueHome) || amountDueHome <= 0) return acc;
        acc.totalAR += amountDueHome;

        const hasExplicitBuckets =
          Number(row.current || 0) !== 0 ||
          Number(row.days1to30 || 0) !== 0 ||
          Number(row.days31to60 || 0) !== 0 ||
          Number(row.days61to90 || 0) !== 0 ||
          Number(row.days90plus || 0) !== 0;
        if (hasExplicitBuckets) {
          acc.current += Number(row.current || 0);
          acc.days1to30 += Number(row.days1to30 || 0);
          acc.days31to60 += Number(row.days31to60 || 0);
          acc.days61to90 += Number(row.days61to90 || 0);
          acc.days90plus += Number(row.days90plus || 0);
          return acc;
        }

        // AR aging is anchored to dueDate per the standard 5-bucket spec.
        // Fall back to invoiceDate only when dueDate is missing on the row.
        const buckets = getAgingBucketValuesFromDueDate(
          amountDueHome,
          row.dueDate || row.invoiceDate || null,
          snapshotDate
        );
        acc.current += buckets.current;
        acc.days1to30 += buckets.days1to30;
        acc.days31to60 += buckets.days31to60;
        acc.days61to90 += buckets.days61to90;
        acc.days90plus += buckets.days90plus;
        return acc;
      },
      { totalAR: 0, current: 0, days1to30: 0, days31to60: 0, days61to90: 0, days90plus: 0 }
    );

    await prisma.aRAgingSnapshot.upsert({
      where: { companyId_snapshotDate_frequency: { companyId, snapshotDate, frequency } },
      update: totals,
      create: {
        companyId,
        snapshotDate,
        frequency,
        ...totals,
      },
    });
    return 1;
  }

  const fromBuckets = records.reduce<{
    totalAR: number;
    current: number;
    days1to30: number;
    days31to60: number;
    days61to90: number;
    days90plus: number;
  }>(
    (acc, record) => {
      acc.totalAR += pickNumber(record, ['totalAR', 'total', 'TOTAR']);
      acc.current += pickNumber(record, ['current', 'CURAR', 'currentAmount']);
      acc.days1to30 += pickNumber(record, ['days1to30', 'AR1_30', 'bucket1']);
      acc.days31to60 += pickNumber(record, ['days31to60', 'AR31_60', 'bucket2']);
      acc.days61to90 += pickNumber(record, ['days61to90', 'AR61_90', 'bucket3']);
      acc.days90plus += pickNumber(record, ['days90plus', 'AR90P', 'bucket4']);
      return acc;
    },
    { totalAR: 0, current: 0, days1to30: 0, days31to60: 0, days61to90: 0, days90plus: 0 }
  );

  const derived = calculateAgingTotalsFromTransactions(records, {
    // AR aging is anchored to dueDate per the standard 5-bucket spec; fall back
    // to invoice-date only when no dueDate field is present on the source row.
    dueDateKeys: ['DueDate', 'dueDate', 'DUDT', 'InvDate', 'invoiceDate', 'IVDT', 'RecordDate', 'date'],
    balanceKeys: AR_AMOUNT_DUE_KEYS,
    amountKeys: ['Amount', 'amount', 'invoiceAmount', 'DerPaymentCheckAmount', 'DerOrderBalance'],
    openFlagKeys: ['Open', 'open', 'isOpen', 'IsOpen', 'OPEN'],
    statusKeys: ['Status', 'status', 'STAT', 'state', 'State'],
    asOfDate: snapshotDate,
  });

  const totals =
    fromBuckets.totalAR !== 0
      ? fromBuckets
      : {
          totalAR: derived.total,
          current: derived.current,
          days1to30: derived.days1to30,
          days31to60: derived.days31to60,
          days61to90: derived.days61to90,
          days90plus: derived.days90plus,
        };

  if (totals.totalAR === 0) {
    const lifecycleRows = await deriveArLifecycleOpenRowsFromAvailableData(companyId, snapshotDate, records);
    if (lifecycleRows.length > 0) {
      const lifecycleTotals = lifecycleRows.reduce(
        (acc, row) => {
          acc.totalAR += row.outstandingAmount;
          acc.current += row.current;
          acc.days1to30 += row.days1to30;
          acc.days31to60 += row.days31to60;
          acc.days61to90 += row.days61to90;
          acc.days90plus += row.days90plus;
          return acc;
        },
        { totalAR: 0, current: 0, days1to30: 0, days31to60: 0, days61to90: 0, days90plus: 0 }
      );
      await prisma.aRAgingSnapshot.upsert({
        where: { companyId_snapshotDate_frequency: { companyId, snapshotDate, frequency } },
        update: lifecycleTotals,
        create: {
          companyId,
          snapshotDate,
          frequency,
          ...lifecycleTotals,
        },
      });
      return 1;
    }
    return 0;
  }

  await prisma.aRAgingSnapshot.upsert({
    where: { companyId_snapshotDate_frequency: { companyId, snapshotDate, frequency } },
    update: totals,
    create: {
      companyId,
      snapshotDate,
      frequency,
      ...totals,
    },
  });

  return 1;
}

async function resetAndSeedArOpenInvoiceSnapshotFromPriorDay(params: {
  companyId: string;
  snapshotDate: Date;
  frequency: 'daily' | 'weekly' | 'monthly';
}): Promise<{ copied: number; priorSnapshotDate: Date | null }> {
  const dayStart = startOfUtcDay(params.snapshotDate);
  const lockKey = `ar_open_seed|${params.companyId}|${params.frequency}|${dayStart.toISOString()}`;
  return await retryOnDeadlock('aROpenInvoiceSnapshot.seed', () =>
    prisma.$transaction(
      async (tx) => {
        try {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
        } catch {
          // Advisory locks are best-effort (non-Postgres dev envs).
        }
        await tx.aROpenInvoiceSnapshot.deleteMany({
          where: { companyId: params.companyId, frequency: params.frequency, snapshotDate: dayStart },
        });
        const prior = await tx.aROpenInvoiceSnapshot.findFirst({
          where: {
            companyId: params.companyId,
            frequency: params.frequency,
            snapshotDate: { lt: dayStart },
            amountDueHome: { gt: 0 },
          },
          orderBy: [{ snapshotDate: 'desc' }],
          select: { snapshotDate: true },
        });
        if (!prior?.snapshotDate) return { copied: 0, priorSnapshotDate: null };

        let copied = 0;
        let cursorId: string | null = null;
        const take = 5000;
        while (true) {
          const batch = await tx.aROpenInvoiceSnapshot.findMany({
            where: {
              companyId: params.companyId,
              frequency: params.frequency,
              snapshotDate: prior.snapshotDate,
              amountDueHome: { gt: 0 },
            },
            ...(cursorId
              ? {
                  cursor: { id: cursorId },
                  skip: 1,
                }
              : {}),
            take,
            orderBy: [{ id: 'asc' }],
            select: {
              id: true,
              customerId: true,
              customerName: true,
              invoiceNo: true,
              invoiceDate: true,
              dueDate: true,
              status: true,
              currencyCode: true,
              amountCurrency: true,
              amountHome: true,
              amountDueHome: true,
              current: true,
              days1to30: true,
              days31to60: true,
              days61to90: true,
              days90plus: true,
              sourcePlatform: true,
              sourceProgram: true,
              sourceTransaction: true,
              cono: true,
              divi: true,
            },
          });
          if (batch.length === 0) break;
          cursorId = batch[batch.length - 1].id;
          const rowsToCreate = batch.map((row) => ({
            id: randomUUID(),
            companyId: params.companyId,
            snapshotDate: dayStart,
            frequency: params.frequency,
            customerId: row.customerId,
            customerName: row.customerName,
            invoiceNo: row.invoiceNo,
            invoiceDate: row.invoiceDate,
            dueDate: row.dueDate,
            status: row.status,
            currencyCode: row.currencyCode,
            amountCurrency: row.amountCurrency,
            amountHome: row.amountHome,
            amountDueHome: row.amountDueHome,
            current: row.current,
            days1to30: row.days1to30,
            days31to60: row.days31to60,
            days61to90: row.days61to90,
            days90plus: row.days90plus,
            sourcePlatform: row.sourcePlatform,
            sourceProgram: row.sourceProgram,
            sourceTransaction: row.sourceTransaction,
            cono: row.cono,
            divi: row.divi,
          }));
          await tx.aROpenInvoiceSnapshot.createMany({ data: rowsToCreate, skipDuplicates: true });
          copied += rowsToCreate.length;
          if (batch.length < take) break;
        }
        return { copied, priorSnapshotDate: prior.snapshotDate };
      },
      { maxWait: 10000, timeout: 120000 }
    )
  );
}

async function saveAROpenInvoicesNoFullPullsFromCustDrfts(params: {
  companyId: string;
  snapshotDate: Date;
  frequency: 'daily' | 'weekly' | 'monthly';
  records: Record<string, unknown>[];
  context: { miProgram: string; transaction: string; cono?: string; divi?: string; resetSnapshot: boolean };
}): Promise<number> {
  const dayStart = startOfUtcDay(params.snapshotDate);
  if (params.context.resetSnapshot) {
    await resetAndSeedArOpenInvoiceSnapshotFromPriorDay({
      companyId: params.companyId,
      snapshotDate: dayStart,
      frequency: params.frequency,
    });
  }

  const normalizeInvoiceNo = (value: string | null): string =>
    String(value || '')
      .trim()
      .replace(/\s+/g, '')
      .toUpperCase();
  const normalizeName = (value: string): string => String(value || '').trim().replace(/\s+/g, ' ');
  const normalizeStatusToken = (value: unknown): string =>
    String(value || '')
      .trim()
      .toLowerCase();

  type Candidate = {
    customerId: string | null;
    customerName: string;
    invoiceNo: string;
    invoiceDate: Date | null;
    dueDate: Date | null;
    status: string | null;
    currencyCode: string | null;
    amountHome: number | null;
    amountCurrency: number | null;
    amountDueHome: number;
    recordDate: Date | null;
  };
  const deduped = new Map<string, { candidate: Candidate; score: number; recordDateMs: number }>();
  const scoreCandidate = (c: Candidate): number =>
    (Number.isFinite(c.amountDueHome) && c.amountDueHome > 0 ? 4 : 0) +
    (c.invoiceDate ? 1 : 0) +
    (c.dueDate ? 1 : 0) +
    (c.currencyCode ? 1 : 0) +
    (Number(c.amountHome || 0) > 0 ? 1 : 0);

  for (let idx = 0; idx < params.records.length; idx += 1) {
    const record = params.records[idx];
    const customerId = pickString(record, ['CustNum', 'custNum', ...CUSTOMER_ID_KEYS]) || null;
    const customerNameRaw =
      pickCustomerDisplayName(record) ||
      pickString(record, ['DerCustNoName', 'CustNumName', 'Name', ...CUSTOMER_NAME_KEYS]) ||
      (customerId ? `Customer ${customerId}` : 'Unknown Customer');
    const customerName = normalizeName(customerNameRaw);
    const invoiceNo = normalizeInvoiceNo(pickString(record, ['InvNum', 'invoiceNo', 'invoiceNumber', ...AR_INVOICE_NO_KEYS]));
    if (!invoiceNo || !customerName) continue;

    const invoiceDate =
      parseMaybeDate(pickString(record, ['InvDate', 'invoiceDate', 'IVDT', 'date'])) || null;
    const dueDate = parseMaybeDate(pickString(record, ['DueDate', 'dueDate', 'DUDT'])) || null;
    const status =
      pickString(record, ['status', 'STAT']) ||
      (normalizeStatusToken(record['Active']) ? String(record['Active']) : null);
    const currencyCode = pickString(record, ['CurrCode', 'currencyCode', 'currency', 'CUCD']) || null;

    const amountHomeRaw = pickNumber(record, ['DomAmt', 'amountHome', 'homeAmount', 'Amount', 'ACAM']);
    const amountDueHomeRaw = pickNumber(record, [
      'BalDue',
      'amountDueHome',
      'amountDue',
      'openAmount',
      'openBalance',
      'balance',
      'Balance',
      'DerAmtBal',
    ]);
    const amountDueHome = Number.isFinite(amountDueHomeRaw) ? Number(amountDueHomeRaw) : 0;
    const amountHome = Number.isFinite(amountHomeRaw) && amountHomeRaw !== 0 ? Math.abs(Number(amountHomeRaw)) : null;
    const recordDate = parseMaybeDate(pickString(record, ['RecordDate', 'recordDate'])) || null;

    const candidate: Candidate = {
      customerId,
      customerName,
      invoiceNo,
      invoiceDate,
      dueDate,
      status: status ? String(status) : null,
      currencyCode,
      amountHome,
      amountCurrency: null,
      amountDueHome,
      recordDate,
    };
    const key = `${customerName.toLowerCase()}||${invoiceNo}`;
    const existing = deduped.get(key);
    const recordDateMs = recordDate ? recordDate.getTime() : Number.NEGATIVE_INFINITY;
    const score = scoreCandidate(candidate);
    if (!existing) {
      deduped.set(key, { candidate, score, recordDateMs });
      continue;
    }
    const isNewer = recordDateMs > existing.recordDateMs;
    const isSameMomentBetter = recordDateMs === existing.recordDateMs && score >= existing.score;
    if (isNewer || isSameMomentBetter) {
      deduped.set(key, { candidate, score, recordDateMs });
    }
  }

  const openRows: Array<{
    id: string;
    companyId: string;
    snapshotDate: Date;
    frequency: 'daily' | 'weekly' | 'monthly';
    customerId: string | null;
    customerName: string;
    invoiceNo: string;
    invoiceDate: Date | null;
    dueDate: Date | null;
    status: string | null;
    currencyCode: string | null;
    amountCurrency: number | null;
    amountHome: number | null;
    amountDueHome: number;
    current: number | null;
    days1to30: number | null;
    days31to60: number | null;
    days61to90: number | null;
    days90plus: number | null;
    sourcePlatform: 'INFOR_M3';
    sourceProgram: string;
    sourceTransaction: string;
    cono: string | null;
    divi: string | null;
  }> = [];
  const closedKeys: Array<{ customerName: string; invoiceNo: string }> = [];

  for (const { candidate } of Array.from(deduped.values())) {
    const statusToken = normalizeStatusToken(candidate.status);
    const isClosedStatus =
      statusToken.includes('closed') ||
      statusToken.includes('paid') ||
      statusToken.includes('void') ||
      statusToken.includes('cancel') ||
      statusToken.includes('settled') ||
      statusToken.includes('history');
    const amountDueHome = Math.max(0, Number(candidate.amountDueHome || 0));
    if (!Number.isFinite(amountDueHome) || amountDueHome <= 0.0001 || isClosedStatus) {
      closedKeys.push({ customerName: candidate.customerName, invoiceNo: candidate.invoiceNo });
      continue;
    }
    const buckets = getAgingBucketValuesFromDueDate(amountDueHome, candidate.dueDate || candidate.invoiceDate || null, dayStart);
    openRows.push({
      id: randomUUID(),
      companyId: params.companyId,
      snapshotDate: dayStart,
      frequency: params.frequency,
      customerId: candidate.customerId,
      customerName: candidate.customerName,
      invoiceNo: candidate.invoiceNo,
      invoiceDate: candidate.invoiceDate,
      dueDate: candidate.dueDate,
      status: candidate.status || 'OPEN',
      currencyCode: candidate.currencyCode,
      amountCurrency: candidate.amountCurrency,
      amountHome: candidate.amountHome,
      amountDueHome,
      current: buckets.current || null,
      days1to30: buckets.days1to30 || null,
      days31to60: buckets.days31to60 || null,
      days61to90: buckets.days61to90 || null,
      days90plus: buckets.days90plus || null,
      sourcePlatform: 'INFOR_M3',
      sourceProgram: params.context.miProgram,
      sourceTransaction: params.context.transaction,
      cono: params.context.cono || null,
      divi: params.context.divi || null,
    });
  }

  const deleteChunkSize = 200;
  for (let i = 0; i < closedKeys.length; i += deleteChunkSize) {
    const chunk = closedKeys.slice(i, i + deleteChunkSize);
    const values = chunk.map((k) => Prisma.sql`(${k.invoiceNo}, ${k.customerName})`);
    await prisma.$executeRaw(Prisma.sql`
      WITH keys("invoiceNo","customerName") AS (VALUES ${Prisma.join(values)})
      DELETE FROM "AROpenInvoiceSnapshot" s
      USING keys
      WHERE s."companyId" = ${params.companyId}
        AND s."frequency" = ${params.frequency}
        AND s."snapshotDate" = ${dayStart}
        AND s."invoiceNo" = keys."invoiceNo"
        AND s."customerName" = keys."customerName"
    `);
  }

  const upsertChunkSize = 200;
  for (let i = 0; i < openRows.length; i += upsertChunkSize) {
    const chunk = openRows.slice(i, i + upsertChunkSize);
    const values = chunk.map((row) => Prisma.sql`(
      ${row.id}, ${row.companyId}, ${row.snapshotDate}, ${row.frequency}, ${row.customerId}, ${row.customerName}, ${row.invoiceNo},
      ${row.invoiceDate}, ${row.dueDate}, ${row.status}, ${row.currencyCode},
      ${row.amountCurrency}, ${row.amountHome}, ${row.amountDueHome}, ${row.current}, ${row.days1to30}, ${row.days31to60}, ${row.days61to90}, ${row.days90plus},
      ${row.sourcePlatform}, ${row.sourceProgram}, ${row.sourceTransaction}, ${row.cono}, ${row.divi}
    )`);
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO "AROpenInvoiceSnapshot" (
        "id","companyId","snapshotDate","frequency","customerId","customerName","invoiceNo","invoiceDate","dueDate","status","currencyCode",
        "amountCurrency","amountHome","amountDueHome","current","days1to30","days31to60","days61to90","days90plus",
        "sourcePlatform","sourceProgram","sourceTransaction","cono","divi"
      )
      VALUES ${Prisma.join(values)}
      ON CONFLICT ("companyId","frequency","snapshotDate","invoiceNo","customerName")
      DO UPDATE SET
        "customerId" = COALESCE(EXCLUDED."customerId", "AROpenInvoiceSnapshot"."customerId"),
        "invoiceDate" = COALESCE(EXCLUDED."invoiceDate", "AROpenInvoiceSnapshot"."invoiceDate"),
        "dueDate" = COALESCE(EXCLUDED."dueDate", "AROpenInvoiceSnapshot"."dueDate"),
        "status" = COALESCE(EXCLUDED."status", "AROpenInvoiceSnapshot"."status"),
        "currencyCode" = COALESCE(EXCLUDED."currencyCode", "AROpenInvoiceSnapshot"."currencyCode"),
        "amountCurrency" = EXCLUDED."amountCurrency",
        "amountHome" = EXCLUDED."amountHome",
        "amountDueHome" = EXCLUDED."amountDueHome",
        "current" = EXCLUDED."current",
        "days1to30" = EXCLUDED."days1to30",
        "days31to60" = EXCLUDED."days31to60",
        "days61to90" = EXCLUDED."days61to90",
        "days90plus" = EXCLUDED."days90plus",
        "sourcePlatform" = EXCLUDED."sourcePlatform",
        "sourceProgram" = EXCLUDED."sourceProgram",
        "sourceTransaction" = EXCLUDED."sourceTransaction",
        "cono" = COALESCE(EXCLUDED."cono", "AROpenInvoiceSnapshot"."cono"),
        "divi" = COALESCE(EXCLUDED."divi", "AROpenInvoiceSnapshot"."divi")
    `);
  }

  // Guardrail cleanup for any rows that ended up at/below zero.
  await prisma.aROpenInvoiceSnapshot.deleteMany({
    where: { companyId: params.companyId, frequency: params.frequency, snapshotDate: dayStart, amountDueHome: { lte: 0 } },
  });

  return openRows.length;
}

/**
 * Threshold parameters for the AR snapshot anti-corruption guard.
 *
 * The guard refuses to overwrite an existing AR snapshot when the proposed write
 * would catastrophically shrink it. This protects historical truth that cannot be
 * reconstructed from current raw data alone — `InforRawRecord` only retains ~6
 * months of SLArtrans events, but `AROpenInvoiceSnapshot` carries forward older
 * still-open invoices day-by-day. A degenerate rewrite (caused by sliced raw data
 * + cascading carry-forward from a broken prior day) destroys those invoices
 * permanently.
 *
 * Override via context.forceUnsafeSnapshotRewrite=true for emergency rebuilds.
 */
const AR_SNAPSHOT_GUARD_MIN_EXISTING_ROWS = 1000;     // Don't bother guarding tiny snapshots.
const AR_SNAPSHOT_GUARD_MAX_SHRINK_RATIO = 0.5;        // Reject writes < 50% of existing.
const AR_SNAPSHOT_GUARD_TOTAL_EPSILON = 0.01;          // Currency rounding tolerance.

async function saveAROpenInvoices(
  companyId: string,
  snapshotDate: Date,
  frequency: 'daily' | 'weekly' | 'monthly',
  records: Record<string, unknown>[],
  context: {
    miProgram: string;
    transaction: string;
    cono?: string;
    divi?: string;
    resetSnapshot?: boolean;
    /** Bypass the anti-corruption guard. Use only for explicit emergency rebuilds. */
    forceUnsafeSnapshotRewrite?: boolean;
  }
): Promise<number> {
  const snapshotDayStart = startOfUtcDay(snapshotDate);
  const snapshotDayEnd = new Date(snapshotDayStart.getTime() + 24 * 60 * 60 * 1000);
  const AR_MIN_INVOICE_DATE = new Date('2023-08-01T00:00:00.000Z');
  const collectibleWindowStart = new Date(
    Math.max(
      snapshotDayStart.getTime() - AR_EOD_COLLECTIBLE_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
      AR_MIN_INVOICE_DATE.getTime()
    )
  );
  const normalizeInvoiceNo = (value: string | null): string =>
    String(value || '')
      .trim()
      .replace(/\s+/g, '')
      .toUpperCase();
  const isValidInvoiceAnchorNo = (invoiceNo: string): boolean => {
    const inv = normalizeInvoiceNo(invoiceNo);
    if (!inv || inv === '0') return false;
    // Credit memo/doc-only identifiers must net against invoices, not become anchors.
    if (inv.startsWith('CR')) return false;
    return true;
  };
  const isReductionMovement = (record: Record<string, unknown>): boolean => {
    const typeToken = normalizeToken(record['Type']) || '';
    const drCrToken = normalizeToken(record['DrCr']) || '';
    const ref = (pickString(record, ['Ref', 'reference']) || '').trim().toLowerCase();
    const description = (pickString(record, ['Description', 'description']) || '').trim().toLowerCase();
    const text = `${typeToken} ${drCrToken} ${ref} ${description}`;
    return (
      typeToken === 'p' ||
      typeToken === 'pay' ||
      typeToken === 'pmt' ||
      typeToken === 'payment' ||
      typeToken === 'c' ||
      typeToken === 'cr' ||
      typeToken === 'credit' ||
      typeToken === 'cm' ||
      drCrToken === 'c' ||
      drCrToken === 'cr' ||
      drCrToken === 'credit' ||
      text.includes('payment') ||
      text.includes('receipt') ||
      text.includes('cash') ||
      text.includes('credit')
    );
  };
  const signedAmount = (record: Record<string, unknown>, raw: number): number => {
    if (!Number.isFinite(raw) || raw === 0) return 0;
    // Keep native sign when source already sends signed movements.
    if (raw < 0) return raw;
    const isReduction = isReductionMovement(record);
    return isReduction ? -Math.abs(raw) : Math.abs(raw);
  };
  const deriveArStatus = (record: Record<string, unknown>): string | null => {
    const activeToken = normalizeToken(record['Active']) || normalizeToken(record['active']) || '';
    if (activeToken) {
      if (['1', 'true', 'y', 'yes', 'open', 'active'].includes(activeToken)) return 'OPEN';
      if (['0', 'false', 'n', 'no', 'closed', 'inactive'].includes(activeToken)) return 'CLOSED';
    }
    return pickString(record, ['status', 'STAT', 'Type']) || null;
  };

  const invoiceAccumulator = new Map<
    string,
    {
      companyId: string;
      snapshotDate: Date;
      frequency: 'daily' | 'weekly' | 'monthly';
      customerId: string | null;
      customerName: string;
      invoiceNo: string;
      invoiceDate: Date | null;
      dueDate: Date | null;
      status: string | null;
      currencyCode: string | null;
      invoiceBaseHome: number;
      invoiceBaseCurrency: number;
      remainingHome: number;
      remainingCurrency: number;
    }
  >();
  const priorSnapshotDate = new Date(snapshotDayStart.getTime() - 24 * 60 * 60 * 1000);
  const priorOpenKeys = new Set<string>();
  const priorRows = await prisma.aROpenInvoiceSnapshot.findMany({
    where: {
      companyId,
      frequency,
      snapshotDate: priorSnapshotDate,
      amountDueHome: { gt: 0 },
    },
    select: {
      customerId: true,
      customerName: true,
      invoiceNo: true,
    },
  });
  for (const row of priorRows) {
    const invoiceNo = normalizeInvoiceNo(String(row.invoiceNo || ''));
    if (!invoiceNo) continue;
    const customerKey = String(row.customerId || row.customerName || '').trim().toLowerCase();
    if (!customerKey) continue;
    priorOpenKeys.add(`${customerKey}|${invoiceNo}`);
  }

  type ParsedArMovement = {
    logicalKey: string;
    customerId: string | null;
    customerName: string;
    invoiceNo: string;
    invoiceDate: Date | null;
    dueDate: Date | null;
    status: string | null;
    currencyCode: string | null;
    baseHome: number;
    baseCurrency: number;
    movementHome: number;
    movementCurrency: number;
  };
  const parsedMovements: ParsedArMovement[] = [];
  const allAnchorKeys = new Set<string>();
  const todayAnchorKeys = new Set<string>();

  for (let idx = 0; idx < records.length; idx += 1) {
    const record = records[idx];
    const typeToken = normalizeToken(record['Type']) || '';
    const reductionMovement = isReductionMovement(record);
    const customerId =
      pickString(record, CUSTOMER_ID_KEYS) ||
      parseCustomerIdFromComposite(pickString(record, ['DerCustNoName', 'customerComposite']));
    const customerName = pickCustomerDisplayName(record) || (customerId ? `Customer ${customerId}` : 'Unknown Customer');
    const applyToInvoiceNo = normalizeInvoiceNo(pickString(record, AR_APPLY_TO_INVOICE_KEYS));
    const nativeInvoiceNo = normalizeInvoiceNo(pickString(record, ['InvNum', 'DerInvNum', ...AR_INVOICE_NO_KEYS]));
    const nativeUpper = nativeInvoiceNo.toUpperCase();
    const shouldMapToAppliedInvoice = Boolean(applyToInvoiceNo) && (reductionMovement || nativeUpper.startsWith('DR'));
    const invoiceNo = shouldMapToAppliedInvoice ? applyToInvoiceNo : nativeInvoiceNo || applyToInvoiceNo;
    if (!invoiceNo) continue;
    const rawAmountHome = pickNumber(
      record,
      reductionMovement ? AR_REDUCTION_AMOUNT_HOME_KEYS : AR_CHARGE_AMOUNT_HOME_KEYS
    );
    const rawAmountCurrency = pickNumber(
      record,
      reductionMovement ? AR_REDUCTION_AMOUNT_CURRENCY_KEYS : AR_CHARGE_AMOUNT_CURRENCY_KEYS
    );
    const movementDate =
      parseMaybeDate(pickString(record, ['RecordDate', 'recordDate', 'date', 'InvDate', 'invoiceDate', 'IVDT', 'RGDT', 'PYDT'])) ||
      null;
    // Build snapshot balances as-of the snapshot day.
    if (movementDate && movementDate.getTime() >= snapshotDayEnd.getTime()) continue;
    const movementHome = signedAmount(record, rawAmountHome);
    const movementCurrency = signedAmount(record, rawAmountCurrency);
    if (!Number.isFinite(movementHome) || movementHome === 0) continue;

    const customerKey = String(customerId || customerName).trim().toLowerCase();
    if (!customerKey) continue;
    const logicalKey = `${customerKey}|${invoiceNo}`;
    const rawInvoiceDate = parseMaybeDate(
      pickString(record, ['InvDate', 'invoiceDate', 'IssueDate', 'RecordDate', 'date', 'IVDT'])
    );
    const rawDueDate = parseMaybeDate(pickString(record, ['DueDate', 'dueDate', 'DUDT']));
    // Anchor aging to the true invoice row; mapped adjustments (DR/apply-to and reductions)
    // must not bring their own document dates into the invoice bucket.
    const isInvoiceType = typeToken === 'i' || typeToken === 'invoice';
    const isInvoiceAnchorRow = isInvoiceType && !reductionMovement && !shouldMapToAppliedInvoice;
    if (isInvoiceAnchorRow) {
      if (!isValidInvoiceAnchorNo(invoiceNo)) continue;
      // Locked collectible policy: only track invoices issued within lookback window.
      if (!rawInvoiceDate) continue;
      if (rawInvoiceDate.getTime() < collectibleWindowStart.getTime()) continue;
      if (rawInvoiceDate.getTime() >= snapshotDayEnd.getTime()) continue;
      allAnchorKeys.add(logicalKey);
      if (movementDate && movementDate.getTime() >= snapshotDayStart.getTime() && movementDate.getTime() < snapshotDayEnd.getTime()) {
        todayAnchorKeys.add(logicalKey);
      }
    }
    const invoiceDate = isInvoiceAnchorRow ? rawInvoiceDate : null;
    const dueDate = isInvoiceAnchorRow ? rawDueDate : null;
    const baseHome = isInvoiceAnchorRow && movementHome > 0 ? movementHome : 0;
    const baseCurrency = isInvoiceAnchorRow && movementCurrency > 0 ? movementCurrency : 0;
    parsedMovements.push({
      logicalKey,
      customerId,
      customerName,
      invoiceNo,
      invoiceDate,
      dueDate,
      status: deriveArStatus(record),
      currencyCode: pickString(record, ['currencyCode', 'currency', 'CurrCode', 'CUCD']),
      baseHome,
      baseCurrency,
      movementHome,
      movementCurrency,
    });
  }

  const allowedKeys = new Set<string>();
  if (priorOpenKeys.size > 0) {
    priorOpenKeys.forEach((key) => allowedKeys.add(key));
    todayAnchorKeys.forEach((key) => allowedKeys.add(key));
  } else {
    allAnchorKeys.forEach((key) => allowedKeys.add(key));
  }
  for (const movement of parsedMovements) {
    if (!allowedKeys.has(movement.logicalKey)) continue;
    const groupKey = `${companyId}|${frequency}|${snapshotDayStart.toISOString()}|${movement.logicalKey}`;
    const existing = invoiceAccumulator.get(groupKey);
    if (!existing) {
      invoiceAccumulator.set(groupKey, {
        companyId,
        snapshotDate: snapshotDayStart,
        frequency,
        customerId: movement.customerId,
        customerName: movement.customerName,
        invoiceNo: movement.invoiceNo,
        invoiceDate: movement.invoiceDate,
        dueDate: movement.dueDate,
        status: movement.status || 'OPEN_NET',
        currencyCode: movement.currencyCode,
        invoiceBaseHome: movement.baseHome,
        invoiceBaseCurrency: movement.baseCurrency,
        remainingHome: movement.movementHome,
        remainingCurrency: movement.movementCurrency,
      });
      continue;
    }

    existing.invoiceBaseHome += movement.baseHome;
    existing.invoiceBaseCurrency += movement.baseCurrency;
    existing.remainingHome += movement.movementHome;
    existing.remainingCurrency += movement.movementCurrency;
    existing.customerId = existing.customerId || movement.customerId;
    existing.invoiceDate = existing.invoiceDate || movement.invoiceDate;
    existing.dueDate = existing.dueDate || movement.dueDate;
    existing.status = existing.status || movement.status;
    existing.currencyCode = existing.currencyCode || movement.currencyCode;
  }

  let movementRows = Array.from(invoiceAccumulator.values())
    .map((entry) => {
      const remainingHome = Number(entry.remainingHome || 0);
      if (!Number.isFinite(remainingHome) || remainingHome === 0) return null;
      const invoiceDateMs = entry.invoiceDate?.getTime();
      if (!invoiceDateMs) return null;
      if (invoiceDateMs < collectibleWindowStart.getTime() || invoiceDateMs >= snapshotDayEnd.getTime()) return null;
      const remainingCurrency = Number(entry.remainingCurrency || 0);
      const invoiceBaseHome = Number(entry.invoiceBaseHome || 0);
      const invoiceBaseCurrency = Number(entry.invoiceBaseCurrency || 0);
      return {
        id: randomUUID(),
        companyId: entry.companyId,
        snapshotDate: entry.snapshotDate,
        frequency: entry.frequency,
        customerId: entry.customerId,
        customerName: entry.customerName,
        invoiceNo: entry.invoiceNo,
        invoiceDate: entry.invoiceDate,
        dueDate: entry.dueDate,
        status: entry.status || 'OPEN_NET',
        currencyCode: entry.currencyCode,
        amountCurrency: Number.isFinite(invoiceBaseCurrency) && invoiceBaseCurrency > 0 ? invoiceBaseCurrency : null,
        amountHome: Number.isFinite(invoiceBaseHome) && invoiceBaseHome > 0 ? invoiceBaseHome : null,
        amountDueHome: remainingHome,
        current: null,
        days1to30: null,
        days31to60: null,
        days61to90: null,
        days90plus: null,
        sourcePlatform: 'INFOR_M3' as const,
        sourceProgram: context.miProgram,
        sourceTransaction: context.transaction,
        cono: context.cono || null,
        divi: context.divi || null,
      };
    })
    .filter((row): row is NonNullable<typeof row> => Boolean(row));

  if (movementRows.length === 0) {
    const lifecycleRows = await deriveArLifecycleOpenRowsFromAvailableData(companyId, snapshotDate, records);
    movementRows = lifecycleRows.map((row) => ({
      id: randomUUID(),
      companyId,
      snapshotDate: snapshotDayStart,
      frequency,
      customerId: row.customerId,
      customerName: row.customerName,
      invoiceNo: row.invoiceNo,
      invoiceDate: row.invoiceDate,
      dueDate: row.dueDate,
      status: 'OPEN_DERIVED',
      currencyCode: null as string | null,
      amountCurrency: row.bookedAmount || null,
      amountHome: row.bookedAmount || null,
      amountDueHome: row.outstandingAmount,
      current: row.current || null,
      days1to30: row.days1to30 || null,
      days31to60: row.days31to60 || null,
      days61to90: row.days61to90 || null,
      days90plus: row.days90plus || null,
      sourcePlatform: 'INFOR_M3' as const,
      sourceProgram: `${context.miProgram || 'AR'}_LIFECYCLE_DERIVED`,
      sourceTransaction: `${context.transaction || 'CSI_LOAD'}_DERIVED`,
      cono: context.cono || null,
      divi: context.divi || null,
    }));
  }

  const snapshotLockKey = `ar_open_invoice_snapshot|${companyId}|${frequency}|${snapshotDayStart.toISOString()}`;

  // Anti-corruption guard: when the caller wants to wipe-and-replace the day's
  // snapshot, first check whether the proposed write would shrink an existing
  // healthy snapshot below the safety threshold. If so, refuse to delete or
  // write — the existing rows are likely irreplaceable historical truth that
  // cannot be reconstructed from current raw data (see header comment on
  // AR_SNAPSHOT_GUARD_* constants).
  if (context.resetSnapshot && !context.forceUnsafeSnapshotRewrite) {
    const existingAgg = await prisma.aROpenInvoiceSnapshot.aggregate({
      where: {
        companyId,
        frequency,
        snapshotDate: { gte: snapshotDayStart, lt: snapshotDayEnd },
        amountDueHome: { gt: 0 },
      },
      _count: { _all: true },
      _sum: { amountDueHome: true },
    });
    const existingRowCount = existingAgg._count._all;
    const existingTotal = Number(existingAgg._sum.amountDueHome ?? 0);
    const proposedRowCount = movementRows.length;
    const proposedTotal = movementRows.reduce(
      (acc, row) => acc + (Number(row.amountDueHome) > 0 ? Number(row.amountDueHome) : 0),
      0
    );
    const wouldShrinkRows =
      existingRowCount >= AR_SNAPSHOT_GUARD_MIN_EXISTING_ROWS &&
      proposedRowCount < existingRowCount * AR_SNAPSHOT_GUARD_MAX_SHRINK_RATIO;
    const wouldShrinkTotal =
      existingTotal >= 100_000 &&
      proposedTotal < existingTotal * AR_SNAPSHOT_GUARD_MAX_SHRINK_RATIO - AR_SNAPSHOT_GUARD_TOTAL_EPSILON;
    if (wouldShrinkRows || wouldShrinkTotal) {
      const warning = JSON.stringify({
        event: 'ar_snapshot_guard_skipped_unsafe_rewrite',
        companyId,
        frequency,
        snapshotDate: snapshotDayStart.toISOString().slice(0, 10),
        miProgram: context.miProgram,
        existingRowCount,
        proposedRowCount,
        existingTotal,
        proposedTotal,
        reason: wouldShrinkRows ? 'rows_below_threshold' : 'total_below_threshold',
        threshold: AR_SNAPSHOT_GUARD_MAX_SHRINK_RATIO,
        hint: 'Pass forceUnsafeSnapshotRewrite=true to override after manual review.',
      });
      console.warn(warning);
      // Throw so the run/task is marked errored and shows up in the UI rather than
      // silently no-op'ing. This gives operators a loud signal that something is
      // wrong (sliced raw, broken priors, ingest gap) before more days corrupt.
      throw new Error(`AR snapshot guard refused unsafe rewrite: ${warning}`);
    }
  }

  if (context.resetSnapshot) {
    await retryOnDeadlock('aROpenInvoiceSnapshot.reset', () =>
      prisma.$transaction(async (tx) => {
        // Serialize reset for the same snapshot slice to avoid cross-run deadlocks.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${snapshotLockKey}))`;
        await tx.aROpenInvoiceSnapshot.deleteMany({
          where: {
            companyId,
            frequency,
            snapshotDate: { gte: snapshotDayStart, lt: snapshotDayEnd },
          },
        });
      }, { maxWait: 10000, timeout: 120000 })
    );
  }

  // Keep raw insert chunks modest to avoid Postgres cached-plan memory pressure
  // on large historical AR backfills.
  const batchSize = 100;
  for (let i = 0; i < movementRows.length; i += batchSize) {
    const chunk = movementRows.slice(i, i + batchSize);
    const values = chunk.map((row) => Prisma.sql`(
      ${row.id}, ${row.companyId}, ${row.snapshotDate}, ${row.frequency}, ${row.customerId}, ${row.customerName}, ${row.invoiceNo},
      ${row.invoiceDate}, ${row.dueDate}, ${row.status}, ${row.currencyCode},
      ${row.amountCurrency}, ${row.amountHome}, ${row.amountDueHome}, NULL, NULL, NULL, NULL, NULL,
      ${row.sourcePlatform}, ${row.sourceProgram}, ${row.sourceTransaction}, ${row.cono}, ${row.divi}
    )`);
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO "AROpenInvoiceSnapshot" (
        "id","companyId","snapshotDate","frequency","customerId","customerName","invoiceNo","invoiceDate","dueDate","status","currencyCode",
        "amountCurrency","amountHome","amountDueHome","current","days1to30","days31to60","days61to90","days90plus",
        "sourcePlatform","sourceProgram","sourceTransaction","cono","divi"
      )
      VALUES ${Prisma.join(values)}
      ON CONFLICT ("companyId","frequency","snapshotDate","invoiceNo","customerName")
      DO UPDATE SET
        "customerId" = COALESCE(EXCLUDED."customerId", "AROpenInvoiceSnapshot"."customerId"),
        "invoiceDate" = COALESCE("AROpenInvoiceSnapshot"."invoiceDate", EXCLUDED."invoiceDate"),
        "dueDate" = COALESCE("AROpenInvoiceSnapshot"."dueDate", EXCLUDED."dueDate"),
        "status" = COALESCE(EXCLUDED."status", "AROpenInvoiceSnapshot"."status"),
        "currencyCode" = COALESCE(EXCLUDED."currencyCode", "AROpenInvoiceSnapshot"."currencyCode"),
        "amountCurrency" = COALESCE("AROpenInvoiceSnapshot"."amountCurrency", 0) + COALESCE(EXCLUDED."amountCurrency", 0),
        "amountHome" = COALESCE("AROpenInvoiceSnapshot"."amountHome", 0) + COALESCE(EXCLUDED."amountHome", 0),
        "amountDueHome" = COALESCE("AROpenInvoiceSnapshot"."amountDueHome", 0) + COALESCE(EXCLUDED."amountDueHome", 0),
        "sourcePlatform" = EXCLUDED."sourcePlatform",
        "sourceProgram" = EXCLUDED."sourceProgram",
        "sourceTransaction" = EXCLUDED."sourceTransaction",
        "cono" = COALESCE(EXCLUDED."cono", "AROpenInvoiceSnapshot"."cono"),
        "divi" = COALESCE(EXCLUDED."divi", "AROpenInvoiceSnapshot"."divi")
    `);
  }
  return movementRows.length || 0;
}

function getArSourceItemId(record: Record<string, unknown>): string {
  const sourceId = pickString(record, [
    '_ItemId',
    'ItemId',
    'itemId',
    'RowPointer',
    'rowPointer',
    '_RowPointer',
  ]);
  if (sourceId) return sourceId;

  // SLArtrans normally supplies _ItemId/RowPointer. Retain a deterministic
  // fallback for older extracts that omit it, rather than treating each replay
  // as a new payment. Include all available source-identifying fields.
  const fingerprint = [
    pickString(record, ['CoNum', 'coNum']),
    pickString(record, ['CustNum', 'custNum']),
    pickString(record, ['Type', 'type']),
    pickString(record, ['InvNum', 'invNum']),
    pickString(record, ['InvSeq', 'invSeq']),
    pickString(record, ['ApplyToInvNum', 'applyToInvNum']),
    pickString(record, ['RecordDate', 'recordDate']),
    pickString(record, ['InvDate', 'invDate']),
    pickString(record, ['CheckNum', 'checkNum', 'Ref', 'reference']),
    String(pickNumber(record, ['Amount', 'amount', 'DomAmount', 'ACAM', 'PYAM'])),
  ].join('|');
  return `derived:${createHash('sha256').update(fingerprint).digest('hex')}`;
}

async function saveARPayments(
  companyId: string,
  records: Record<string, unknown>[],
  context: { miProgram: string; transaction: string; cono?: string; divi?: string }
): Promise<number> {
  // SLArtrans Type=P is a cash payment. Credits are AR reductions, not cash
  // collections, so DrCr, reference text, and applied-credit records must not
  // be inferred as payments.
  const isPaymentRecord = (record: Record<string, unknown>): boolean =>
    String(pickString(record, ['Type', 'type']) || '').trim().toUpperCase() === 'P';

  const rows = records
    .map((record) => {
      if (!isPaymentRecord(record)) return null;
      const paymentDate = parseMaybeDate(
        pickString(record, [
          'paymentDate',
          'date',
          'PYDT',
          'RGDT',
          'DerReceiptDate',
          'ReceiptDate',
          'InvDate',
          'RecordDate',
        ])
      );
      if (!paymentDate) return null;
      const customerId = pickString(record, CUSTOMER_ID_KEYS);
      const customerName = pickCustomerDisplayName(record) || (customerId ? `Customer ${customerId}` : 'Unknown Customer');
      const sourceItemId = getArSourceItemId(record);
      const paidAmountHomeRaw = pickNumber(record, [
        'DerPaymentCheckAmount',
        'paidAmountHome',
        'paidAmount',
        'amount',
        'DomAmount',
        'ForAmount',
        'Amt',
        'ACAM',
        'PYAM',
        'Amount',
      ]);
      return {
        companyId,
        paymentDate,
        customerId,
        customerName,
        invoiceNo: pickString(record, ['DerApplyToInvNum', 'ApplyToInvNum', ...AR_INVOICE_NO_KEYS]),
        currencyCode: pickString(record, ['currencyCode', 'currency', 'CUCD']),
        paidAmountCurrency: pickNumber(record, ['DerPaymentCheckAmount', 'paidAmountCurrency', ...AR_AMOUNT_CURRENCY_KEYS]) || null,
        // Store inflow as positive cash regardless of source sign convention.
        paidAmountHome: Math.abs(paidAmountHomeRaw),
        sourcePlatform: 'INFOR_M3',
        sourceProgram: context.miProgram,
        sourceTransaction: context.transaction,
        cono: context.cono || null,
        divi: context.divi || null,
        sourceItemId,
      };
    })
    .filter((row): row is NonNullable<typeof row> => !!row && Number.isFinite(row.paidAmountHome));

  if (!rows.length) return 0;
  const deduped = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const key = `${row.companyId}|${row.sourceItemId}`;
    if (!deduped.has(key)) deduped.set(key, row);
  }
  const finalRows = Array.from(deduped.values());
  await retryOnDeadlock('aRPaymentFact.refresh', () =>
    prisma.aRPaymentFact.createMany({ data: finalRows, skipDuplicates: true })
  );
  return finalRows.length;
}

let customerOrderLineOrderDateColumnCache: boolean | null = null;
async function customerOrderLineSupportsOrderDateColumn(): Promise<boolean> {
  if (customerOrderLineOrderDateColumnCache !== null) return customerOrderLineOrderDateColumnCache;
  try {
    const result = await prisma.$queryRawUnsafe<Array<{ exists: boolean }>>(
      `SELECT EXISTS (
         SELECT 1
         FROM information_schema.columns
         WHERE table_name = 'CustomerOrderLineSnapshot'
           AND column_name = 'orderDate'
       ) AS exists`
    );
    customerOrderLineOrderDateColumnCache = Boolean(result?.[0]?.exists);
  } catch {
    customerOrderLineOrderDateColumnCache = false;
  }
  return customerOrderLineOrderDateColumnCache;
}

async function resetAndSeedCustomerOrderLineSnapshotFromPriorDay(params: {
  companyId: string;
  snapshotDate: Date;
  frequency: 'daily' | 'weekly' | 'monthly';
  supportsOrderDateColumn: boolean;
}): Promise<{ copied: number; priorSnapshotDate: Date | null }> {
  const dayStart = startOfUtcDay(params.snapshotDate);
  const lockKey = `customer_order_line_seed|${params.companyId}|${params.frequency}|${dayStart.toISOString()}`;
  const delegate = (prisma as any).customerOrderLineSnapshot;
  if (!delegate?.deleteMany || !delegate?.findFirst || !delegate?.findMany || !delegate?.createMany) {
    return { copied: 0, priorSnapshotDate: null };
  }

  return await retryOnDeadlock('customerOrderLineSnapshot.seed', () =>
    prisma.$transaction(
      async (tx) => {
        try {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
        } catch {
          // Best-effort on non-Postgres dev envs.
        }
        const txDelegate = (tx as any).customerOrderLineSnapshot;
        await txDelegate.deleteMany({ where: { companyId: params.companyId, frequency: params.frequency, snapshotDate: dayStart } });
        const prior = await txDelegate.findFirst({
          where: { companyId: params.companyId, frequency: params.frequency, snapshotDate: { lt: dayStart } },
          orderBy: [{ snapshotDate: 'desc' }],
          select: { snapshotDate: true },
        });
        if (!prior?.snapshotDate) return { copied: 0, priorSnapshotDate: null };

        let copied = 0;
        let cursorId: string | null = null;
        const take = 5000;
        while (true) {
          const batch = await txDelegate.findMany({
            where: { companyId: params.companyId, frequency: params.frequency, snapshotDate: prior.snapshotDate },
            ...(cursorId
              ? {
                  cursor: { id: cursorId },
                  skip: 1,
                }
              : {}),
            take,
            orderBy: [{ id: 'asc' }],
            select: {
              id: true,
              customerId: true,
              customerName: true,
              orderId: true,
              lineId: true,
              orderDate: true,
              itemId: true,
              itemName: true,
              sku: true,
              qtyOrdered: true,
              qtyInvoiced: true,
              unitPrice: true,
              contractValue: true,
              invoicedAmount: true,
              remainingAmount: true,
              unbilledAccrual: true,
              sourcePlatform: true,
              sourceProgram: true,
              sourceTransaction: true,
              cono: true,
              divi: true,
            },
          });
          if (batch.length === 0) break;
          cursorId = batch[batch.length - 1].id;
          const rowsToCreate = batch.map((row: any) => {
            const base = {
              id: randomUUID(),
              companyId: params.companyId,
              snapshotDate: dayStart,
              frequency: params.frequency,
              customerId: row.customerId,
              customerName: row.customerName,
              orderId: row.orderId,
              lineId: row.lineId,
              itemId: row.itemId,
              itemName: row.itemName,
              sku: row.sku,
              qtyOrdered: row.qtyOrdered,
              qtyInvoiced: row.qtyInvoiced,
              unitPrice: row.unitPrice,
              contractValue: row.contractValue,
              invoicedAmount: row.invoicedAmount,
              remainingAmount: row.remainingAmount,
              unbilledAccrual: row.unbilledAccrual,
              sourcePlatform: row.sourcePlatform,
              sourceProgram: row.sourceProgram,
              sourceTransaction: row.sourceTransaction,
              cono: row.cono,
              divi: row.divi,
            };
            if (params.supportsOrderDateColumn) {
              return { ...base, orderDate: row.orderDate };
            }
            return base;
          });
          await txDelegate.createMany({ data: rowsToCreate, skipDuplicates: true });
          copied += rowsToCreate.length;
          if (batch.length < take) break;
        }
        return { copied, priorSnapshotDate: prior.snapshotDate };
      },
      { maxWait: 10000, timeout: 120000 }
    )
  );
}

async function saveProductInvoiceLines(
  companyId: string,
  records: Record<string, unknown>[],
  context: { miProgram: string }
): Promise<number> {
  if (records.length === 0) return 0;
  await ensureProductRevenueTables();
  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { name: true } });
  const ownName = normalizeLegalEntityName(company?.name);
  const rows = records.flatMap((record, index) => {
    const invoiceNo = pickString(record, ['InvNum', 'invoiceNo', 'InvoiceNum', 'IVNO']);
    const invoiceDate = parseMaybeDate(pickString(record, ['InvDate', 'InvhdrInvDate', 'invoiceDate', 'IVDT', 'RecordDate']));
    const itemSku = pickString(record, ['Item', 'item', 'ITNO', 'sku', 'itemCode']);
    if (!invoiceNo || !invoiceDate || !itemSku) return [];
    if (isExcludedProductInvoice(companyId, invoiceNo)) return [];
    const customerName = pickString(record, ['DerCustName', 'CustName', 'CustaddrName', 'customerName']) || '';
    // Invoices the company bills to itself are internal transfers, not sales.
    if (ownName && normalizeLegalEntityName(customerName) === ownName) return [];
    const quantity = pickNumber(record, ['QtyInvoiced', 'qtyInvoiced', 'InvoicedQty']);
    const unitPrice = pickNumber(record, ['Price', 'price', 'UnitPrice']);
    // CSI invoice-line ExtPrice is the posted product amount, net of line discounts.
    const extPrice = pickNumber(record, ['ExtPrice', 'DerExtendedPrice', 'extPrice', 'LineAmount', 'lineAmount', 'Amount', 'amount']);
    const revenue = extPrice !== 0 ? extPrice : quantity * unitPrice;
    const invoiceLine = pickString(record, ['InvLine', 'invoiceLine']);
    // SLInvItemAlls RowPointer is the invoice header's, shared by every line.
    const sourceLineKey = invoiceLine
      ? `${invoiceNo}|${pickString(record, ['InvSeq', 'invoiceSequence']) || ''}|${invoiceLine}`
      : pickString(record, ['RowPointer', 'rowPointer', '_ItemId', 'itemId']) ||
        `${invoiceNo}|${pickString(record, ['InvSeq', 'invoiceSequence']) || ''}|${pickString(record, ['CoNum', 'orderId']) || ''}|${pickString(record, ['CoLine', 'lineNo']) || ''}|${itemSku}|${index}`;
    return [{
      id: randomUUID(),
      companyId,
      invoiceNo,
      invoiceSequence: pickString(record, ['InvSeq', 'invoiceSequence']) || '',
      orderId: pickString(record, ['CoNum', 'orderId']) || '',
      orderLineId: `${pickString(record, ['CoLine', 'lineNo']) || ''}-${pickString(record, ['CoRelease', 'releaseNo']) || ''}`,
      sourceLineKey,
      invoiceDate,
      customerId: pickString(record, ['CustNum', 'InvhdrCustNum', 'custNum', 'CustomerId']),
      customerName,
      customerPartNumber: pickString(record, ['CustItem', 'custItem', 'customerPn', 'customerPartNumber']) || '',
      itemSku,
      quantity,
      revenue,
      sourceProgram: context.miProgram,
    }];
  });
  return upsertProductInvoiceLineRows(rows);
}

type ProductInvoiceLineRow = {
  id: string;
  companyId: string;
  invoiceNo: string;
  invoiceSequence: string;
  orderId: string;
  orderLineId: string;
  sourceLineKey: string;
  invoiceDate: Date;
  customerId: string | null;
  customerName: string;
  customerPartNumber: string;
  itemSku: string;
  quantity: number;
  revenue: number;
  sourceProgram: string;
};

async function upsertProductInvoiceLineRows(rows: ProductInvoiceLineRow[]): Promise<number> {
  // Postgres rejects an upsert batch that touches the same conflict key twice.
  const uniqueRows = Array.from(
    new Map(
      rows.map((row) => [
        [row.invoiceNo, row.invoiceSequence, row.orderId, row.orderLineId, row.itemSku, row.sourceLineKey].join('\u0001'),
        row,
      ])
    ).values()
  );
  for (let start = 0; start < uniqueRows.length; start += 500) {
    const chunk = uniqueRows.slice(start, start + 500);
    const values = chunk.map((row) => Prisma.sql`(
      ${row.id}, ${row.companyId}, ${row.invoiceNo}, ${row.invoiceSequence}, ${row.orderId}, ${row.orderLineId},
      ${row.sourceLineKey}, ${row.invoiceDate}, ${row.customerId}, ${row.customerName}, ${row.customerPartNumber},
      ${row.itemSku}, ${row.quantity}, ${row.revenue}, ${row.sourceProgram}
    )`);
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO "ProductInvoiceLineFact" (
        "id","companyId","invoiceNo","invoiceSequence","orderId","orderLineId","sourceLineKey","invoiceDate",
        "customerId","customerName","customerPartNumber","itemSku","quantity","revenue","sourceProgram"
      ) VALUES ${Prisma.join(values)}
      ON CONFLICT ("companyId","invoiceNo","invoiceSequence","orderId","orderLineId","itemSku","sourceLineKey")
      DO UPDATE SET
        "invoiceDate" = EXCLUDED."invoiceDate", "customerId" = EXCLUDED."customerId",
        "customerName" = EXCLUDED."customerName", "customerPartNumber" = EXCLUDED."customerPartNumber",
        "quantity" = EXCLUDED."quantity", "revenue" = EXCLUDED."revenue",
        "updatedAt" = CURRENT_TIMESTAMP
    `);
  }
  return uniqueRows.length;
}

const INVOICE_ADJUSTMENT_SOURCE_PROGRAM = 'SLInvHdrs';

/**
 * CSI adjustment memos (BillType A, e.g. debit memos correcting a line's price)
 * are header-only, so no invoice line carries their amount. Only client-approved
 * memos count; each goes to its order's invoiced items, split by their invoiced
 * revenue and dated on the memo. Returns the memo dates touched, for snapshot
 * rebuilds.
 */
async function saveInvoiceAdjustmentLines(
  companyId: string,
  headerRecords: Record<string, unknown>[]
): Promise<{ saved: number; minDay: Date | null; maxDay: Date | null }> {
  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { name: true } });
  const ownName = normalizeLegalEntityName(company?.name);
  const memos = new Map<string, {
    invoiceNo: string;
    invoiceDate: Date;
    orderId: string;
    customerId: string | null;
    customerName: string;
    amount: number;
  }>();
  for (const record of headerRecords) {
    if (String(pickString(record, ['BillType', 'billType']) || '').toUpperCase() !== 'A') continue;
    const invoiceNo = pickString(record, ['InvNum', 'invoiceNo']);
    const invoiceDate = parseMaybeDate(pickString(record, ['InvDate', 'invoiceDate']));
    const orderId = pickString(record, ['CoNum', 'orderId']);
    const amount = pickNumber(record, ['Price', 'price']);
    if (!invoiceNo || !invoiceDate || !orderId || amount === 0) continue;
    if (!isApprovedInvoiceAdjustment(companyId, invoiceNo)) continue;
    const customerName = pickString(record, ['AddrName', 'CustName', 'customerName']) || '';
    if (ownName && normalizeLegalEntityName(customerName) === ownName) continue;
    memos.set(invoiceNo, {
      invoiceNo,
      invoiceDate,
      orderId,
      customerId: pickString(record, ['CustNum', 'custNum']),
      customerName,
      amount,
    });
  }
  if (memos.size === 0) return { saved: 0, minDay: null, maxDay: null };
  await ensureProductRevenueTables();

  const invoiceNos = Array.from(memos.keys());
  const itemizedRows = await prisma.$queryRaw<Array<{ invoiceNo: string }>>(Prisma.sql`
    SELECT DISTINCT "invoiceNo" FROM "ProductInvoiceLineFact"
    WHERE "companyId" = ${companyId} AND "invoiceNo" = ANY(${invoiceNos})
      AND "sourceProgram" <> ${INVOICE_ADJUSTMENT_SOURCE_PROGRAM}
  `);
  for (const row of itemizedRows) memos.delete(row.invoiceNo);
  if (memos.size === 0) return { saved: 0, minDay: null, maxDay: null };

  const orderIds = Array.from(new Set(Array.from(memos.values()).map((memo) => memo.orderId)));
  const orderItems = await prisma.$queryRaw<Array<{
    orderId: string;
    itemSku: string;
    customerPartNumber: string;
    revenue: number | null;
  }>>(Prisma.sql`
    SELECT "orderId", "itemSku", "customerPartNumber", SUM("revenue")::double precision AS revenue
    FROM "ProductInvoiceLineFact"
    WHERE "companyId" = ${companyId} AND "orderId" = ANY(${orderIds})
      AND "sourceProgram" <> ${INVOICE_ADJUSTMENT_SOURCE_PROGRAM}
    GROUP BY 1, 2, 3
  `);
  const itemsByOrder = new Map<string, typeof orderItems>();
  for (const row of orderItems) {
    const list = itemsByOrder.get(row.orderId) || [];
    list.push(row);
    itemsByOrder.set(row.orderId, list);
  }

  const rows: ProductInvoiceLineRow[] = [];
  for (const memo of memos.values()) {
    const orderLines = itemsByOrder.get(memo.orderId) || [];
    const productLines = orderLines.filter((item) => !isNonProductItem(companyId, item.itemSku));
    const items = productLines.length > 0 ? productLines : orderLines;
    if (items.length === 0) continue;
    const weights = items.map((item) => Math.max(0, Number(item.revenue || 0)));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    const shares = items.map((_, index) =>
      Math.round(memo.amount * (totalWeight > 0 ? weights[index] / totalWeight : 1 / items.length) * 100) / 100
    );
    const largest = shares.reduce((best, share, index) => (Math.abs(share) > Math.abs(shares[best]) ? index : best), 0);
    shares[largest] = Math.round((shares[largest] + memo.amount - shares.reduce((sum, share) => sum + share, 0)) * 100) / 100;
    items.forEach((item, index) => {
      rows.push({
        id: randomUUID(),
        companyId,
        invoiceNo: memo.invoiceNo,
        invoiceSequence: '',
        orderId: memo.orderId,
        orderLineId: '',
        sourceLineKey: `ADJ|${item.itemSku}|${item.customerPartNumber}`,
        invoiceDate: memo.invoiceDate,
        customerId: memo.customerId,
        customerName: memo.customerName,
        customerPartNumber: item.customerPartNumber,
        itemSku: item.itemSku,
        quantity: 0,
        revenue: shares[index],
        sourceProgram: INVOICE_ADJUSTMENT_SOURCE_PROGRAM,
      });
    });
  }

  // A memo's split follows the order's current items, so replace its prior rows.
  const allocatedInvoiceNos = Array.from(new Set(rows.map((row) => row.invoiceNo)));
  if (allocatedInvoiceNos.length === 0) return { saved: 0, minDay: null, maxDay: null };
  await prisma.$executeRaw(Prisma.sql`
    DELETE FROM "ProductInvoiceLineFact"
    WHERE "companyId" = ${companyId} AND "invoiceNo" = ANY(${allocatedInvoiceNos})
      AND "sourceProgram" = ${INVOICE_ADJUSTMENT_SOURCE_PROGRAM}
  `);
  const saved = await upsertProductInvoiceLineRows(rows);
  const days = rows.map((row) => row.invoiceDate.getTime());
  return { saved, minDay: new Date(Math.min(...days)), maxDay: new Date(Math.max(...days)) };
}

async function companyHasInvoiceLineFacts(companyId: string): Promise<boolean> {
  try {
    const rows = await prisma.$queryRaw<Array<{ found: number }>>(Prisma.sql`
      SELECT 1 AS found FROM "ProductInvoiceLineFact" WHERE "companyId" = ${companyId} LIMIT 1
    `);
    return rows.length > 0;
  } catch {
    return false;
  }
}

async function loadLatestItemMaster(companyId: string): Promise<Map<string, { unitCost: number; description: string }>> {
  const where = { companyId, platform: { in: ['INFOR_M3', 'INFOR_CSI'] }, miProgram: { in: ['SLItems', 'SLITEMS'] } };
  const latest = await (prisma as any).inforRawRecord.findFirst({
    where,
    orderBy: { businessDate: 'desc' },
    select: { businessDate: true },
  });
  const items = new Map<string, { unitCost: number; description: string }>();
  if (!latest?.businessDate) return items;
  const rows = await (prisma as any).inforRawRecord.findMany({
    where: { ...where, businessDate: latest.businessDate },
    select: { payload: true },
    take: 300000,
  });
  for (const row of rows as any[]) {
    const payload = asRawRecordPayload(row.payload);
    if (!payload) continue;
    const itemCode = String(pickString(payload, ['Item', 'item', 'ITNO']) || '').trim();
    if (!itemCode) continue;
    items.set(itemCode.toUpperCase(), {
      unitCost: pickNumber(payload, ['CurUCost', 'CurMatCost', 'CurMatlCost', 'AvgUCost']),
      description: String(pickString(payload, ['Description', 'description', 'ITDS']) || '').trim(),
    });
  }
  return items;
}

/**
 * Rewrites daily customer and product sales snapshots for [startDay, endDay]
 * from posted invoice lines, keyed by invoice date. Days without invoices end
 * up with no rows.
 */
export async function rebuildDailySalesSnapshotsFromInvoiceLines(
  companyId: string,
  startDay: Date,
  endDay: Date
): Promise<{ days: number; customerRows: number; productRows: number }> {
  const start = startOfUtcDay(startDay);
  const endExclusive = startOfUtcDay(endDay);
  endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
  const lines = await prisma.$queryRaw<Array<{
    invoiceDay: Date;
    invoiceNo: string;
    customerId: string | null;
    customerName: string | null;
    itemSku: string;
    quantity: number | null;
    revenue: number | null;
  }>>(Prisma.sql`
    SELECT date_trunc('day', "invoiceDate") AS "invoiceDay", "invoiceNo", "customerId", "customerName", "itemSku",
           "quantity"::double precision AS quantity, "revenue"::double precision AS revenue
    FROM "ProductInvoiceLineFact"
    WHERE "companyId" = ${companyId} AND "invoiceDate" >= ${start} AND "invoiceDate" < ${endExclusive}
  `);
  const itemMaster = await loadLatestItemMaster(companyId);

  const customerAgg = new Map<string, {
    snapshotDate: Date;
    customerId: string | null;
    customerName: string;
    revenue: number;
    cogs: number;
    invoices: Set<string>;
  }>();
  const productAgg = new Map<string, {
    snapshotDate: Date;
    sku: string;
    itemName: string;
    quantitySold: number;
    revenue: number;
    cogs: number;
  }>();
  const days = new Set<string>();
  for (const line of lines) {
    const snapshotDate = startOfUtcDay(new Date(line.invoiceDay));
    const dayKey = snapshotDate.toISOString().slice(0, 10);
    days.add(dayKey);
    const quantity = Number(line.quantity || 0);
    const revenue = Number(line.revenue || 0);
    const sku = String(line.itemSku || '').trim();
    const item = itemMaster.get(sku.toUpperCase());
    const cogs = quantity * (item?.unitCost ?? 0);
    const customerId = String(line.customerId || '').trim() || null;
    const customerName = String(line.customerName || '').trim() || customerId || 'Unknown Customer';

    const customerKey = `${dayKey}|${customerId || ''}|${customerName.toLowerCase()}`;
    const customer = customerAgg.get(customerKey) ?? {
      snapshotDate, customerId, customerName, revenue: 0, cogs: 0, invoices: new Set<string>(),
    };
    customer.revenue += revenue;
    customer.cogs += cogs;
    customer.invoices.add(String(line.invoiceNo || '').trim());
    customerAgg.set(customerKey, customer);

    const productKey = `${dayKey}|${sku.toUpperCase()}`;
    const product = productAgg.get(productKey) ?? {
      snapshotDate, sku, itemName: item?.description || sku, quantitySold: 0, revenue: 0, cogs: 0,
    };
    product.quantitySold += quantity;
    product.revenue += revenue;
    product.cogs += cogs;
    productAgg.set(productKey, product);
  }

  const customerRows = Array.from(customerAgg.values()).map((row) => ({
    companyId,
    snapshotDate: row.snapshotDate,
    frequency: 'daily',
    customerId: row.customerId,
    customerName: row.customerName,
    revenue: row.revenue,
    cogs: row.cogs,
    grossMargin: row.revenue - row.cogs,
    grossMarginPct: row.revenue !== 0 ? ((row.revenue - row.cogs) / row.revenue) * 100 : null,
    invoiceCount: row.invoices.size,
    avgInvoiceSize: row.invoices.size > 0 ? row.revenue / row.invoices.size : null,
  }));
  const productRows = Array.from(productAgg.values()).map((row) => ({
    companyId,
    snapshotDate: row.snapshotDate,
    frequency: 'daily',
    itemId: row.sku,
    itemName: row.itemName,
    sku: row.sku,
    quantitySold: row.quantitySold,
    revenue: row.revenue,
    cogs: row.cogs,
    grossMargin: row.revenue - row.cogs,
    grossMarginPct: row.revenue !== 0 ? ((row.revenue - row.cogs) / row.revenue) * 100 : null,
  }));

  const range = { gte: start, lt: endExclusive };
  await prisma.$transaction([
    prisma.customerSalesSnapshot.deleteMany({ where: { companyId, frequency: 'daily', snapshotDate: range } }),
    prisma.productSalesSnapshot.deleteMany({ where: { companyId, frequency: 'daily', snapshotDate: range } }),
    prisma.customerSalesSnapshot.createMany({ data: customerRows }),
    prisma.productSalesSnapshot.createMany({ data: productRows }),
  ]);
  return { days: days.size, customerRows: customerRows.length, productRows: productRows.length };
}

/**
 * Pulls posted invoice lines from CSI month by month for [startDay, endDay],
 * upserts them, then rebuilds the daily sales snapshots for the same range.
 */
export async function backfillInvoiceLinesFromCsi(options: {
  companyId: string;
  startDay: Date;
  endDay: Date;
  servicePrefix?: string;
  mongooseConfig?: string;
  site?: string;
  ido?: 'SLInvItemAlls' | 'SLInvItems';
}): Promise<{
  months: Array<{ month: string; fetched: number; saved: number }>;
  adjustments: { memos: number; saved: number };
  snapshots: { days: number; customerRows: number; productRows: number };
}> {
  const { companyId } = options;
  const ido = options.ido || 'SLInvItemAlls';
  const servicePrefix = options.servicePrefix || '/APR_PRD/CSI/IDORequestService';
  const dateField = ido === 'SLInvItemAlls' ? 'InvhdrInvDate' : 'InvDate';
  const defaultRow = DEFAULT_CSI_PROGRAM_ROWS.find((row) => row.miProgram.toUpperCase() === ido.toUpperCase());
  const properties = new URLSearchParams(String(defaultRow?.endpointPath || '').split('?')[1] || '').get('properties') || '*';
  const { credentials } = await getInforM3CredentialsWithOptionalEnvFallback(companyId, 'INFOR_CSI');
  if (!credentials) throw new Error('Infor CSI credentials are unavailable.');
  const headers: Record<string, string> = {};
  if (options.mongooseConfig) headers['X-Infor-MongooseConfig'] = options.mongooseConfig;
  if (options.site) headers['X-Infor-Site'] = options.site;

  const loadPages = async (
    loadIdo: string,
    params: Record<string, string>,
    label: string,
    onPage: (items: Record<string, unknown>[]) => Promise<void>
  ) => {
    let bookmark = '';
    for (let page = 0; page < 500; page += 1) {
      const query = new URLSearchParams({ ...params, recordCap: '1000' });
      if (bookmark) query.set('bookmark', bookmark);
      const result = await callInforIonApi(credentials, `${servicePrefix}/ido/load/${loadIdo}?${query.toString()}`, {
        timeoutMs: 90_000,
        headers,
        meta: { programId: loadIdo, sourcePath: 'invoice-line-backfill' },
      });
      if (!isTransportAndPayloadSuccess(result)) {
        throw new Error(`${loadIdo} ${label}: ${extractResponseMessage(result.body) || `HTTP ${result.status}`}`);
      }
      const body = result.body as Record<string, unknown>;
      const items = Array.isArray(body.Items) ? (body.Items as Record<string, unknown>[]) : [];
      await onPage(items);
      const paging = extractPagingState(result.body);
      if (!paging.moreRowsExist || !paging.bookmark || items.length === 0) break;
      bookmark = paging.bookmark;
    }
  };

  const months: Array<{ month: string; fetched: number; saved: number }> = [];
  const adjustmentHeaders: Record<string, unknown>[] = [];
  const cursor = new Date(Date.UTC(options.startDay.getUTCFullYear(), options.startDay.getUTCMonth(), 1));
  const lastDay = startOfUtcDay(options.endDay);
  while (cursor <= lastDay) {
    const monthStart = new Date(Math.max(cursor.getTime(), startOfUtcDay(options.startDay).getTime()));
    const nextMonth = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1));
    const monthEnd = new Date(Math.min(nextMonth.getTime() - 86_400_000, lastDay.getTime()));
    const monthWindow = { startDate: monthStart, endDate: monthEnd, mode: 'backfill' as const };
    const label = monthStart.toISOString().slice(0, 7);
    let fetched = 0;
    let saved = 0;
    await loadPages(
      ido,
      { properties, filter: buildSlInvHdrsWindowFilter(monthWindow, dateField) || '', orderby: `${dateField} asc` },
      label,
      async (items) => {
        fetched += items.length;
        saved += await saveProductInvoiceLines(companyId, items, { miProgram: ido });
      }
    );
    await loadPages(
      'SLInvHdrs',
      {
        properties: 'InvNum,InvDate,CustNum,AddrName,CoNum,BillType,Price',
        filter: `(${buildSlInvHdrsWindowFilter(monthWindow, 'InvDate')} and BillType = 'A')`,
        orderby: 'InvDate asc',
      },
      label,
      async (items) => {
        adjustmentHeaders.push(...items);
      }
    );
    months.push({ month: label, fetched, saved });
    cursor.setTime(nextMonth.getTime());
  }
  // Memos split across their order's items, so they load after every month's lines.
  const adjustmentResult = await saveInvoiceAdjustmentLines(companyId, adjustmentHeaders);
  const snapshots = await rebuildDailySalesSnapshotsFromInvoiceLines(companyId, options.startDay, options.endDay);
  return { months, adjustments: { memos: adjustmentHeaders.length, saved: adjustmentResult.saved }, snapshots };
}

async function rebuildSalesSnapshotsForInvoiceRecords(companyId: string, records: Record<string, unknown>[]): Promise<void> {
  let minDay: Date | null = null;
  let maxDay: Date | null = null;
  for (const record of records) {
    const invoiceDate = parseMaybeDate(pickString(record, ['InvDate', 'InvhdrInvDate', 'invoiceDate', 'IVDT']));
    if (!invoiceDate) continue;
    if (!minDay || invoiceDate < minDay) minDay = invoiceDate;
    if (!maxDay || invoiceDate > maxDay) maxDay = invoiceDate;
  }
  if (minDay && maxDay) await rebuildDailySalesSnapshotsFromInvoiceLines(companyId, minDay, maxDay);
}

function normalizeLegalEntityName(value: string | null | undefined): string {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(inc|incorporated|llc|ltd|limited|corp|corporation|co|company)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function saveCustomerOrderLines(
  companyId: string,
  snapshotDate: Date,
  frequency: 'daily' | 'weekly' | 'monthly',
  records: Record<string, unknown>[],
  context: {
    miProgram: string;
    transaction: string;
    cono?: string;
    divi?: string;
    resetSnapshot?: boolean;
    incrementalNoFullPulls?: boolean;
    orderCustomerLookup?: Map<string, { customerId: string | null; customerName: string; orderDate: Date | null }>;
  }
): Promise<{
  persisted: number;
  debug: {
    rawRowsReceived: number;
    parsedRows: number;
    rowsWithOrderNumber: number;
    rowsWithLineNumber: number;
    rowsWithCustomerId: number;
    headerJoinAttempts: number;
    headerJoinSuccesses: number;
    headerJoinFailures: number;
    rowsAfterValidation: number;
    rowsAfterDedupe: number;
    rowsAttemptedPersist: number;
    rowsPersisted: number;
    rowsSkipped: number;
    skipReasons: Record<string, number>;
  };
}> {
  const debug = {
    rawRowsReceived: records.length,
    parsedRows: 0,
    rowsWithOrderNumber: 0,
    rowsWithLineNumber: 0,
    rowsWithCustomerId: 0,
    headerJoinAttempts: 0,
    headerJoinSuccesses: 0,
    headerJoinFailures: 0,
    rowsAfterValidation: 0,
    rowsAfterDedupe: 0,
    rowsAttemptedPersist: 0,
    rowsPersisted: 0,
    rowsSkipped: 0,
    skipReasons: {} as Record<string, number>,
  };
  const skip = (reason: string) => {
    debug.rowsSkipped += 1;
    debug.skipReasons[reason] = (debug.skipReasons[reason] || 0) + 1;
  };
  const delegate = (prisma as any).customerOrderLineSnapshot;
  if (!delegate?.deleteMany || !delegate?.createMany) {
    skip('missing_delegate');
    return { persisted: 0, debug };
  }

  await ensureCustomerOrderLineFilledTables();
  const supportsOrderDateColumn = await customerOrderLineSupportsOrderDateColumn();
  const incrementalNoFullPulls = context.incrementalNoFullPulls === true;
  if (context.resetSnapshot) {
    if (incrementalNoFullPulls) {
      await resetAndSeedCustomerOrderLineSnapshotFromPriorDay({
        companyId,
        snapshotDate,
        frequency,
        supportsOrderDateColumn,
      });
    } else {
      await delegate.deleteMany({ where: { companyId, frequency, snapshotDate } });
    }
  }

  const parsedRows: Array<{
    companyId: string;
    snapshotDate: Date;
    frequency: 'daily' | 'weekly' | 'monthly';
    customerId: string | null;
    customerName: string;
    orderId: string;
    lineId: string;
    orderDate: Date | null;
    itemId: string | null;
    itemName: string | null;
    sku: string | null;
    customerPn: string | null;
    lineStat: string | null;
    qtyOrdered: number;
    qtyShipped: number;
    qtyInvoiced: number;
    unitPrice: number;
    contractValue: number;
    invoicedAmount: number;
    remainingAmount: number;
    unbilledAccrual: number;
    sourcePlatform: string;
    sourceProgram: string;
    sourceTransaction: string;
    cono: string | null;
    divi: string | null;
  }> = [];
  const closedRows: FilledOrderLineInput[] = [];

  // CSI SLCoitems.Stat: F=Filled, C=Complete/closed. Remaining qty 0 is also filled.
  const CLOSED_ORDER_LINE_STATUSES = new Set(['C', 'F']);
  for (let idx = 0; idx < records.length; idx += 1) {
    const record = records[idx];
      const lineStat = String(pickString(record, ['Stat', 'STAT', 'stat', 'Status', 'status']) || '').trim().toUpperCase();
      const isClosedLine = CLOSED_ORDER_LINE_STATUSES.has(lineStat);
      const customerComposite = pickString(record, ['DerCustNoName', 'customerComposite', 'CustNumName']);
      const orderIdRaw =
        pickString(record, ['CoNum', 'CONUM', 'coNum', 'orderNo', 'orderNumber', 'OrderNum', 'contractId', 'projectId']) || `ORDER-${idx + 1}`;
      const orderId = normalizeOrderJoinKey(String(orderIdRaw || ''));
      if (!orderId) {
        skip('missing_order_number');
        continue;
      }
      debug.rowsWithOrderNumber += 1;
      const orderLookup = context.orderCustomerLookup?.get(orderId);
      if (context.orderCustomerLookup) {
        debug.headerJoinAttempts += 1;
        if (orderLookup) debug.headerJoinSuccesses += 1;
        else debug.headerJoinFailures += 1;
      }
      const customerName =
        orderLookup?.customerName ||
        pickCustomerDisplayName(record) ||
        pickString(record, ['BillToName', 'CustName', 'DerCustName', ...CUSTOMER_NAME_KEYS]) ||
        null;
      if (!customerName || /^unknown\s+customer/i.test(customerName)) {
        skip('missing_customer_name');
        continue;
      }
      const customerId =
        orderLookup?.customerId ||
        pickString(record, ['CustNum', 'custNum', 'CoCustNum', 'CustNo', ...CUSTOMER_ID_KEYS]) ||
        parseCustomerIdFromComposite(customerComposite);
      const orderDate = orderLookup?.orderDate || firstRecordDate(record, ['OrderDate', 'orderDate']);
      const coLine = pickString(record, ['CoLine', 'COLINE', 'lineNo', 'lineNum', 'line', 'Seq']) || '1';
      const coRelease = pickString(record, ['CoRelease', 'CORELEASE', 'release', 'releaseNo']) || '0';
      const lineId = `${String(coLine).trim()}-${String(coRelease).trim()}`;
      if (!lineId) {
        skip('missing_line_number');
        continue;
      }
      debug.rowsWithLineNumber += 1;
      if (customerId) debug.rowsWithCustomerId += 1;
      const itemId = pickString(record, ['itemId', 'ITNO', 'Item', 'itemCode', 'sku']) || null;
      const itemName = pickString(record, ['itemName', 'ITDS', 'Description', 'name']) || null;
      const sku = pickString(record, ['sku', 'itemCode', 'ITNO', 'Item']) || null;
      const customerPn =
        pickString(record, ['CustItem', 'custItem', 'CUSTITEM', 'customerPn', 'customerPartNumber', 'CustomerItem']) || null;
      const qtyOrdered = pickNumber(record, ['QtyOrdered', 'qtyOrdered', 'orderedQty', 'QtyOrder', 'OrderQty', 'qty', 'QTY']);
      const qtyInvoiced = pickNumber(record, ['QtyInvoiced', 'qtyInvoiced', 'invoicedQty']);
      const qtyShipped = pickNumber(record, ['QtyShipped', 'qtyShipped', 'shippedQty']);
      const unitPrice = pickNumber(record, ['Price', 'price', 'Upri', 'unitPrice', 'UnitPrice', 'UnitCost']);
      const explicitLineAmount = pickNumber(record, ['Amount', 'amount', 'ExtPrice', 'extPrice', 'LineAmount', 'lineAmount']);
      const hasInvoiceRef = Boolean(
        pickString(record, ['InvNum', 'invoiceNo', 'invoiceNumber', 'DerInvNum', 'IVNO'])
      );
      // Contract total follows CSI order-line rule:
      // Prefer explicit line amount when present; fallback to QtyOrdered * Price.
      const contractValue = explicitLineAmount !== 0 ? explicitLineAmount : qtyOrdered * unitPrice;
      const explicitInvoiced = pickNumber(record, ['InvoicedAmount', 'invoicedAmount', 'AmtInvoiced']);
      const invoicedByQty = Math.max(qtyInvoiced, 0) * unitPrice;
      const revenueByShipment = Math.max(qtyShipped, 0) * unitPrice;
      // Priority:
      // 1) explicit invoiced amount from source
      // 2) QtyInvoiced * Price
      // 3) explicit line amount (Amount/ExtPrice)
      // 4) QtyShipped * Price as operational revenue proxy when invoice fields are sparse
      const invoicedAmount =
        explicitInvoiced !== 0
          ? explicitInvoiced
          : invoicedByQty > 0
            ? invoicedByQty
            : explicitLineAmount > 0
            ? explicitLineAmount
            : hasInvoiceRef && explicitLineAmount > 0
              ? explicitLineAmount
              : revenueByShipment > 0
                ? revenueByShipment
                : 0;
      const explicitRemainingOpt = pickNumberIfPresent(record, [
        'RemainingAmount',
        'remainingAmount',
        'BacklogAmount',
        'backlogAmount',
      ]);
      let remainingAmount =
        explicitRemainingOpt !== undefined
          ? Math.max(explicitRemainingOpt, 0)
          : Math.max(contractValue - Math.max(invoicedAmount, 0), 0);
      // If the line is quantity-complete, backlog should not persist when invoice/amount fields lag.
      if (qtyOrdered > 0 && qtyInvoiced + 1e-4 >= qtyOrdered) {
        remainingAmount = 0;
      }
      const explicitUnbilled = pickNumber(record, ['UnbilledAccrual', 'unbilledAccrual', 'accruedRevenueUnbilled', 'wipUnbilled']);
      const earnedRevenueSource = pickNumber(record, ['EarnedRevenue', 'earnedRevenue', 'wipEarned']);
      const earnedRevenue = earnedRevenueSource !== 0 ? earnedRevenueSource : Math.max(qtyShipped, 0) * unitPrice;
      const unbilledAccrual = explicitUnbilled !== 0 ? explicitUnbilled : Math.max(earnedRevenue - invoicedAmount, 0);
      const row = {
        companyId,
        snapshotDate,
        frequency,
        customerId: customerId || null,
        customerName,
        orderId,
        lineId,
        orderDate: orderDate || null,
        itemId,
        itemName,
        sku,
        customerPn,
        lineStat: lineStat || null,
        qtyOrdered,
        qtyShipped: Math.max(qtyShipped, 0),
        qtyInvoiced: Math.max(qtyInvoiced, 0),
        unitPrice,
        contractValue: Math.max(contractValue, 0),
        invoicedAmount: Math.max(invoicedAmount, 0),
        remainingAmount: Math.max(remainingAmount, 0),
        unbilledAccrual: Math.max(unbilledAccrual, 0),
        sourcePlatform: 'INFOR_M3',
        sourceProgram: context.miProgram,
        sourceTransaction: context.transaction,
        cono: context.cono || null,
        divi: context.divi || null,
      };
      debug.parsedRows += 1;
      const hasAmounts =
        Number(row.contractValue) > 0 ||
        Number(row.invoicedAmount) > 0 ||
        Number(row.remainingAmount) > 0 ||
        Number(row.unbilledAccrual) > 0;
      if (!hasAmounts && !(isClosedLine && Number(row.qtyOrdered || 0) > 0) && !(Number(row.qtyOrdered || 0) > 0 && Math.max(Number(row.qtyOrdered || 0) - Math.max(Number(row.qtyShipped || 0), 0), 0) <= 1e-6)) {
        skip('no_financial_amounts');
        continue;
      }
      const hasIdentity = String(row.customerName || '').trim().length > 0 && String(row.orderId || '').trim().length > 0;
      if (!hasIdentity) {
        skip('missing_identity');
        continue;
      }
      const remainingShipQty = Math.max(Number(row.qtyOrdered || 0) - Math.max(Number(row.qtyShipped || 0), 0), 0);
      const isFilledByQty = Number(row.qtyOrdered || 0) > 0 && remainingShipQty <= 1e-6;
      if (isClosedLine || isFilledByQty) {
        skip('closed_or_filled');
        closedRows.push({
          companyId: row.companyId,
          customerId: row.customerId,
          customerName: row.customerName,
          orderId: row.orderId,
          lineId: row.lineId,
          orderDate: row.orderDate,
          filledAsOf: snapshotDate,
          itemId: row.itemId,
          itemName: row.itemName,
          sku: row.sku,
          customerPn: row.customerPn,
          lineStat,
          qtyOrdered: row.qtyOrdered,
          qtyShipped: row.qtyShipped,
          qtyInvoiced: row.qtyInvoiced,
          unitPrice: row.unitPrice,
          contractValue: row.contractValue,
          invoicedAmount: row.invoicedAmount,
          remainingAmount: row.remainingAmount,
          unbilledAccrual: row.unbilledAccrual,
          sourcePlatform: row.sourcePlatform,
          sourceProgram: row.sourceProgram,
          sourceTransaction: row.sourceTransaction,
          cono: row.cono,
          divi: row.divi,
        });
        continue;
      }
      parsedRows.push(row);
  }
  const rows = parsedRows;
  debug.rowsAfterValidation = rows.length;

  const captureFilled = async () => {
    try {
      await captureFilledOrderLines({
        companyId,
        snapshotDate,
        closedLines: closedRows,
      });
    } catch (error) {
      console.error('[customer-order-filled] capture failed', error);
    }
  };

  if (!rows.length) {
    await captureFilled();
    return { persisted: 0, debug };
  }
  const deduped = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const key = `${row.companyId}|${row.frequency}|${row.snapshotDate.toISOString()}|${row.orderId}|${row.lineId}|${row.customerName}`;
    if (!deduped.has(key)) {
      deduped.set(key, { ...row });
      continue;
    }
    const acc = deduped.get(key)!;
    acc.qtyOrdered = Number(acc.qtyOrdered || 0) + Number(row.qtyOrdered || 0);
    acc.qtyShipped = Number(acc.qtyShipped || 0) + Number(row.qtyShipped || 0);
    acc.qtyInvoiced = Number(acc.qtyInvoiced || 0) + Number(row.qtyInvoiced || 0);
    acc.contractValue = Number(acc.contractValue || 0) + Number(row.contractValue || 0);
    acc.invoicedAmount = Number(acc.invoicedAmount || 0) + Number(row.invoicedAmount || 0);
    acc.remainingAmount = Number(acc.remainingAmount || 0) + Number(row.remainingAmount || 0);
    acc.unbilledAccrual = Number(acc.unbilledAccrual || 0) + Number(row.unbilledAccrual || 0);
    if (!acc.customerId && row.customerId) acc.customerId = row.customerId;
    if (!acc.orderDate && row.orderDate) acc.orderDate = row.orderDate;
    if (!acc.itemId && row.itemId) acc.itemId = row.itemId;
    if (!acc.itemName && row.itemName) acc.itemName = row.itemName;
    if (!acc.sku && row.sku) acc.sku = row.sku;
    if (!acc.customerPn && row.customerPn) acc.customerPn = row.customerPn;
    if (!acc.lineStat && row.lineStat) acc.lineStat = row.lineStat;
  }
  const finalRows = Array.from(deduped.values());
  debug.rowsAfterDedupe = finalRows.length;
  debug.rowsAttemptedPersist = finalRows.length;
  // NOTE: avoid per-row updateMany loops here. On large SLCoitems pulls this causes
  // long-running chunks and apparent sync stalls. New rows are inserted with orderDate
  // via createMany below; null-date historical backfill should be handled separately.
  const dataToPersist = supportsOrderDateColumn
    ? finalRows
    : finalRows.map(({ orderDate: _orderDate, ...rest }) => rest);
  if (incrementalNoFullPulls && finalRows.length > 0) {
    const deleteChunkSize = 250;
    for (let i = 0; i < finalRows.length; i += deleteChunkSize) {
      const chunk = finalRows.slice(i, i + deleteChunkSize);
      const values = chunk.map((row) => Prisma.sql`(${row.orderId}, ${row.lineId}, ${row.customerName})`);
      await prisma.$executeRaw(Prisma.sql`
        WITH keys("orderId","lineId","customerName") AS (VALUES ${Prisma.join(values)})
        DELETE FROM "CustomerOrderLineSnapshot" s
        USING keys
        WHERE s."companyId" = ${companyId}
          AND s."frequency" = ${frequency}
          AND s."snapshotDate" = ${snapshotDate}
          AND s."orderId" = keys."orderId"
          AND s."lineId" = keys."lineId"
          AND s."customerName" = keys."customerName"
      `);
    }
  }
  const batch = await delegate.createMany({ data: dataToPersist, skipDuplicates: true });
  debug.rowsPersisted = Number(batch?.count || 0);
  const identityRows = finalRows.filter((row) => row.orderId && row.lineId && row.customerName);
  for (let i = 0; i < identityRows.length; i += 250) {
    const chunk = identityRows.slice(i, i + 250);
    const values = chunk.map((row) =>
      Prisma.sql`(${row.orderId}, ${row.lineId}, ${row.customerName}, ${row.customerPn}, ${Number(row.qtyShipped || 0)}, ${row.lineStat || null})`
    );
    await prisma.$executeRaw(Prisma.sql`
      WITH src("orderId","lineId","customerName","customerPn","qtyShipped","lineStat") AS (VALUES ${Prisma.join(values)})
      UPDATE "CustomerOrderLineSnapshot" s
      SET
        "customerPn" = COALESCE(NULLIF(TRIM(COALESCE(src."customerPn", '')), ''), s."customerPn"),
        "qtyShipped" = src."qtyShipped",
        "lineStat" = COALESCE(NULLIF(TRIM(COALESCE(src."lineStat", '')), ''), s."lineStat")
      FROM src
      WHERE s."companyId" = ${companyId}
        AND s."frequency" = ${frequency}
        AND s."snapshotDate" = ${snapshotDate}
        AND s."orderId" = src."orderId"
        AND s."lineId" = src."lineId"
        AND s."customerName" = src."customerName"
    `);
  }
  await captureFilled();
  return { persisted: debug.rowsPersisted || finalRows.length, debug };
}

async function enrichCustomerOrderLineItemsFromRaw(options: {
  companyId: string;
  snapshotDate: Date;
  frequency: 'daily' | 'weekly' | 'monthly';
  syncRunId: string;
}): Promise<number> {
  const delegate = (prisma as any).customerOrderLineSnapshot;
  if (!delegate?.findMany || !delegate?.updateMany) return 0;
  const { companyId, snapshotDate, frequency, syncRunId } = options;
  const dayStart = startOfUtcDay(snapshotDate);
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000 - 1);

  const rawRows = await (prisma as any).inforRawRecord.findMany({
    where: {
      companyId,
      platform: { in: ['INFOR_M3', 'INFOR_CSI'] },
      businessDate: dayStart,
      miProgram: { in: ['SLCOITEMS', 'SLCoitems'] },
    },
    select: { payload: true },
    take: 300000,
  });

  const normalizeToken = (value: unknown): string => {
    const raw = String(value ?? '').trim();
    if (!raw) return '';
    const num = Number(raw);
    if (Number.isFinite(num)) return String(num);
    return raw.toUpperCase();
  };
  const parseLineId = (value: unknown): { line: string; release: string } => {
    const raw = String(value ?? '').trim();
    if (!raw) return { line: '0', release: '0' };
    const [linePart, releasePart] = raw.split('-');
    return {
      line: normalizeToken(linePart || '0') || '0',
      release: normalizeToken(releasePart || '0') || '0',
    };
  };
  const buildKey = (orderIdRaw: unknown, lineRaw: unknown, releaseRaw: unknown): string => {
    const orderId = normalizeToken(orderIdRaw);
    const line = normalizeToken(lineRaw) || '0';
    const release = normalizeToken(releaseRaw) || '0';
    return `${orderId}|${line}-${release}`;
  };

  const itemByOrderLine = new Map<string, { itemCode: string; itemName: string | null }>();
  for (const row of rawRows as any[]) {
    const payload =
      row?.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
        ? (row.payload as Record<string, unknown>)
        : null;
    if (!payload) continue;
    const orderId = payload['CoNum'] ?? payload['CONUM'] ?? payload['coNum'] ?? '';
    const coLine = payload['CoLine'] ?? payload['COLINE'] ?? payload['coLine'] ?? '0';
    const coRelease = payload['CoRelease'] ?? payload['CORELEASE'] ?? payload['coRelease'] ?? '0';
    const itemCode = String(payload['Item'] ?? payload['ITNO'] ?? '').trim();
    const itemNameRaw = String(payload['ITDS'] ?? payload['Description'] ?? '').trim();
    if (!itemCode && !itemNameRaw) continue;
    const key = buildKey(orderId, coLine, coRelease);
    if (!key || itemByOrderLine.has(key)) continue;
    itemByOrderLine.set(key, {
      itemCode: itemCode || '',
      itemName: itemNameRaw || null,
    });
  }

  if (itemByOrderLine.size === 0) return 0;

  const snapshotRows = await delegate.findMany({
    where: {
      companyId,
      frequency,
      snapshotDate: { gte: dayStart, lte: dayEnd },
      OR: [{ itemId: null }, { sku: null }, { itemName: null }],
    },
    select: {
      id: true,
      orderId: true,
      lineId: true,
      itemId: true,
      itemName: true,
      sku: true,
    },
    take: 300000,
  });

  let updated = 0;
  for (const row of snapshotRows as any[]) {
    const parsed = parseLineId(row?.lineId);
    const key = buildKey(row?.orderId, parsed.line, parsed.release);
    const mapped = itemByOrderLine.get(key);
    if (!mapped) continue;
    const nextItemId = String(row?.itemId || '').trim() || mapped.itemCode || null;
    const nextSku = String(row?.sku || '').trim() || mapped.itemCode || null;
    const nextItemName = String(row?.itemName || '').trim() || mapped.itemName || null;
    const changed =
      String(nextItemId || '') !== String(row?.itemId || '') ||
      String(nextSku || '') !== String(row?.sku || '') ||
      String(nextItemName || '') !== String(row?.itemName || '');
    if (!changed) continue;
    await delegate.updateMany({
      where: { id: row.id },
      data: {
        itemId: nextItemId,
        sku: nextSku,
        itemName: nextItemName,
      },
    });
    updated += 1;
  }
  return updated;
}

async function saveSalesInvoiceHeaders(
  companyId: string,
  snapshotDate: Date,
  frequency: 'daily' | 'weekly' | 'monthly',
  records: Record<string, unknown>[],
  context: {
    miProgram: string;
    transaction: string;
    cono?: string;
    divi?: string;
    resetSnapshot?: boolean;
  }
): Promise<number> {
  const delegate = (prisma as any).salesInvoiceHeaderSnapshot;
  if (!delegate?.createMany || !delegate?.deleteMany) return 0;

  if (context.resetSnapshot) {
    await delegate.deleteMany({ where: { companyId, frequency, snapshotDate } });
  }

  const parsedRows = records
    .map((record) => {
      const orderId = normalizeOrderJoinKey(
        pickString(record, ['CoNum', 'CONUM', 'coNum', 'orderNo', 'orderNumber', 'OrderNum'])
      );
      const invoiceNo = normalizeInvoiceKeyForOrigin(
        pickString(record, ['InvNum', 'invoiceNo', 'invoiceNumber', 'DerInvNum', 'IVNO'])
      );
      if (!orderId || !invoiceNo) return null;
      return {
        companyId,
        snapshotDate,
        frequency,
        orderId,
        invoiceNo,
        customerId: pickString(record, ['CustNum', 'custNum', 'CustNo', ...CUSTOMER_ID_KEYS]) || null,
        customerName: pickCustomerDisplayName(record) || pickString(record, ['CustName', 'DerCustName', ...CUSTOMER_NAME_KEYS]) || null,
        invoiceDate: parseMaybeDate(pickString(record, ['InvDate', 'invoiceDate', 'IVDT', 'RecordDate', 'date'])),
        sourcePlatform: 'INFOR_M3',
        sourceProgram: context.miProgram,
        sourceTransaction: context.transaction,
        cono: context.cono || null,
        divi: context.divi || null,
      };
    })
    .filter((row): row is NonNullable<typeof row> => Boolean(row));

  if (!parsedRows.length) return 0;
  await delegate.createMany({ data: parsedRows, skipDuplicates: true });
  return parsedRows.length;
}

// Standard 5-bucket aging scheme (AP + AR):
//   Days Past Due  | Bucket
//   < 0            | Current   (still within terms)
//   0 - 30         | 1-30      (early-stage delinquency)
//   31 - 60        | 31-60
//   61 - 90        | 61-90
//   > 90           | 90+
// Days past due = asOfDate - dueDate. If dueDate is missing we fall back to
// invoiceDate so we don't hide bills/invoices entirely; truly missing dates
// land in 90+ as worst-case so they surface for cleanup.
function buildAgingBucketFromDueDate(
  dueDate: Date | null,
  invoiceDate: Date | null,
  asOfDate: Date
): { daysOutstanding: number | null; agingBucket: 'Current' | '1-30' | '31-60' | '61-90' | '90+' } {
  const baseline = dueDate ? startOfUtcDay(dueDate) : invoiceDate ? startOfUtcDay(invoiceDate) : null;
  if (!baseline) return { daysOutstanding: null, agingBucket: '90+' };
  const days = Math.floor((startOfUtcDay(asOfDate).getTime() - baseline.getTime()) / (24 * 60 * 60 * 1000));
  if (days < 0) return { daysOutstanding: days, agingBucket: 'Current' };
  if (days <= 30) return { daysOutstanding: days, agingBucket: '1-30' };
  if (days <= 60) return { daysOutstanding: days, agingBucket: '31-60' };
  if (days <= 90) return { daysOutstanding: days, agingBucket: '61-90' };
  return { daysOutstanding: days, agingBucket: '90+' };
}

const normalizeInvoiceKeyForOrigin = (value: string | null | undefined): string =>
  String(value || '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '');

let arInvoiceDetailSourceColumnsSupportedCache: boolean | null = null;
async function arInvoiceDetailSupportsSourceColumns(): Promise<boolean> {
  if (arInvoiceDetailSourceColumnsSupportedCache !== null) return arInvoiceDetailSourceColumnsSupportedCache;
  try {
    const rows = await prisma.$queryRaw<Array<{ column_name: string }>>`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_name = 'ARInvoiceDetail'
        AND column_name IN ('sourceClass', 'sourceSystem', 'sourceDocId', 'sourceMatchConfidence', 'sourceMatchedBy')
    `;
    const names = new Set(rows.map((row) => String(row.column_name || '').trim()));
    arInvoiceDetailSourceColumnsSupportedCache =
      names.has('sourceClass') &&
      names.has('sourceSystem') &&
      names.has('sourceDocId') &&
      names.has('sourceMatchConfidence') &&
      names.has('sourceMatchedBy');
  } catch {
    arInvoiceDetailSourceColumnsSupportedCache = false;
  }
  return arInvoiceDetailSourceColumnsSupportedCache;
}

async function upsertArInvoiceOriginMapFromOrderLines(
  companyId: string,
  snapshotDate: Date,
  frequency: 'daily' | 'weekly' | 'monthly',
  invoiceRows: Array<{ invoiceId: string; customerId: string | null; invoiceAmount: number; remainingBalance: number }>
): Promise<void> {
  const originMapDelegate = (prisma as any).aRInvoiceOriginMap;
  const orderLineDelegate = (prisma as any).customerOrderLineSnapshot;
  const invoiceHeaderDelegate = (prisma as any).salesInvoiceHeaderSnapshot;
  if (
    !originMapDelegate?.createMany ||
    !orderLineDelegate?.findFirst ||
    !orderLineDelegate?.findMany ||
    !invoiceHeaderDelegate?.findFirst ||
    !invoiceHeaderDelegate?.findMany
  ) {
    return;
  }

  const openInvoiceKeys = new Set<string>();
  for (const row of invoiceRows) {
    const invoiceNo = normalizeInvoiceKeyForOrigin(row.invoiceId);
    if (!invoiceNo) continue;
    openInvoiceKeys.add(`${String(row.customerId || '').trim()}|${invoiceNo}`);
  }
  if (openInvoiceKeys.size === 0) return;

  const latestOrderSnapshot = await orderLineDelegate.findFirst({
    where: {
      companyId,
      frequency,
      snapshotDate: { lte: snapshotDate },
    },
    orderBy: [{ snapshotDate: 'desc' }],
    select: { snapshotDate: true },
  });
  if (!latestOrderSnapshot?.snapshotDate) return;

  const orderRows = await orderLineDelegate.findMany({
    where: {
      companyId,
      frequency,
      snapshotDate: latestOrderSnapshot.snapshotDate,
    },
    select: {
      customerId: true,
      orderId: true,
    },
    take: 100000,
  });
  const contractOrderKeys = new Set<string>();
  for (const row of orderRows as any[]) {
    const orderId = normalizeOrderJoinKey(String(row.orderId || ''));
    if (!orderId) continue;
    const customerId = String(row.customerId || '').trim();
    contractOrderKeys.add(`${customerId}|${orderId}`);
  }
  if (contractOrderKeys.size === 0) return;

  const latestInvoiceHeaderSnapshot = await invoiceHeaderDelegate.findFirst({
    where: {
      companyId,
      frequency,
      snapshotDate: { lte: snapshotDate },
    },
    orderBy: [{ snapshotDate: 'desc' }],
    select: { snapshotDate: true },
  });
  if (!latestInvoiceHeaderSnapshot?.snapshotDate) return;

  const invoiceHeaderRows = await invoiceHeaderDelegate.findMany({
    where: {
      companyId,
      frequency,
      snapshotDate: latestInvoiceHeaderSnapshot.snapshotDate,
    },
    select: {
      customerId: true,
      orderId: true,
      invoiceNo: true,
    },
    take: 100000,
  });

  const now = new Date();
  const rowsToCreate = new Map<string, Record<string, unknown>>();
  for (const row of invoiceHeaderRows as any[]) {
    const orderId = normalizeOrderJoinKey(String(row.orderId || ''));
    if (!orderId) continue;
    const invoiceNoNormalized = normalizeInvoiceKeyForOrigin(row.invoiceNo);
    if (!invoiceNoNormalized) continue;
    const customerId = String(row.customerId || '').trim() || null;
    const contractOrderKey = `${customerId || ''}|${orderId}`;
    if (!contractOrderKeys.has(contractOrderKey)) continue;
    const joinKey = `${customerId || ''}|${invoiceNoNormalized}`;
    if (!openInvoiceKeys.has(joinKey)) continue;
    const dedupeKey = `${companyId}|${invoiceNoNormalized}|${customerId || ''}|CSI_ORDER_INVOICE_HEADER`;
    rowsToCreate.set(dedupeKey, {
      companyId,
      invoiceNoNormalized,
      customerId,
      customerKey: String(customerId || '').trim(),
      sourceClass: 'CONTRACT',
      sourceSystem: 'CSI_ORDER_INVOICE_HEADER',
      sourceDocId: `${orderId}:${String(row.invoiceNo || '')}`,
      sourceInvoiceNoRaw: row.invoiceNo || null,
      matchConfidence: 'HIGH',
      matchedBy: 'ORDER_ID_TO_INVOICE_NO_AND_CUSTOMER',
      firstSeenAt: now,
      lastSeenAt: now,
    });
  }
  if (rowsToCreate.size === 0) return;

  try {
    await originMapDelegate.createMany({
      data: Array.from(rowsToCreate.values()),
      skipDuplicates: true,
    });
  } catch (error) {
    console.warn('[Operational Sync] Unable to upsert AR invoice origin map:', error);
  }
}

async function upsertArContractSupportTables(
  companyId: string,
  snapshotDate: Date,
  frequency: 'daily' | 'weekly' | 'monthly'
): Promise<void> {
  const toCustomerKey = (customerId: string | null | undefined, customerName: string | null | undefined): string => {
    const id = String(customerId || '').trim();
    if (id) return `id:${id}`;
    return `name:${String(customerName || '').trim().toLowerCase()}`;
  };

  const openRows: Array<{
    customerId: string | null;
    customerName: string;
    invoiceNo: string;
    invoiceDate: Date | null;
    dueDate: Date | null;
    amountHome: number | null;
    amountDueHome: number;
  }> = [];
  let lastId: string | null = null;
  const pageSize = 5000;
  while (true) {
    const page = await prisma.aROpenInvoiceSnapshot.findMany({
      where: {
        companyId,
        frequency,
        snapshotDate,
        ...(lastId ? { id: { gt: lastId } } : {}),
      },
      select: {
        id: true,
        customerId: true,
        customerName: true,
        invoiceNo: true,
        invoiceDate: true,
        dueDate: true,
        amountHome: true,
        amountDueHome: true,
      },
      orderBy: [{ id: 'asc' }],
      take: pageSize,
    });
    if (!page.length) break;
    for (const row of page) {
      openRows.push({
        customerId: row.customerId || null,
        customerName: row.customerName,
        invoiceNo: row.invoiceNo,
        invoiceDate: row.invoiceDate ? new Date(row.invoiceDate) : null,
        dueDate: row.dueDate ? new Date(row.dueDate) : null,
        amountHome: row.amountHome ?? null,
        amountDueHome: Number(row.amountDueHome || 0),
      });
    }
    lastId = page[page.length - 1].id;
    if (page.length < pageSize) break;
  }

  const invoiceRows = openRows
    .filter((row) => Number(row.amountDueHome || 0) > 0)
    .map((row) => {
      const invoiceAmount = Number(row.amountHome || row.amountDueHome || 0);
      const remainingBalance = Number(row.amountDueHome || 0);
      const amountPaid = Math.max(invoiceAmount - remainingBalance, 0);
      const aging = buildAgingBucketFromDueDate(row.dueDate ? new Date(row.dueDate) : null, row.invoiceDate ? new Date(row.invoiceDate) : null, snapshotDate);
      return {
        companyId,
        asOfDate: snapshotDate,
        snapshotFrequency: frequency,
        customerId: row.customerId || null,
        customerName: row.customerName || 'Unknown Customer',
        invoiceId: row.invoiceNo || '-',
        invoiceDate: row.invoiceDate ? new Date(row.invoiceDate) : null,
        dueDate: row.dueDate ? new Date(row.dueDate) : null,
        invoiceAmount,
        amountPaid,
        remainingBalance,
        daysOutstanding: aging.daysOutstanding,
        agingBucket: aging.agingBucket,
        sourceClass: 'UNKNOWN',
        sourceSystem: null as string | null,
        sourceDocId: null as string | null,
        sourceMatchConfidence: null as string | null,
        sourceMatchedBy: null as string | null,
      };
    });

  await upsertArInvoiceOriginMapFromOrderLines(companyId, snapshotDate, frequency, invoiceRows);

  const originMapDelegate = (prisma as any).aRInvoiceOriginMap;
  const originByInvoiceAndCustomer = new Map<string, any>();
  const originByInvoiceOnly = new Map<string, any>();
  if (originMapDelegate?.findMany && invoiceRows.length > 0) {
    const invoiceNos = Array.from(
      new Set(invoiceRows.map((row) => normalizeInvoiceKeyForOrigin(row.invoiceId)).filter(Boolean))
    );
    if (invoiceNos.length > 0) {
      const originRows = await originMapDelegate.findMany({
        where: {
          companyId,
          invoiceNoNormalized: { in: invoiceNos },
          matchConfidence: 'HIGH',
        },
        select: {
          invoiceNoNormalized: true,
          customerId: true,
          sourceClass: true,
          sourceSystem: true,
          sourceDocId: true,
          matchConfidence: true,
          matchedBy: true,
          lastSeenAt: true,
        },
        orderBy: [{ lastSeenAt: 'desc' }],
        take: Math.max(invoiceNos.length * 4, 2000),
      });
      for (const row of originRows as any[]) {
        const invoiceNo = normalizeInvoiceKeyForOrigin(row.invoiceNoNormalized);
        const customerId = String(row.customerId || '').trim();
        const byCustomerKey = `${invoiceNo}|${customerId}`;
        if (invoiceNo && customerId && !originByInvoiceAndCustomer.has(byCustomerKey)) {
          originByInvoiceAndCustomer.set(byCustomerKey, row);
        }
        if (invoiceNo && !originByInvoiceOnly.has(invoiceNo)) {
          originByInvoiceOnly.set(invoiceNo, row);
        }
      }
    }
  }

  const invoiceRowsWithSource = invoiceRows.map((row) => {
    const invoiceNo = normalizeInvoiceKeyForOrigin(row.invoiceId);
    const customerId = String(row.customerId || '').trim();
    const direct = originByInvoiceAndCustomer.get(`${invoiceNo}|${customerId}`);
    const fallback = originByInvoiceOnly.get(invoiceNo);
    const match = direct || fallback;
    if (!match) return row;
    return {
      ...row,
      sourceClass: String(match.sourceClass || 'UNKNOWN'),
      sourceSystem: String(match.sourceSystem || ''),
      sourceDocId: match.sourceDocId ? String(match.sourceDocId) : null,
      sourceMatchConfidence: match.matchConfidence ? String(match.matchConfidence) : null,
      sourceMatchedBy: match.matchedBy ? String(match.matchedBy) : null,
    };
  });

  const arInvoiceDetailDelegate = (prisma as any).aRInvoiceDetail;
  if (arInvoiceDetailDelegate?.deleteMany && arInvoiceDetailDelegate?.createMany) {
    const supportsSourceColumns = await arInvoiceDetailSupportsSourceColumns();
    const invoiceRowsForPersist = supportsSourceColumns
      ? invoiceRowsWithSource
      : invoiceRowsWithSource.map(
          ({
            sourceClass: _sourceClass,
            sourceSystem: _sourceSystem,
            sourceDocId: _sourceDocId,
            sourceMatchConfidence: _sourceMatchConfidence,
            sourceMatchedBy: _sourceMatchedBy,
            ...rest
          }) => rest
        );
    await arInvoiceDetailDelegate.deleteMany({ where: { companyId, asOfDate: snapshotDate, snapshotFrequency: frequency } });
    if (invoiceRowsForPersist.length > 0) {
      await arInvoiceDetailDelegate.createMany({ data: invoiceRowsForPersist });
    }
  }

  const paymentRows = await prisma.aRPaymentFact.findMany({
    where: { companyId, paymentDate: { lte: snapshotDate } },
    select: {
      customerId: true,
      customerName: true,
      paymentDate: true,
      paidAmountHome: true,
    },
    orderBy: [{ paymentDate: 'desc' }],
    take: 100000,
  });

  const minCashFlowDate = new Date(snapshotDate.getTime() - 365 * 24 * 60 * 60 * 1000);
  const customerCashFlowDelegate = (prisma as any).customerCashFlow;
  if (customerCashFlowDelegate?.deleteMany && customerCashFlowDelegate?.createMany) {
    const cashFlowByDay = new Map<string, { customerId: string | null; customerName: string; date: Date; cashInflow: number }>();
    for (const row of paymentRows) {
      const dt = new Date(row.paymentDate);
      if (dt < minCashFlowDate || dt > snapshotDate) continue;
      const day = startOfUtcDay(dt);
      const key = `${row.customerId || ''}|${row.customerName || 'Unknown Customer'}|${day.toISOString().split('T')[0]}`;
      if (!cashFlowByDay.has(key)) {
        cashFlowByDay.set(key, {
          customerId: row.customerId || null,
          customerName: row.customerName || 'Unknown Customer',
          date: day,
          cashInflow: 0,
        });
      }
      const acc = cashFlowByDay.get(key)!;
      acc.cashInflow += Number(row.paidAmountHome || 0);
    }
    await customerCashFlowDelegate.deleteMany({
      where: {
        companyId,
        source: 'AR_PAYMENT',
        date: { gte: minCashFlowDate, lte: snapshotDate },
      },
    });
    const cashFlowRows = Array.from(cashFlowByDay.values()).map((row) => ({
      companyId,
      customerId: row.customerId,
      customerName: row.customerName,
      date: row.date,
      cashInflow: row.cashInflow,
      source: 'AR_PAYMENT',
    }));
    if (cashFlowRows.length > 0) {
      await customerCashFlowDelegate.createMany({ data: cashFlowRows });
    }
  }

  const cashByCustomer = new Map<string, { customerId: string | null; customerName: string; cash: number; lastPaymentDate: Date | null }>();
  for (const row of paymentRows) {
    const customerName = row.customerName || 'Unknown Customer';
    const key = toCustomerKey(row.customerId, customerName);
    if (!cashByCustomer.has(key)) {
      cashByCustomer.set(key, {
        customerId: row.customerId || null,
        customerName,
        cash: 0,
        lastPaymentDate: null,
      });
    }
    const acc = cashByCustomer.get(key)!;
    const amount = Number(row.paidAmountHome || 0);
    acc.cash += amount;
    const dt = new Date(row.paymentDate);
    if (!acc.lastPaymentDate || dt.getTime() > acc.lastPaymentDate.getTime()) acc.lastPaymentDate = dt;
  }

  const orderLineDelegate = (prisma as any).customerOrderLineSnapshot;
  const orderLineRows = orderLineDelegate?.findMany
    ? await orderLineDelegate.findMany({
        where: { companyId, frequency, snapshotDate },
        select: {
          customerId: true,
          customerName: true,
          contractValue: true,
          invoicedAmount: true,
          remainingAmount: true,
          unbilledAccrual: true,
        },
        take: 100000,
      })
    : [];

  const contractByCustomer = new Map<
    string,
    {
      customerId: string | null;
      customerName: string;
      contractValue: number;
      invoicedToDate: number;
      remainingValue: number;
      accruedRevenueUnbilled: number;
      arOutstanding: number;
    }
  >();
  for (const row of orderLineRows as any[]) {
    const key = toCustomerKey(row.customerId, row.customerName);
    if (!contractByCustomer.has(key)) {
      contractByCustomer.set(key, {
        customerId: row.customerId || null,
        customerName: row.customerName,
        contractValue: 0,
        invoicedToDate: 0,
        remainingValue: 0,
        accruedRevenueUnbilled: 0,
        arOutstanding: 0,
      });
    }
    const acc = contractByCustomer.get(key)!;
    acc.contractValue += Number(row.contractValue || 0);
    acc.invoicedToDate += Number(row.invoicedAmount || 0);
    acc.remainingValue += Number(row.remainingAmount || 0);
    acc.accruedRevenueUnbilled += Number(row.unbilledAccrual || 0);
    if (!acc.customerId && row.customerId) acc.customerId = row.customerId;
  }
  for (const row of invoiceRows) {
    const key = toCustomerKey(row.customerId, row.customerName);
    if (!contractByCustomer.has(key)) {
      contractByCustomer.set(key, {
        customerId: row.customerId || null,
        customerName: row.customerName,
        contractValue: 0,
        invoicedToDate: 0,
        remainingValue: 0,
        accruedRevenueUnbilled: 0,
        arOutstanding: 0,
      });
    }
    const acc = contractByCustomer.get(key)!;
    acc.arOutstanding += Number(row.remainingBalance || 0);
    if (!acc.customerId && row.customerId) acc.customerId = row.customerId;
  }

  for (const [key, cash] of Array.from(cashByCustomer.entries())) {
    if (!contractByCustomer.has(key)) {
      contractByCustomer.set(key, {
        customerId: cash.customerId,
        customerName: cash.customerName,
        contractValue: 0,
        invoicedToDate: 0,
        remainingValue: 0,
        accruedRevenueUnbilled: 0,
        arOutstanding: 0,
      });
    }
  }

  const contractRowsRaw = Array.from(contractByCustomer.values()).map((row) => {
    const cash = cashByCustomer.get(toCustomerKey(row.customerId, row.customerName));
    const cashCollectedToDate = Number(cash?.cash || 0);
    const invoicedToDate = Number(row.invoicedToDate || 0);
    const remainingValue = Number(row.remainingValue || 0);
    const accruedRevenueUnbilled = Number(row.accruedRevenueUnbilled || 0);
    const contractValue = Number(row.contractValue || invoicedToDate + accruedRevenueUnbilled + remainingValue);
    return {
      companyId,
      asOfDate: snapshotDate,
      customerId: row.customerId || null,
      customerName: row.customerName,
      contractId: 'AR_BASE',
      contractValue,
      earnedToDate: invoicedToDate + accruedRevenueUnbilled,
      invoicedToDate,
      remainingValue,
      accruedRevenueUnbilled,
      arOutstanding: row.arOutstanding,
      cashCollectedToDate,
      lastPaymentDate: cash?.lastPaymentDate || null,
    };
  });
  const contractRowsByUniqueKey = new Map<string, (typeof contractRowsRaw)[number]>();
  for (const row of contractRowsRaw) {
    const uniqueKey = `${row.customerName}|${row.contractId}`;
    const existing = contractRowsByUniqueKey.get(uniqueKey);
    if (!existing) {
      contractRowsByUniqueKey.set(uniqueKey, { ...row });
      continue;
    }
    existing.contractValue = Number(existing.contractValue || 0) + Number(row.contractValue || 0);
    existing.earnedToDate = Number(existing.earnedToDate || 0) + Number(row.earnedToDate || 0);
    existing.invoicedToDate = Number(existing.invoicedToDate || 0) + Number(row.invoicedToDate || 0);
    existing.remainingValue = Number(existing.remainingValue || 0) + Number(row.remainingValue || 0);
    existing.accruedRevenueUnbilled =
      Number(existing.accruedRevenueUnbilled || 0) + Number(row.accruedRevenueUnbilled || 0);
    existing.arOutstanding = Number(existing.arOutstanding || 0) + Number(row.arOutstanding || 0);
    existing.cashCollectedToDate = Number(existing.cashCollectedToDate || 0) + Number(row.cashCollectedToDate || 0);
    if (!existing.customerId && row.customerId) existing.customerId = row.customerId;
    if (!existing.lastPaymentDate || (row.lastPaymentDate && row.lastPaymentDate > existing.lastPaymentDate)) {
      existing.lastPaymentDate = row.lastPaymentDate;
    }
  }
  const contractRows = Array.from(contractRowsByUniqueKey.values());

  const contractStatusDelegate = (prisma as any).customerContractStatus;
  if (contractStatusDelegate?.deleteMany && contractStatusDelegate?.createMany) {
    await contractStatusDelegate.deleteMany({ where: { companyId, asOfDate: snapshotDate } });
    if (contractRows.length > 0) {
      await contractStatusDelegate.createMany({ data: contractRows });
    }
  }
}

type ApLifecycleOpenRow = {
  voucherNo: string;
  vendorId: string | null;
  vendorName: string;
  invoiceReference: string | null;
  billDate: Date | null;
  dueDate: Date | null;
  bookedAmount: number;
  paidAmount: number;
  outstandingAmount: number;
  current: number;
  days1to30: number;
  days31to60: number;
  days61to90: number;
  days90plus: number;
};

type ApVendorAdjustableRow = {
  vendorId: string | null;
  vendorName: string;
  billNo: string;
  billDate: Date | null;
  dueDate: Date | null;
  amountDueHome: number;
  current: number | null;
  days1to30: number | null;
  days31to60: number | null;
  days61to90: number | null;
  days90plus: number | null;
};

type ArLifecycleOpenRow = {
  invoiceNo: string;
  customerId: string | null;
  customerName: string;
  invoiceDate: Date | null;
  dueDate: Date | null;
  bookedAmount: number;
  paidAmount: number;
  outstandingAmount: number;
  current: number;
  days1to30: number;
  days31to60: number;
  days61to90: number;
  days90plus: number;
};

function normalizeVoucherToken(value: unknown): string | null {
  const token = String(value || '').trim();
  return token ? token : null;
}

function normalizeInvoiceToken(value: unknown): string | null {
  const token = String(value || '').trim();
  return token ? token : null;
}

function getAgingBucketValuesFromDueDate(
  outstanding: number,
  dueDate: Date | null,
  asOfDate: Date,
  invoiceDate: Date | null = null
): { current: number; days1to30: number; days31to60: number; days61to90: number; days90plus: number } {
  const safeOutstanding = Math.max(0, Number(outstanding || 0));
  if (!safeOutstanding) {
    return { current: 0, days1to30: 0, days31to60: 0, days61to90: 0, days90plus: 0 };
  }
  const aging = buildAgingBucketFromDueDate(dueDate, invoiceDate ?? dueDate, asOfDate);
  switch (aging.agingBucket) {
    case 'Current':
      return { current: safeOutstanding, days1to30: 0, days31to60: 0, days61to90: 0, days90plus: 0 };
    case '1-30':
      return { current: 0, days1to30: safeOutstanding, days31to60: 0, days61to90: 0, days90plus: 0 };
    case '31-60':
      return { current: 0, days1to30: 0, days31to60: safeOutstanding, days61to90: 0, days90plus: 0 };
    case '61-90':
      return { current: 0, days1to30: 0, days31to60: 0, days61to90: safeOutstanding, days90plus: 0 };
    case '90+':
    default:
      return { current: 0, days1to30: 0, days31to60: 0, days61to90: 0, days90plus: safeOutstanding };
  }
}

const AP_MIN_BILL_DATE = new Date('2023-06-01T00:00:00.000Z');
const AP_LOOKBACK_DAYS = 365;

function isApDateWithinHistoryWindow(value: Date | null | undefined, snapshotDate?: Date): boolean {
  if (!value || Number.isNaN(value.getTime())) return false;
  const floor = snapshotDate
    ? new Date(Math.max(
        startOfUtcDay(snapshotDate).getTime() - AP_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
        AP_MIN_BILL_DATE.getTime()
      ))
    : AP_MIN_BILL_DATE;
  return value.getTime() >= floor.getTime();
}

function resolveApBillDateFromRecord(record: Record<string, unknown>): Date | null {
  return parseMaybeDate(pickString(record, ['billDate', 'invoiceDate', 'InvDate', 'DistDate', 'date', 'IVDT']));
}

async function applyVendorSnapshotApFallback<T extends ApVendorAdjustableRow>(
  companyId: string,
  snapshotDate: Date,
  rows: T[]
): Promise<T[]> {
  if (!rows.length) return rows;
  const vendorSnapshotDelegate = (prisma as any).vendorSnapshot;
  if (!vendorSnapshotDelegate?.findMany) return rows;

  const vendorIds = Array.from(new Set(rows.map((row) => String(row.vendorId || '').trim()).filter(Boolean)));
  const vendorNames = Array.from(new Set(rows.map((row) => String(row.vendorName || '').trim()).filter(Boolean)));
  if (!vendorIds.length && !vendorNames.length) return rows;

  const snapshotRows = await vendorSnapshotDelegate.findMany({
    where: {
      companyId,
      OR: [
        ...(vendorIds.length ? [{ vendorId: { in: vendorIds } }] : []),
        ...(vendorNames.length ? [{ vendorName: { in: vendorNames } }] : []),
      ],
    },
    orderBy: [{ snapshotDate: 'desc' }],
    select: {
      vendorId: true,
      vendorName: true,
      snapshotDate: true,
      lastPaidDate: true,
      payYtd: true,
      purchaseYtd: true,
    },
  });

  const latestSnapshotByVendorId = new Map<string, { lastPaidDate: Date | null; payYtd: number | null; purchaseYtd: number | null }>();
  const latestSnapshotByVendorName = new Map<string, { lastPaidDate: Date | null; payYtd: number | null; purchaseYtd: number | null }>();
  for (const snapshot of snapshotRows) {
    const vendorId = String(snapshot.vendorId || '').trim();
    const vendorName = String(snapshot.vendorName || '').trim();
    const payload = {
      lastPaidDate: snapshot.lastPaidDate ? new Date(snapshot.lastPaidDate) : null,
      payYtd: snapshot.payYtd == null ? null : Number(snapshot.payYtd),
      purchaseYtd: snapshot.purchaseYtd == null ? null : Number(snapshot.purchaseYtd),
    };
    if (vendorId && !latestSnapshotByVendorId.has(vendorId)) latestSnapshotByVendorId.set(vendorId, payload);
    if (vendorName && !latestSnapshotByVendorName.has(vendorName.toLowerCase())) latestSnapshotByVendorName.set(vendorName.toLowerCase(), payload);
  }

  const adjustedRows = rows.map((row) => ({ ...row }));
  const rowsByVendor = new Map<string, Array<{ index: number; row: T }>>();
  adjustedRows.forEach((row, index) => {
    const key = String(row.vendorId || '').trim() || String(row.vendorName || '').trim().toLowerCase();
    if (!key) return;
    const existing = rowsByVendor.get(key);
    if (existing) existing.push({ index, row });
    else rowsByVendor.set(key, [{ index, row }]);
  });

  const snapshotDay = startOfUtcDay(snapshotDate);
  const nextDay = (date: Date): Date => new Date(startOfUtcDay(date).getTime() + 24 * 60 * 60 * 1000);
  const nullableBucketValue = (value: number): number | null => (value > 0.0001 ? value : null);

  for (const [vendorKey, vendorRows] of Array.from(rowsByVendor.entries())) {
    const firstRow = vendorRows[0]?.row;
    if (!firstRow) continue;
    const snapshot =
      latestSnapshotByVendorId.get(String(firstRow.vendorId || '').trim()) ||
      latestSnapshotByVendorName.get(String(firstRow.vendorName || '').trim().toLowerCase());
    if (!snapshot?.lastPaidDate) continue;
    if (snapshot.payYtd == null || snapshot.purchaseYtd == null) continue;
    if (snapshotDay < nextDay(snapshot.lastPaidDate)) continue;

    const paidYear = snapshot.lastPaidDate.getUTCFullYear();
    const effectiveBillDate = (row: T): Date | null => row.billDate || row.dueDate || null;
    const adjustable = vendorRows
      .filter(({ row }) => {
        const dt = effectiveBillDate(row);
        return Boolean(dt && dt.getUTCFullYear() === paidYear && dt.getTime() <= snapshot.lastPaidDate!.getTime() && Number(row.amountDueHome || 0) > 0.0001);
      })
      .sort((a, b) => {
        const aTime = effectiveBillDate(a.row)?.getTime() || Number.POSITIVE_INFINITY;
        const bTime = effectiveBillDate(b.row)?.getTime() || Number.POSITIVE_INFINITY;
        if (aTime !== bTime) return aTime - bTime;
        return String(a.row.billNo || '').localeCompare(String(b.row.billNo || ''));
      });
    if (!adjustable.length) continue;

    const postPaymentOpen = vendorRows
      .filter(({ row }) => {
        const dt = effectiveBillDate(row);
        return Boolean(dt && dt.getUTCFullYear() === paidYear && dt.getTime() > snapshot.lastPaidDate!.getTime() && Number(row.amountDueHome || 0) > 0.0001);
      })
      .reduce((sum, entry) => sum + Math.max(0, Number(entry.row.amountDueHome || 0)), 0);
    const currentOpenAdjustable = adjustable.reduce((sum, entry) => sum + Math.max(0, Number(entry.row.amountDueHome || 0)), 0);
    const vendorNetYtd = Math.max(0, Number(snapshot.purchaseYtd || 0) - Number(snapshot.payYtd || 0));
    const targetOpenAdjustable = Math.max(0, vendorNetYtd - postPaymentOpen);
    if (targetOpenAdjustable >= currentOpenAdjustable - 0.0001) continue;

    let reductionRemaining = currentOpenAdjustable - targetOpenAdjustable;
    for (const entry of adjustable) {
      if (reductionRemaining <= 0.0001) break;
      const originalOutstanding = Math.max(0, Number(entry.row.amountDueHome || 0));
      if (originalOutstanding <= 0.0001) continue;
      const nextOutstanding = Math.max(0, originalOutstanding - reductionRemaining);
      reductionRemaining = Math.max(0, reductionRemaining - originalOutstanding);
      entry.row.amountDueHome = nextOutstanding;
      const buckets = getAgingBucketValuesFromDueDate(nextOutstanding, entry.row.dueDate, snapshotDate);
      entry.row.current = nullableBucketValue(buckets.current);
      entry.row.days1to30 = nullableBucketValue(buckets.days1to30);
      entry.row.days31to60 = nullableBucketValue(buckets.days31to60);
      entry.row.days61to90 = nullableBucketValue(buckets.days61to90);
      entry.row.days90plus = nullableBucketValue(buckets.days90plus);
    }
  }

  return adjustedRows.filter((row) => Math.max(0, Number(row.amountDueHome || 0)) > 0.0001);
}

function mergeApPaymentEvidence(
  paymentByVoucher: Map<string, { paidAmount: number; firstPaidDate: Date | null; lastPaidDate: Date | null }>,
  voucherNo: string,
  paidAmt: number,
  paidDate: Date | null
): void {
  if (!voucherNo || paidAmt <= 0.0001) return;
  const existingPayment = paymentByVoucher.get(voucherNo);
  if (!existingPayment) {
    paymentByVoucher.set(voucherNo, { paidAmount: paidAmt, firstPaidDate: paidDate || null, lastPaidDate: paidDate || null });
    return;
  }
  paymentByVoucher.set(voucherNo, {
    paidAmount: existingPayment.paidAmount + paidAmt,
    firstPaidDate:
      existingPayment.firstPaidDate && paidDate
        ? (existingPayment.firstPaidDate < paidDate ? existingPayment.firstPaidDate : paidDate)
        : existingPayment.firstPaidDate || paidDate || null,
    lastPaidDate:
      existingPayment.lastPaidDate && paidDate
        ? (existingPayment.lastPaidDate > paidDate ? existingPayment.lastPaidDate : paidDate)
        : existingPayment.lastPaidDate || paidDate || null,
  });
}

async function deriveApLifecycleOpenRowsFromAvailableData(
  companyId: string,
  snapshotDate: Date,
  frequency: 'daily' | 'weekly' | 'monthly',
  records: Record<string, unknown>[]
): Promise<ApLifecycleOpenRow[]> {
  const vendorMetaByVoucher = new Map<
    string,
    { vendorId: string | null; vendorName: string; invoiceReference: string | null; dueDate: Date | null; billDate: Date | null; latestRecordDateMs: number }
  >();
  const bookedByVoucher = new Map<string, { bookedAmount: number; bookedDate: Date | null }>();
  const paymentByVoucher = new Map<string, { paidAmount: number; firstPaidDate: Date | null; lastPaidDate: Date | null }>();
  const paymentDedupe = new Set<string>();

  for (const record of records) {
    const billDate = resolveApBillDateFromRecord(record);
    if (!isApDateWithinHistoryWindow(billDate, snapshotDate)) continue;
    const voucherNo = normalizeVoucherToken(
      pickString(record, ['Voucher', 'voucher', 'billNo', 'billNumber', 'invoiceNo', 'InvNum', 'SINO'])
    );
    if (!voucherNo) continue;
    const vendorId = pickString(record, VENDOR_ID_KEYS);
    const vendorName = pickString(record, ['UbVendName', 'VendaddrName', 'VendorName', ...VENDOR_NAME_KEYS]) || `Vendor ${voucherNo}`;
    const invoiceReference = pickString(record, ['InvNum', 'invoiceNo', 'invoiceNumber']);
    const dueDate = parseMaybeDate(pickString(record, ['DueDate', 'dueDate', 'DUDT', 'InvDate', 'DistDate']));
    const recordDate = parseMaybeDate(pickString(record, ['RecordDate', 'recordDate', 'DistDate', 'InvDate', 'date']));
    const recordDateMs = recordDate ? recordDate.getTime() : Number.NEGATIVE_INFINITY;

    const existingMeta = vendorMetaByVoucher.get(voucherNo);
    if (!existingMeta || recordDateMs >= existingMeta.latestRecordDateMs) {
      vendorMetaByVoucher.set(voucherNo, {
        vendorId: vendorId || null,
        vendorName,
        invoiceReference: invoiceReference || null,
        dueDate: dueDate || null,
        billDate: billDate || null,
        latestRecordDateMs: recordDateMs,
      });
    }

    const typeToken = String(pickString(record, ['Type', 'type']) || '').trim().toUpperCase();
    const invAmtRaw = Math.abs(pickNumber(record, ['InvAmt', 'invoiceAmount', 'Amount', 'amount', 'ACAM', 'CUAM']));
    const derAmtBalRaw = Math.abs(pickNumber(record, ['DerAmtBal']));
    const paidAmtRaw = Math.abs(pickNumber(record, ['AmtPaid', 'paidAmount', 'UbPayment', 'PYAM']));
    const isVoucherRow = typeToken === 'V';
    const isTypedPaymentRow = typeToken === 'P' || typeToken === 'A';
    const isUntypedPaymentRow =
      !isVoucherRow &&
      !isTypedPaymentRow &&
      paidAmtRaw > 0.0001 &&
      invAmtRaw <= 0.0001;

    const voucherBookedAmt = invAmtRaw > 0 ? invAmtRaw : derAmtBalRaw;
    if (isVoucherRow && voucherBookedAmt > 0) {
      const invAmt = voucherBookedAmt;
      const existingBooked = bookedByVoucher.get(voucherNo);
      const nextBookedDate = billDate || recordDate || existingBooked?.bookedDate || null;
      if (!existingBooked) {
        bookedByVoucher.set(voucherNo, { bookedAmount: invAmt, bookedDate: nextBookedDate });
      } else {
        bookedByVoucher.set(voucherNo, {
          bookedAmount: Math.max(existingBooked.bookedAmount, invAmt),
          bookedDate:
            existingBooked.bookedDate && nextBookedDate
              ? (existingBooked.bookedDate < nextBookedDate ? existingBooked.bookedDate : nextBookedDate)
              : existingBooked.bookedDate || nextBookedDate,
        });
      }
    }

    if (isTypedPaymentRow || isUntypedPaymentRow) {
      const paidAmt = paidAmtRaw > 0.0001 ? paidAmtRaw : Math.abs(pickNumber(record, ['DerAmtBal', 'ACAM']));
      if (paidAmt > 0) {
        const paidDate = parseMaybeDate(pickString(record, ['DistDate', 'RecordDate', 'paymentDate', 'date', 'PYDT', 'RGDT']));
        const typeForDedupe = isUntypedPaymentRow ? 'U' : typeToken;
        const dedupeKey = `${voucherNo}||${typeForDedupe}||${paidDate ? paidDate.toISOString().slice(0, 10) : ''}||${paidAmt.toFixed(2)}||${
          invoiceReference || ''
        }`;
        if (!paymentDedupe.has(dedupeKey)) {
          paymentDedupe.add(dedupeKey);
          mergeApPaymentEvidence(paymentByVoucher, voucherNo, paidAmt, paidDate);
        }
      }
    }
  }

  const appPaymentDelegate = (prisma as any).aPPaymentFact;
  if (appPaymentDelegate?.findMany) {
    const vendorIds = Array.from(
      new Set(Array.from(vendorMetaByVoucher.values()).map((meta) => String(meta.vendorId || '').trim()).filter(Boolean))
    );
    const vendorNames = Array.from(
      new Set(Array.from(vendorMetaByVoucher.values()).map((meta) => String(meta.vendorName || '').trim()).filter(Boolean))
    );
    const billNos = Array.from(
      new Set(
        Array.from(vendorMetaByVoucher.values())
          .flatMap((meta) => [String(meta.invoiceReference || '').trim()])
          .filter(Boolean)
      )
    );
    if ((vendorIds.length || vendorNames.length) && billNos.length) {
      // Large bill number lists can blow up Prisma query args for one date/run.
      // Query in deterministic chunks and merge results to preserve correctness.
      const BILLNO_BATCH_SIZE = 500;
      const appPayments: any[] = [];
      for (let i = 0; i < billNos.length; i += BILLNO_BATCH_SIZE) {
        const billNoBatch = billNos.slice(i, i + BILLNO_BATCH_SIZE);
        if (!billNoBatch.length) continue;
        const batchRows = await appPaymentDelegate.findMany({
          where: {
            companyId,
            paymentDate: { lt: new Date(snapshotDate.getTime() + 24 * 60 * 60 * 1000) },
            paidAmountHome: { gt: 0 },
            billNo: { in: billNoBatch },
            OR: [
              ...(vendorIds.length ? [{ vendorId: { in: vendorIds } }] : []),
              ...(vendorNames.length ? [{ vendorName: { in: vendorNames } }] : []),
            ],
          },
          select: {
            paymentDate: true,
            vendorId: true,
            vendorName: true,
            billNo: true,
            paidAmountHome: true,
            sourceProgram: true,
            sourceTransaction: true,
          },
          orderBy: [{ paymentDate: 'asc' }],
        });
        for (const row of batchRows) {
          appPayments.push(row);
        }
      }

      const paymentByBillNo = new Map<string, { paidAmount: number; firstPaidDate: Date | null; lastPaidDate: Date | null }>();
      const paymentFactDedupe = new Set<string>();
      for (const row of appPayments) {
        const billNo = String(row.billNo || '').trim();
        const paidAmt = Math.abs(Number(row.paidAmountHome || 0));
        if (!billNo || paidAmt <= 0.0001) continue;
        const paidDate = row.paymentDate ? new Date(row.paymentDate) : null;
        const dedupeKey = [
          String(row.vendorId || '').trim().toLowerCase(),
          String(row.vendorName || '').trim().toLowerCase(),
          billNo.toLowerCase(),
          paidDate ? paidDate.toISOString().slice(0, 10) : '',
          paidAmt.toFixed(2),
          String(row.sourceProgram || '').trim().toLowerCase(),
          String(row.sourceTransaction || '').trim().toLowerCase(),
        ].join('||');
        if (paymentFactDedupe.has(dedupeKey)) continue;
        paymentFactDedupe.add(dedupeKey);
        mergeApPaymentEvidence(paymentByBillNo, billNo, paidAmt, paidDate);
      }

      for (const [voucherNo, meta] of Array.from(vendorMetaByVoucher.entries())) {
        const invoiceReference = String(meta.invoiceReference || '').trim();
        if (!invoiceReference) continue;
        const matchedPayment = paymentByBillNo.get(invoiceReference);
        if (!matchedPayment) continue;
        mergeApPaymentEvidence(paymentByVoucher, voucherNo, matchedPayment.paidAmount, matchedPayment.lastPaidDate);
      }
    }
  }

  const missingBookedVouchers = Array.from(vendorMetaByVoucher.keys()).filter((voucherNo) => !bookedByVoucher.has(voucherNo));
  if (missingBookedVouchers.length > 0) {
    const glDelegate = (prisma as any).gLTransactionFact;
    if (glDelegate?.findMany) {
      const BATCH_SIZE = 250;
      for (let i = 0; i < missingBookedVouchers.length; i += BATCH_SIZE) {
        const batch = missingBookedVouchers.slice(i, i + BATCH_SIZE);
        const refs = batch.map((voucherNo) => `APV ${voucherNo}`);
        const glRows = await glDelegate.findMany({
          where: {
            companyId,
            accountId: '30100',
            transDate: { lt: new Date(snapshotDate.getTime() + 24 * 60 * 60 * 1000) },
            ref: { in: refs },
          },
          select: {
            ref: true,
            transDate: true,
            signedAmount: true,
            createdAt: true,
            transNum: true,
            site: true,
            accountId: true,
          },
          orderBy: [{ createdAt: 'desc' }],
        });

        const glDedup = new Map<string, { voucherNo: string; transDate: Date | null; signedAmount: number }>();
        for (const row of glRows) {
          const voucherNo = normalizeVoucherToken(String(row.ref || '').replace(/^APV\s+/i, ''));
          if (!voucherNo) continue;
          const dedupeKey = `${voucherNo}||${row.accountId || ''}||${row.site || ''}||${row.transNum || ''}||${
            row.transDate ? new Date(row.transDate).toISOString().slice(0, 10) : ''
          }`;
          if (glDedup.has(dedupeKey)) continue;
          glDedup.set(dedupeKey, {
            voucherNo,
            transDate: row.transDate ? new Date(row.transDate) : null,
            signedAmount: Math.abs(Number(row.signedAmount || 0)),
          });
        }

        for (const row of Array.from(glDedup.values())) {
          if (row.signedAmount <= 0) continue;
          const existing = bookedByVoucher.get(row.voucherNo);
          if (!existing) {
            bookedByVoucher.set(row.voucherNo, { bookedAmount: row.signedAmount, bookedDate: row.transDate });
            continue;
          }
          const betterBookedDate =
            existing.bookedDate && row.transDate
              ? (existing.bookedDate < row.transDate ? existing.bookedDate : row.transDate)
              : existing.bookedDate || row.transDate;
          bookedByVoucher.set(row.voucherNo, {
            bookedAmount: Math.max(existing.bookedAmount, row.signedAmount),
            bookedDate: betterBookedDate,
          });
        }
      }
    }
  }

  const rows: ApLifecycleOpenRow[] = [];
  for (const [voucherNo, meta] of Array.from(vendorMetaByVoucher.entries())) {
    const booked = bookedByVoucher.get(voucherNo);
    if (!booked || booked.bookedAmount <= 0) continue;
    const paid = paymentByVoucher.get(voucherNo);
    const outstandingAmount = Math.max(0, Number(booked.bookedAmount || 0) - Number(paid?.paidAmount || 0));
    if (outstandingAmount <= 0.0001) continue;
    const effectiveDueDate = meta.dueDate || booked.bookedDate || meta.billDate || null;
    const buckets = getAgingBucketValuesFromDueDate(outstandingAmount, effectiveDueDate, snapshotDate);
    rows.push({
      voucherNo,
      vendorId: meta.vendorId,
      vendorName: meta.vendorName || `Vendor ${voucherNo}`,
      invoiceReference: meta.invoiceReference,
      billDate: booked.bookedDate || meta.billDate || null,
      dueDate: effectiveDueDate,
      bookedAmount: Number(booked.bookedAmount || 0),
      paidAmount: Number(paid?.paidAmount || 0),
      outstandingAmount,
      ...buckets,
    });
  }

  return rows;
}

async function deriveArLifecycleOpenRowsFromAvailableData(
  companyId: string,
  snapshotDate: Date,
  records: Record<string, unknown>[]
): Promise<ArLifecycleOpenRow[]> {
  const customerMetaByInvoice = new Map<
    string,
    { customerId: string | null; customerName: string; dueDate: Date | null; invoiceDate: Date | null; latestRecordDateMs: number }
  >();
  const bookedByInvoice = new Map<string, { bookedAmount: number; invoiceDate: Date | null }>();
  const paymentByInvoice = new Map<string, { paidAmount: number; firstPaidDate: Date | null; lastPaidDate: Date | null }>();
  const paymentDedupe = new Set<string>();

  const isPaymentLike = (record: Record<string, unknown>): boolean => {
    const typeToken = normalizeToken(record['Type']) || '';
    if (['p', 'pay', 'pmt', 'payment', 'c', 'cr', 'credit', 'cm'].includes(typeToken)) return true;
    const drCrToken = normalizeToken(record['DrCr']) || '';
    if (['c', 'cr', 'credit'].includes(drCrToken)) return true;
    const ref = (pickString(record, ['Ref', 'reference']) || '').trim().toLowerCase();
    if (ref.startsWith('arp') || ref.includes('payment') || ref.includes('receipt') || ref.includes('cash')) return true;
    return false;
  };

  for (const record of records) {
    const nativeInvoiceNo = normalizeInvoiceToken(pickString(record, ['InvNum', 'DerInvNum', ...AR_INVOICE_NO_KEYS]));
    const applyToInvoiceNo = normalizeInvoiceToken(pickString(record, AR_APPLY_TO_INVOICE_KEYS));
    const invoiceNo = isPaymentLike(record) ? applyToInvoiceNo || nativeInvoiceNo : nativeInvoiceNo || applyToInvoiceNo;
    if (!invoiceNo) continue;

    const customerId =
      pickString(record, CUSTOMER_ID_KEYS) ||
      parseCustomerIdFromComposite(pickString(record, ['DerCustNoName', 'customerComposite']));
    const customerName = pickCustomerDisplayName(record) || (customerId ? `Customer ${customerId}` : `Customer ${invoiceNo}`);
    const dueDate = parseMaybeDate(pickString(record, ['DueDate', 'dueDate', 'DUDT', 'InvDate', 'invoiceDate']));
    const invoiceDate = parseMaybeDate(pickString(record, ['InvDate', 'invoiceDate', 'IVDT', 'RecordDate', 'date']));
    const recordDate = parseMaybeDate(pickString(record, ['RecordDate', 'recordDate', 'date', 'InvDate']));
    const recordDateMs = recordDate ? recordDate.getTime() : Number.NEGATIVE_INFINITY;

    const existingMeta = customerMetaByInvoice.get(invoiceNo);
    if (!existingMeta || recordDateMs >= existingMeta.latestRecordDateMs) {
      customerMetaByInvoice.set(invoiceNo, {
        customerId: customerId || null,
        customerName,
        dueDate: dueDate || null,
        invoiceDate: invoiceDate || null,
        latestRecordDateMs: recordDateMs,
      });
    }

    if (isPaymentLike(record)) {
      const paidAmt = Math.abs(
        pickNumber(record, ['DerPaymentCheckAmount', 'paidAmountHome', 'paidAmount', 'amount', 'ACAM', 'PYAM', 'Amount'])
      );
      if (paidAmt > 0) {
        const paidDate = parseMaybeDate(
          pickString(record, ['paymentDate', 'date', 'PYDT', 'RGDT', 'DerReceiptDate', 'ReceiptDate', 'InvDate', 'RecordDate'])
        );
        const dedupeKey = `${invoiceNo}||${paidDate ? paidDate.toISOString().slice(0, 10) : ''}||${paidAmt.toFixed(2)}||${
          customerId || ''
        }`;
        if (!paymentDedupe.has(dedupeKey)) {
          paymentDedupe.add(dedupeKey);
          const existingPayment = paymentByInvoice.get(invoiceNo);
          if (!existingPayment) {
            paymentByInvoice.set(invoiceNo, { paidAmount: paidAmt, firstPaidDate: paidDate || null, lastPaidDate: paidDate || null });
          } else {
            paymentByInvoice.set(invoiceNo, {
              paidAmount: existingPayment.paidAmount + paidAmt,
              firstPaidDate:
                existingPayment.firstPaidDate && paidDate
                  ? (existingPayment.firstPaidDate < paidDate ? existingPayment.firstPaidDate : paidDate)
                  : existingPayment.firstPaidDate || paidDate || null,
              lastPaidDate:
                existingPayment.lastPaidDate && paidDate
                  ? (existingPayment.lastPaidDate > paidDate ? existingPayment.lastPaidDate : paidDate)
                  : existingPayment.lastPaidDate || paidDate || null,
            });
          }
        }
      }
      continue;
    }

    const bookedAmt = Math.abs(
      pickNumber(record, ['InvAmt', 'invoiceAmount', 'Amount', 'amount', 'DerOrderBalance', 'DerPaymentCheckAmount', 'ACAM'])
    );
    if (bookedAmt > 0) {
      const existingBooked = bookedByInvoice.get(invoiceNo);
      if (!existingBooked) {
        bookedByInvoice.set(invoiceNo, { bookedAmount: bookedAmt, invoiceDate: invoiceDate || recordDate || null });
      } else {
        bookedByInvoice.set(invoiceNo, {
          bookedAmount: Math.max(existingBooked.bookedAmount, bookedAmt),
          invoiceDate:
            existingBooked.invoiceDate && (invoiceDate || recordDate)
              ? (existingBooked.invoiceDate < (invoiceDate || recordDate)! ? existingBooked.invoiceDate : (invoiceDate || recordDate))
              : existingBooked.invoiceDate || invoiceDate || recordDate || null,
        });
      }
    }
  }

  const missingBookedInvoices = Array.from(customerMetaByInvoice.keys()).filter((invoiceNo) => !bookedByInvoice.has(invoiceNo));
  if (missingBookedInvoices.length > 0) {
    const glDelegate = (prisma as any).gLTransactionFact;
    if (glDelegate?.findMany) {
      const BATCH_SIZE = 250;
      for (let i = 0; i < missingBookedInvoices.length; i += BATCH_SIZE) {
        const batch = missingBookedInvoices.slice(i, i + BATCH_SIZE);
        const refs = batch.map((invoiceNo) => `ARI ${invoiceNo}`);
        const glRows = await glDelegate.findMany({
          where: {
            companyId,
            accountId: '11100',
            transDate: { lt: new Date(snapshotDate.getTime() + 24 * 60 * 60 * 1000) },
            ref: { in: refs },
          },
          select: {
            ref: true,
            transDate: true,
            signedAmount: true,
            transNum: true,
            site: true,
            accountId: true,
            createdAt: true,
          },
          orderBy: [{ createdAt: 'desc' }],
        });
        const glDedup = new Map<string, { invoiceNo: string; transDate: Date | null; signedAmount: number }>();
        for (const row of glRows) {
          const invoiceNo = normalizeInvoiceToken(String(row.ref || '').replace(/^ARI\s+/i, ''));
          if (!invoiceNo) continue;
          const dedupeKey = `${invoiceNo}||${row.accountId || ''}||${row.site || ''}||${row.transNum || ''}||${
            row.transDate ? new Date(row.transDate).toISOString().slice(0, 10) : ''
          }`;
          if (glDedup.has(dedupeKey)) continue;
          glDedup.set(dedupeKey, {
            invoiceNo,
            transDate: row.transDate ? new Date(row.transDate) : null,
            signedAmount: Math.abs(Number(row.signedAmount || 0)),
          });
        }
        for (const row of Array.from(glDedup.values())) {
          if (row.signedAmount <= 0) continue;
          const existing = bookedByInvoice.get(row.invoiceNo);
          if (!existing) {
            bookedByInvoice.set(row.invoiceNo, { bookedAmount: row.signedAmount, invoiceDate: row.transDate });
          } else {
            bookedByInvoice.set(row.invoiceNo, {
              bookedAmount: Math.max(existing.bookedAmount, row.signedAmount),
              invoiceDate:
                existing.invoiceDate && row.transDate
                  ? (existing.invoiceDate < row.transDate ? existing.invoiceDate : row.transDate)
                  : existing.invoiceDate || row.transDate,
            });
          }
        }
      }
    }
  }

  const rows: ArLifecycleOpenRow[] = [];
  for (const [invoiceNo, meta] of Array.from(customerMetaByInvoice.entries())) {
    const booked = bookedByInvoice.get(invoiceNo);
    if (!booked || booked.bookedAmount <= 0) continue;
    const paid = paymentByInvoice.get(invoiceNo);
    const outstandingAmount = Math.max(0, Number(booked.bookedAmount || 0) - Number(paid?.paidAmount || 0));
    if (outstandingAmount <= 0.0001) continue;
    const effectiveDueDate = meta.dueDate || booked.invoiceDate || meta.invoiceDate || null;
    const buckets = getAgingBucketValuesFromDueDate(outstandingAmount, effectiveDueDate, snapshotDate);
    rows.push({
      invoiceNo,
      customerId: meta.customerId,
      customerName: meta.customerName,
      invoiceDate: booked.invoiceDate || meta.invoiceDate || null,
      dueDate: effectiveDueDate,
      bookedAmount: Number(booked.bookedAmount || 0),
      paidAmount: Number(paid?.paidAmount || 0),
      outstandingAmount,
      ...buckets,
    });
  }
  return rows;
}

async function saveAPAging(
  companyId: string,
  snapshotDate: Date,
  frequency: 'daily' | 'weekly' | 'monthly',
  records: Record<string, unknown>[]
): Promise<number> {
  const persistedOpenRows = await (prisma as any).aPOpenBillSnapshot.findMany({
    where: {
      companyId,
      frequency,
      snapshotDate,
      amountDueHome: { gt: 0 },
    },
    select: {
      amountDueHome: true,
      billDate: true,
      dueDate: true,
      current: true,
      days1to30: true,
      days31to60: true,
      days61to90: true,
      days90plus: true,
    },
  });
  if (persistedOpenRows.length > 0) {
    const totals = persistedOpenRows.reduce(
      (acc: { totalAP: number; current: number; days1to30: number; days31to60: number; days61to90: number; days90plus: number }, row: any) => {
        const amountDueHome = Number(row.amountDueHome || 0);
        if (!Number.isFinite(amountDueHome) || amountDueHome <= 0) return acc;
        acc.totalAP += amountDueHome;
        const hasExplicitBuckets =
          Number(row.current || 0) !== 0 ||
          Number(row.days1to30 || 0) !== 0 ||
          Number(row.days31to60 || 0) !== 0 ||
          Number(row.days61to90 || 0) !== 0 ||
          Number(row.days90plus || 0) !== 0;
        if (hasExplicitBuckets) {
          acc.current += Number(row.current || 0);
          acc.days1to30 += Number(row.days1to30 || 0);
          acc.days31to60 += Number(row.days31to60 || 0);
          acc.days61to90 += Number(row.days61to90 || 0);
          acc.days90plus += Number(row.days90plus || 0);
          return acc;
        }
        const buckets = getAgingBucketValuesFromDueDate(amountDueHome, row.dueDate || row.billDate || null, snapshotDate);
        acc.current += buckets.current;
        acc.days1to30 += buckets.days1to30;
        acc.days31to60 += buckets.days31to60;
        acc.days61to90 += buckets.days61to90;
        acc.days90plus += buckets.days90plus;
        return acc;
      },
      { totalAP: 0, current: 0, days1to30: 0, days31to60: 0, days61to90: 0, days90plus: 0 }
    );
    await prisma.aPAgingSnapshot.upsert({
      where: { companyId_snapshotDate_frequency: { companyId, snapshotDate, frequency } },
      update: totals,
      create: {
        companyId,
        snapshotDate,
        frequency,
        ...totals,
      },
    });
    return 1;
  }

  const deriveApOutstandingAmount = (record: Record<string, unknown>): number => {
    // Company APAgingSnapshot from raw records must use true open balances only.
    // InvAmt fallback invented multi-million "open" AP from activity feeds.
    const trueOpen = deriveApTrueOpenBalance(record);
    return trueOpen === null ? 0 : trueOpen;
  };

  // AP aging must be based on open-item rows only. Do not trust summary-level
  // TOTAP/AP90P payload shortcuts, and do not age by invoice totals.
  const openApLineItems = records
    .map((record) => ({
      ...record,
      // AP aging should represent unpaid AP only; ignore negative/credit residuals.
      __derivedApOutstanding: Math.max(0, deriveApOutstandingAmount(record)),
    }))
    .filter((record) => {
      const hasLineIdentity = Boolean(
        pickString(record, VENDOR_ID_KEYS) ||
          pickString(record, VENDOR_NAME_KEYS) ||
          pickString(record, ['billNo', 'billNumber', 'invoiceNo', 'InvNum', 'voucher', 'Voucher', 'SINO'])
      );
      const hasDueDate = Boolean(parseMaybeDate(pickString(record, ['DueDate', 'dueDate', 'DUDT', 'InvDate', 'DistDate'])));
      const outstanding = toNumber(record.__derivedApOutstanding);
      const billDate = resolveApBillDateFromRecord(record);
      return hasLineIdentity && hasDueDate && isApDateWithinHistoryWindow(billDate) && outstanding > 0.0001;
    });

  const directAgingRows = openApLineItems.map((record, idx) => {
    const vendorName = pickString(record, VENDOR_NAME_KEYS) || `Unknown Vendor ${idx + 1}`;
    const billNo =
      pickString(record, ['billNo', 'billNumber', 'invoiceNo', 'InvNum', 'voucher', 'Voucher', 'SINO']) ||
      `UNKNOWN-${idx + 1}`;
    const amountDueHome = Math.max(0, toNumber(record.__derivedApOutstanding));
    const dueDate = parseMaybeDate(pickString(record, ['DueDate', 'dueDate', 'DUDT', 'InvDate', 'DistDate']));
    const buckets = getAgingBucketValuesFromDueDate(amountDueHome, dueDate, snapshotDate);
    return {
      vendorId: pickString(record, VENDOR_ID_KEYS),
      vendorName,
      billNo,
      billDate: parseMaybeDate(pickString(record, ['billDate', 'invoiceDate', 'InvDate', 'DistDate', 'date', 'IVDT'])),
      dueDate,
      amountDueHome,
      current: buckets.current || null,
      days1to30: buckets.days1to30 || null,
      days31to60: buckets.days31to60 || null,
      days61to90: buckets.days61to90 || null,
      days90plus: buckets.days90plus || null,
    };
  });

  let totals = directAgingRows.reduce(
    (acc, row) => {
      acc.totalAP += Number(row.amountDueHome || 0);
      acc.current += Number(row.current || 0);
      acc.days1to30 += Number(row.days1to30 || 0);
      acc.days31to60 += Number(row.days31to60 || 0);
      acc.days61to90 += Number(row.days61to90 || 0);
      acc.days90plus += Number(row.days90plus || 0);
      return acc;
    },
    { totalAP: 0, current: 0, days1to30: 0, days31to60: 0, days61to90: 0, days90plus: 0 }
  );

  if (totals.totalAP === 0) {
    // Do not invent AP aging from voucher InvAmt lifecycle math when CSI did not
    // send remaining balances. Empty aging is preferable to a fake multi-million total.
    await prisma.aPAgingSnapshot.deleteMany({ where: { companyId, snapshotDate, frequency } });
    return 0;
  }

  await prisma.aPAgingSnapshot.upsert({
    where: { companyId_snapshotDate_frequency: { companyId, snapshotDate, frequency } },
    update: totals,
    create: {
      companyId,
      snapshotDate,
      frequency,
      ...totals,
    },
  });

  return 1;
}

async function resetAndSeedApOpenBillSnapshotFromPriorDay(params: {
  companyId: string;
  snapshotDate: Date;
  frequency: 'daily' | 'weekly' | 'monthly';
}): Promise<{ copied: number; priorSnapshotDate: Date | null }> {
  const dayStart = startOfUtcDay(params.snapshotDate);
  const lockKey = `ap_open_seed|${params.companyId}|${params.frequency}|${dayStart.toISOString()}`;
  return await retryOnDeadlock('aPOpenBillSnapshot.seed', () =>
    prisma.$transaction(
      async (tx) => {
        try {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
        } catch {
          // Best-effort on non-Postgres dev envs.
        }
        await (tx as any).aPOpenBillSnapshot.deleteMany({
          where: { companyId: params.companyId, frequency: params.frequency, snapshotDate: dayStart },
        });
        const prior = await (tx as any).aPOpenBillSnapshot.findFirst({
          where: {
            companyId: params.companyId,
            frequency: params.frequency,
            snapshotDate: { lt: dayStart },
            amountDueHome: { gt: 0 },
          },
          orderBy: [{ snapshotDate: 'desc' }],
          select: { snapshotDate: true },
        });
        if (!prior?.snapshotDate) return { copied: 0, priorSnapshotDate: null };

        let copied = 0;
        let cursorId: string | null = null;
        const take = 5000;
        while (true) {
          const batch = await (tx as any).aPOpenBillSnapshot.findMany({
            where: {
              companyId: params.companyId,
              frequency: params.frequency,
              snapshotDate: prior.snapshotDate,
              amountDueHome: { gt: 0 },
            },
            ...(cursorId
              ? {
                  cursor: { id: cursorId },
                  skip: 1,
                }
              : {}),
            take,
            orderBy: [{ id: 'asc' }],
            select: {
              id: true,
              vendorId: true,
              vendorName: true,
              billNo: true,
              billDate: true,
              dueDate: true,
              status: true,
              currencyCode: true,
              amountCurrency: true,
              amountHome: true,
              amountDueHome: true,
              current: true,
              days1to30: true,
              days31to60: true,
              days61to90: true,
              days90plus: true,
              sourcePlatform: true,
              sourceProgram: true,
              sourceTransaction: true,
              cono: true,
              divi: true,
            },
          });
          if (batch.length === 0) break;
          cursorId = batch[batch.length - 1].id;
          const rowsToCreate = batch.map((row: any) => ({
            id: randomUUID(),
            companyId: params.companyId,
            snapshotDate: dayStart,
            frequency: params.frequency,
            vendorId: row.vendorId,
            vendorName: row.vendorName,
            billNo: row.billNo,
            billDate: row.billDate,
            dueDate: row.dueDate,
            status: row.status,
            currencyCode: row.currencyCode,
            amountCurrency: row.amountCurrency,
            amountHome: row.amountHome,
            amountDueHome: row.amountDueHome,
            current: row.current,
            days1to30: row.days1to30,
            days31to60: row.days31to60,
            days61to90: row.days61to90,
            days90plus: row.days90plus,
            sourcePlatform: row.sourcePlatform,
            sourceProgram: row.sourceProgram,
            sourceTransaction: row.sourceTransaction,
            cono: row.cono,
            divi: row.divi,
          }));
          await (tx as any).aPOpenBillSnapshot.createMany({ data: rowsToCreate, skipDuplicates: true });
          copied += rowsToCreate.length;
          if (batch.length < take) break;
        }
        return { copied, priorSnapshotDate: prior.snapshotDate };
      },
      { maxWait: 10000, timeout: 120000 }
    )
  );
}

async function saveAPOpenBillsNoFullPullsDeltaState(params: {
  companyId: string;
  snapshotDate: Date;
  frequency: 'daily' | 'weekly' | 'monthly';
  records: Record<string, unknown>[];
  context: { miProgram: string; transaction: string; cono?: string; divi?: string; resetSnapshot: boolean };
}): Promise<number> {
  const dayStart = startOfUtcDay(params.snapshotDate);
  if (params.context.resetSnapshot) {
    await resetAndSeedApOpenBillSnapshotFromPriorDay({
      companyId: params.companyId,
      snapshotDate: dayStart,
      frequency: params.frequency,
    });
  }

  const normalizeName = (value: string): string => String(value || '').trim().replace(/\s+/g, ' ');
  const normalizeBillNo = (value: unknown): string =>
    String(value || '')
      .trim()
      .replace(/\s+/g, '')
      .toUpperCase();
  const statusToken = (value: unknown): string =>
    String(value || '')
      .trim()
      .toLowerCase();
  const isClosedStatus = (token: string): boolean =>
    token.includes('closed') ||
    token.includes('paid') ||
    token.includes('void') ||
    token.includes('cancel') ||
    token.includes('settled') ||
    token.includes('history');

  type Candidate = {
    vendorId: string | null;
    vendorName: string;
    billNo: string;
    billDate: Date | null;
    dueDate: Date | null;
    status: string | null;
    currencyCode: string | null;
    amountCurrency: number | null;
    amountHome: number | null;
    amountDueHome: number;
    recordDate: Date | null;
  };

  const deduped = new Map<string, { candidate: Candidate; score: number; recordDateMs: number }>();
  const scoreCandidate = (c: Candidate): number =>
    (Number.isFinite(c.amountDueHome) && c.amountDueHome > 0 ? 4 : 0) +
    (c.billDate ? 1 : 0) +
    (c.dueDate ? 1 : 0) +
    (c.currencyCode ? 1 : 0) +
    (Number(c.amountHome || 0) > 0 ? 1 : 0);

  for (let idx = 0; idx < params.records.length; idx += 1) {
    const record = params.records[idx];
    const typeToken = String(pickString(record, ['Type', 'type']) || '').trim().toUpperCase();
    if (typeToken === 'P') continue;
    const vendorId = pickString(record, VENDOR_ID_KEYS) || null;
    const vendorNameRaw =
      pickString(record, ['UbVendName', 'VendaddrName', 'VendorName', ...VENDOR_NAME_KEYS]) ||
      (vendorId ? `Vendor ${vendorId}` : 'Unknown Vendor');
    const vendorName = normalizeName(vendorNameRaw);
    const billNo = normalizeBillNo(
      pickString(record, ['billNo', 'billNumber', 'invoiceNo', 'InvNum', 'voucher', 'Voucher', 'SINO'])
    );
    if (!vendorName || !billNo) continue;

    const amountDueHomeRaw = deriveApTrueOpenBalance(record);
    // Skip activity rows with no CSI remaining-balance field (do not invent from InvAmt).
    if (amountDueHomeRaw === null) continue;
    const amountDueHome = amountDueHomeRaw;
    const billDate = resolveApBillDateFromRecord(record);
    const dueDate = parseMaybeDate(pickString(record, ['dueDate', 'DUDT', 'DueDate', 'InvDate', 'DistDate'])) || null;
    const status = pickString(record, ['status', 'STAT']) || null;
    const currencyCode = pickString(record, ['currencyCode', 'currency', 'CUCD']) || null;
    const amountCurrency = pickNumber(record, ['amountCurrency', 'billAmount', 'InvAmt', 'CUAM']) || null;
    const amountHome = pickNumber(record, ['amountHome', 'homeAmount', 'InvAmt', 'ACAM']) || null;
    const recordDate = parseMaybeDate(pickString(record, ['RecordDate', 'recordDate', 'DistDate', 'InvDate', 'date'])) || null;

    const candidate: Candidate = {
      vendorId,
      vendorName,
      billNo,
      billDate,
      dueDate,
      status,
      currencyCode,
      amountCurrency: amountCurrency !== 0 ? amountCurrency : null,
      amountHome: amountHome !== 0 ? amountHome : null,
      amountDueHome,
      recordDate,
    };
    const key = `${vendorName.toLowerCase()}||${billNo}`;
    const existing = deduped.get(key);
    const recordDateMs = recordDate ? recordDate.getTime() : Number.NEGATIVE_INFINITY;
    const score = scoreCandidate(candidate);
    if (!existing) {
      deduped.set(key, { candidate, score, recordDateMs });
      continue;
    }
    const isNewer = recordDateMs > existing.recordDateMs;
    const isSameMomentBetter = recordDateMs === existing.recordDateMs && score >= existing.score;
    if (isNewer || isSameMomentBetter) deduped.set(key, { candidate, score, recordDateMs });
  }

  const openRows: Array<any> = [];
  const closedKeys: Array<{ vendorName: string; billNo: string }> = [];
  for (const { candidate } of Array.from(deduped.values())) {
    const token = statusToken(candidate.status);
    if (candidate.amountDueHome <= 0.0001 || isClosedStatus(token)) {
      closedKeys.push({ vendorName: candidate.vendorName, billNo: candidate.billNo });
      continue;
    }
    if (!isApDateWithinHistoryWindow(candidate.billDate)) continue;
    const buckets = getAgingBucketValuesFromDueDate(candidate.amountDueHome, candidate.dueDate || candidate.billDate || null, dayStart);
    openRows.push({
      id: randomUUID(),
      companyId: params.companyId,
      snapshotDate: dayStart,
      frequency: params.frequency,
      vendorId: candidate.vendorId,
      vendorName: candidate.vendorName,
      billNo: candidate.billNo,
      billDate: candidate.billDate,
      dueDate: candidate.dueDate,
      status: candidate.status || 'open',
      currencyCode: candidate.currencyCode,
      amountCurrency: candidate.amountCurrency,
      amountHome: candidate.amountHome,
      amountDueHome: candidate.amountDueHome,
      current: buckets.current || null,
      days1to30: buckets.days1to30 || null,
      days31to60: buckets.days31to60 || null,
      days61to90: buckets.days61to90 || null,
      days90plus: buckets.days90plus || null,
      sourcePlatform: 'INFOR_M3',
      sourceProgram: params.context.miProgram,
      sourceTransaction: params.context.transaction,
      cono: params.context.cono || null,
      divi: params.context.divi || null,
    });
  }

  const deleteChunkSize = 200;
  for (let i = 0; i < closedKeys.length; i += deleteChunkSize) {
    const chunk = closedKeys.slice(i, i + deleteChunkSize);
    const values = chunk.map((k) => Prisma.sql`(${k.billNo}, ${k.vendorName})`);
    await prisma.$executeRaw(Prisma.sql`
      WITH keys("billNo","vendorName") AS (VALUES ${Prisma.join(values)})
      DELETE FROM "APOpenBillSnapshot" s
      USING keys
      WHERE s."companyId" = ${params.companyId}
        AND s."frequency" = ${params.frequency}
        AND s."snapshotDate" = ${dayStart}
        AND s."billNo" = keys."billNo"
        AND s."vendorName" = keys."vendorName"
    `);
  }

  const upsertChunkSize = 200;
  for (let i = 0; i < openRows.length; i += upsertChunkSize) {
    const chunk = openRows.slice(i, i + upsertChunkSize);
    const values = chunk.map((row) => Prisma.sql`(
      ${row.id}, ${row.companyId}, ${row.snapshotDate}, ${row.frequency}, ${row.vendorId}, ${row.vendorName}, ${row.billNo},
      ${row.billDate}, ${row.dueDate}, ${row.status}, ${row.currencyCode},
      ${row.amountCurrency}, ${row.amountHome}, ${row.amountDueHome}, ${row.current}, ${row.days1to30}, ${row.days31to60}, ${row.days61to90}, ${row.days90plus},
      ${row.sourcePlatform}, ${row.sourceProgram}, ${row.sourceTransaction}, ${row.cono}, ${row.divi}
    )`);
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO "APOpenBillSnapshot" (
        "id","companyId","snapshotDate","frequency","vendorId","vendorName","billNo","billDate","dueDate","status","currencyCode",
        "amountCurrency","amountHome","amountDueHome","current","days1to30","days31to60","days61to90","days90plus",
        "sourcePlatform","sourceProgram","sourceTransaction","cono","divi"
      )
      VALUES ${Prisma.join(values)}
      ON CONFLICT ("companyId","frequency","snapshotDate","billNo","vendorName")
      DO UPDATE SET
        "vendorId" = COALESCE(EXCLUDED."vendorId", "APOpenBillSnapshot"."vendorId"),
        "billDate" = COALESCE(EXCLUDED."billDate", "APOpenBillSnapshot"."billDate"),
        "dueDate" = COALESCE(EXCLUDED."dueDate", "APOpenBillSnapshot"."dueDate"),
        "status" = COALESCE(EXCLUDED."status", "APOpenBillSnapshot"."status"),
        "currencyCode" = COALESCE(EXCLUDED."currencyCode", "APOpenBillSnapshot"."currencyCode"),
        "amountCurrency" = EXCLUDED."amountCurrency",
        "amountHome" = EXCLUDED."amountHome",
        "amountDueHome" = EXCLUDED."amountDueHome",
        "current" = EXCLUDED."current",
        "days1to30" = EXCLUDED."days1to30",
        "days31to60" = EXCLUDED."days31to60",
        "days61to90" = EXCLUDED."days61to90",
        "days90plus" = EXCLUDED."days90plus",
        "sourcePlatform" = EXCLUDED."sourcePlatform",
        "sourceProgram" = EXCLUDED."sourceProgram",
        "sourceTransaction" = EXCLUDED."sourceTransaction",
        "cono" = COALESCE(EXCLUDED."cono", "APOpenBillSnapshot"."cono"),
        "divi" = COALESCE(EXCLUDED."divi", "APOpenBillSnapshot"."divi")
    `);
  }

  await (prisma as any).aPOpenBillSnapshot.deleteMany({
    where: { companyId: params.companyId, frequency: params.frequency, snapshotDate: dayStart, amountDueHome: { lte: 0 } },
  });

  return openRows.length;
}

async function saveAPOpenBills(
  companyId: string,
  snapshotDate: Date,
  frequency: 'daily' | 'weekly' | 'monthly',
  records: Record<string, unknown>[],
  context: { miProgram: string; transaction: string; cono?: string; divi?: string }
): Promise<number> {
  await (prisma as any).aPOpenBillSnapshot.deleteMany({ where: { companyId, frequency, snapshotDate } });

  const rows = records
    .map((record, idx) => {
      const typeToken = String(pickString(record, ['Type', 'type']) || '').trim().toUpperCase();
      // Payments are not open bills. Remaining balance must come from CSI open-
      // balance fields (DerAmtBal / BalDue / etc.) — never InvAmt invent.
      if (typeToken === 'P') {
        return null;
      }
      const trueOpen = deriveApTrueOpenBalance(record);
      if (trueOpen === null || trueOpen <= 0.0001) {
        return null;
      }
      const vendorName = pickString(record, VENDOR_NAME_KEYS) || `Unknown Vendor ${idx + 1}`;
      const billNo =
        pickString(record, ['billNo', 'billNumber', 'invoiceNo', 'InvNum', 'voucher', 'Voucher', 'SINO']) ||
        `UNKNOWN-${idx + 1}`;
      const amountDueHome = trueOpen;
      const billDate = resolveApBillDateFromRecord(record);
      return {
        companyId,
        snapshotDate,
        frequency,
        vendorId: pickString(record, VENDOR_ID_KEYS),
        vendorName,
        billNo,
        billDate,
        dueDate: parseMaybeDate(pickString(record, ['dueDate', 'DUDT', 'DueDate', 'InvDate', 'DistDate'])),
        status: pickString(record, ['status', 'STAT']),
        currencyCode: pickString(record, ['currencyCode', 'currency', 'CUCD']),
        amountCurrency: pickNumber(record, ['amountCurrency', 'billAmount', 'InvAmt', 'CUAM']) || null,
        amountHome: pickNumber(record, ['amountHome', 'homeAmount', 'InvAmt', 'ACAM']) || null,
        amountDueHome,
        current: pickNumber(record, ['current', 'bucket0']) || null,
        days1to30: pickNumber(record, ['days1to30', 'bucket1']) || null,
        days31to60: pickNumber(record, ['days31to60', 'bucket2']) || null,
        days61to90: pickNumber(record, ['days61to90', 'bucket3']) || null,
        days90plus: pickNumber(record, ['days90plus', 'bucket4']) || null,
        sourcePlatform: 'INFOR_M3',
        sourceProgram: context.miProgram,
        sourceTransaction: context.transaction,
        cono: context.cono || null,
        divi: context.divi || null,
        sourceRecordDate: parseMaybeDate(pickString(record, ['RecordDate', 'recordDate', 'DistDate', 'InvDate', 'date'])),
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null)
    .filter((row) => {
      if (!row.vendorName || !row.billNo || !Number.isFinite(row.amountDueHome)) return false;
      if (!isApDateWithinHistoryWindow(row.billDate)) return false;
      if (Math.abs(Number(row.amountDueHome || 0)) <= 0.0001) return false;
      const statusToken = String(row.status || '')
        .trim()
        .toLowerCase();
      if (!statusToken) return true;
      return !(
        statusToken.includes('closed') ||
        statusToken.includes('paid') ||
        statusToken.includes('void') ||
        statusToken.includes('cancel') ||
        statusToken.includes('settled') ||
        statusToken.includes('history')
      );
    });

  if (!rows.length) {
    // No CSI remaining-balance rows — do not invent open bills from InvAmt lifecycle.
    return 0;
  }
  const deduped = new Map<
    string,
    { row: Omit<(typeof rows)[number], 'sourceRecordDate'>; sourceRecordDate: Date | null; score: number }
  >();
  const scoreRow = (row: (typeof rows)[number]): number =>
    (Number(row.amountDueHome || 0) !== 0 ? 4 : 0) +
    (row.billDate ? 1 : 0) +
    (row.dueDate ? 1 : 0) +
    (Number(row.amountHome || 0) !== 0 ? 1 : 0) +
    (Number(row.amountCurrency || 0) !== 0 ? 1 : 0);
  const normalizeDedupToken = (value: unknown): string =>
    String(value || '')
      .trim()
      .toLowerCase();
  for (const row of rows) {
    // Must align with DB unique key: (companyId, frequency, snapshotDate, billNo, vendorName)
    const key = `${normalizeDedupToken(row.vendorName)}||${normalizeDedupToken(row.billNo)}`;
    const existing = deduped.get(key);
    const nextScore = scoreRow(row);
    const existingDateMs = existing?.sourceRecordDate ? existing.sourceRecordDate.getTime() : Number.NEGATIVE_INFINITY;
    const nextDateMs = row.sourceRecordDate ? row.sourceRecordDate.getTime() : Number.NEGATIVE_INFINITY;
    const isNewer = nextDateMs > existingDateMs;
    const isSameMomentBetterScore = nextDateMs === existingDateMs && nextScore >= (existing?.score || 0);
    if (!existing || isNewer || isSameMomentBetterScore) {
      const { sourceRecordDate, ...persistableRow } = row;
      deduped.set(key, { row: persistableRow, sourceRecordDate: sourceRecordDate || null, score: nextScore });
    }
  }

  const finalRows = Array.from(deduped.values()).map((entry) => entry.row);
  if (!finalRows.length) return 0;
  const BATCH_SIZE = 2000;
  for (let i = 0; i < finalRows.length; i += BATCH_SIZE) {
    const batch = finalRows.slice(i, i + BATCH_SIZE);
    await (prisma as any).aPOpenBillSnapshot.createMany({ data: batch, skipDuplicates: true });
  }
  return finalRows.length;
}

/**
 * Persist AP voucher-header events from SLVCHHDRS into `APTransactionFact`.
 * Each voucher is stored once (upsert by companyId+voucher+vouchSeq+transType).
 *
 * `normalizedAmount` follows AP liability convention:
 *   VOUCHER/DEBIT  → +amount (AP increases, you owe more)
 *   CREDIT MEMO    → −amount (AP decreases)
 */
/**
 * AP equivalent of getArSourceItemId.
 *
 * A voucher is routinely settled by several partial payments that all carry the
 * same voucher+vouchSeq, so payment lines need their own identity. Without it
 * both the in-memory dedupe and the (voucher, vouchSeq, transType,
 * sourceItemId) NULLS NOT DISTINCT index collapse them into a single row:
 * Atlantic's 1,133 CSI payment rows were persisting as 575 facts, silently
 * discarding half the payments and leaving settled vouchers open in the aging.
 */
function getApSourceItemId(record: Record<string, unknown>): string {
  const sourceId = pickString(record, [
    '_ItemId',
    'ItemId',
    'itemId',
    'RowPointer',
    'rowPointer',
    '_RowPointer',
  ]);
  if (sourceId) return sourceId;

  // Deterministic fallback for extracts that omit a row identity, so a replay
  // lands on the same key instead of inserting a second copy of the payment.
  return [
    pickString(record, ['Voucher', 'voucher']),
    pickString(record, ['VouchSeq', 'vouchSeq']),
    pickString(record, ['Type', 'type']),
    pickString(record, ['CheckNum', 'checkNum']),
    pickString(record, ['DistDate', 'distDate']),
    pickString(record, ['RecordDate', 'recordDate']),
    pickString(record, ['AmtPaid', 'amtPaid']),
    pickString(record, ['InvAmt', 'invAmt']),
  ]
    .map((part) => String(part || '').trim())
    .join('|');
}

function isVoucherHeaderRecord(record: Record<string, unknown>): boolean {
  const itemId = pickString(record, ['_ItemId', 'ItemId', 'itemId']);
  return /^PBT=\[vch_hdr\]/i.test(String(itemId || '').trim());
}

async function saveAPTransactionFacts(
  companyId: string,
  records: Record<string, unknown>[]
): Promise<number> {
  if (records.length === 0) return 0;
  const delegate = (prisma as any).aPTransactionFact;
  if (!delegate) return 0;

  const AP_TYPE_SIGN: Record<string, number> = {
    v: 1,   // voucher (invoice) → AP increases
    d: 1,   // debit memo → AP increases
    c: -1,  // credit memo → AP decreases
    p: -1,  // payment → AP decreases (InvAmt is typically positive face amount)
    a: 1,   // adjustment → keep original sign (sign * invAmt preserves negative adjustments)
  };

  const rows: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();

  for (const record of records) {
    const voucher = pickString(record, ['Voucher', 'voucher']);
    if (!voucher) continue;
    const rawType = String(pickString(record, ['Type', 'type']) || 'V').trim().toLowerCase();
    const transType = rawType || 'v';
    const sign = AP_TYPE_SIGN[transType] ?? 1;
    // A vch_hdr Type=A row carries the voucher's full adjusted total, not the
    // adjustment, so booking it re-opens a settled voucher. The genuine
    // adjustment arrives on the aptrxp Type=A row. Atlantic carried 204 of
    // these worth +$4.1M against $341K books AP.
    if (transType === 'a' && isVoucherHeaderRecord(record)) continue;
    const vouchSeq = pickString(record, ['VouchSeq', 'vouchSeq']) || '0';
    const isPaymentLike = transType === 'p' || transType === 'a';
    // Only payment-like rows get a per-line identity. Type=V stays null so the
    // voucher rows SLVchHdrs and SLAptrxps both report still collapse onto one
    // another through the NULLS NOT DISTINCT index instead of double-counting
    // every invoice.
    const sourceItemId = isPaymentLike ? getApSourceItemId(record) || null : null;
    const dedupKey = `${voucher}|${vouchSeq}|${transType}|${sourceItemId || ''}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    // CSI Type=P (and sometimes A) rows often carry InvAmt=0 with the real
    // payment on AmtPaid. Requiring InvAmt alone dropped every payment after
    // ~2026-04-20 for Atlantic and left the aging-rule without Type=P events.
    const invAmtRaw = pickNumber(record, ['InvAmt', 'invAmt', 'InvoiceAmount']);
    const paidAmtRaw = pickNumber(record, [
      'AmtPaid',
      'amtPaid',
      'paidAmountHome',
      'paidAmount',
      'UbPayment',
      'ACAM',
      'PYAM',
    ]);
    // A CSI payment row repeats the voucher's face value on InvAmt and carries
    // the amount actually applied on AmtPaid. Preferring InvAmt booked every
    // installment at full invoice value, so a voucher settled in two payments
    // was credited twice over — the source of the ~2x payment overstatement
    // that disqualified the aging-rule reconstruction.
    const invAmt = (() => {
      if (transType === 'p' && Number.isFinite(paidAmtRaw) && paidAmtRaw !== 0) return paidAmtRaw;
      if (Number.isFinite(invAmtRaw) && invAmtRaw !== 0) return invAmtRaw;
      if (isPaymentLike && Number.isFinite(paidAmtRaw) && paidAmtRaw !== 0) return paidAmtRaw;
      return 0;
    })();
    if (!Number.isFinite(invAmt) || invAmt === 0) continue;

    const inWorkflow = pickString(record, ['InWorkflow', 'inWorkflow']);
    if (inWorkflow === '1') continue;

    const distDateRaw = parseMaybeDate(pickString(record, ['DistDate', 'distDate']));
    const invDateRaw = parseMaybeDate(pickString(record, ['InvDate', 'invDate']));
    const recordDateRaw = parseMaybeDate(pickString(record, ['RecordDate', 'recordDate']));
    // Prefer DistDate for payments; fall back to RecordDate when InvDate is the
    // original voucher date (common on Type=P) so payments land on the pay day.
    const resolvedDate =
      distDateRaw ||
      (isPaymentLike ? recordDateRaw || invDateRaw : invDateRaw || recordDateRaw);
    // Vouchers reach us through SLVchHdrs, which runs deeper than the
    // SLAptrxps payment feed's AP_MIN_BILL_DATE floor. Admitting an invoice
    // whose payment the source will never send leaves it open forever:
    // Atlantic carried 436 such vouchers worth $2.7M dated 2022 through May
    // 2023, while every year with payment coverage reconciled to zero. Hold
    // the event store to the window where both sides of the ledger exist.
    // The floor bounds vouchers only: a prepayment can be dated well before
    // the voucher it settles (Atlantic voucher 13521 was paid 2022-09-09 and
    // billed 2023-08-31), and dropping it leaves that voucher open forever.
    // Settlements only count against a voucher that exists, so admitting them
    // cannot reopen pre-floor history.
    if (!resolvedDate) continue;
    if (!isPaymentLike && resolvedDate.getTime() < AP_MIN_BILL_DATE.getTime()) continue;
    const eventDate = startOfUtcDay(resolvedDate);

    // A negative AmtPaid is a voided payment or a refund on a credit voucher
    // and raises AP; forcing every payment negative left 63 Atlantic vouchers
    // over-settled by $221K. Credits still always reduce AP.
    const normalizedAmount =
      transType === 'p'
        ? Number.isFinite(paidAmtRaw) && paidAmtRaw !== 0
          ? -paidAmtRaw
          : -Math.abs(invAmt)
        : transType === 'c'
        ? -Math.abs(invAmt)
        : sign * invAmt;

    rows.push({
      companyId,
      eventDate,
      recordDate: recordDateRaw ? startOfUtcDay(recordDateRaw) : null,
      // ApAcct is requested in SL_VCHHDRS_SAFE_PROPERTIES and the saved
      // connection-config endpointPath URLs (see tmp/update-slvchhdrs-properties.ts).
      // When CSI returns the property, this populates apAcct so the AP roll-forward
      // can filter strictly by AP account. For rows ingested before that fix, see
      // tmp/backfill-ap-acct.ts which derives apAcct from the credit-side GL APV
      // journal entry (restricted to AP-class accounts ^3[0-9]+$).
      apAcct: pickString(record, ['ApAcct', 'apAcct']) || null,
      vendorId: pickString(record, ['VendNum', 'vendNum', 'vendorId']) || null,
      vendorName:
        pickString(record, ['VadName', 'vadName', 'VendaddrName', 'UbVendName', 'vendorName']) || null,
      voucher,
      vouchSeq,
      invoiceNum: pickString(record, ['InvNum', 'invNum']) || null,
      invoiceDate: invDateRaw ? startOfUtcDay(invDateRaw) : null,
      distDate: distDateRaw ? startOfUtcDay(distDateRaw) : null,
      transType: transType.toUpperCase(),
      invoiceAmount: Math.abs(invAmt),
      normalizedAmount,
      exchangeRate: pickNumber(record, ['ExchRate', 'exchRate']) || null,
      termsCode: pickString(record, ['TermsCode', 'termsCode']) || null,
      sourcePlatform: 'INFOR_CSI',
      sourceItemId,
    });
  }

  if (rows.length === 0) return 0;

  // SLAptrx*/SLVchHdrs often omit VadName while VendNum is present. Fill from
  // VendorSnapshot so aging/vendor tables do not collapse into "Unknown Vendor".
  const missingVendorIds = Array.from(
    new Set(
      rows
        .filter((row) => !String(row.vendorName || '').trim() && String(row.vendorId || '').trim())
        .map((row) => String(row.vendorId).trim())
    )
  );
  if (missingVendorIds.length) {
    const vendorSnapshots = await prisma.vendorSnapshot.findMany({
      where: { companyId, vendorId: { in: missingVendorIds } },
      select: { vendorId: true, vendorName: true, snapshotDate: true },
      orderBy: { snapshotDate: 'desc' },
    });
    const nameByVendorId = new Map<string, string>();
    for (const snap of vendorSnapshots) {
      const vid = String(snap.vendorId || '').trim();
      const vname = String(snap.vendorName || '').trim();
      if (!vid || !vname || nameByVendorId.has(vid)) continue;
      nameByVendorId.set(vid, vname);
    }
    for (const row of rows) {
      if (String(row.vendorName || '').trim()) continue;
      const vid = String(row.vendorId || '').trim();
      const enriched = vid ? nameByVendorId.get(vid) : null;
      if (enriched) row.vendorName = enriched;
    }
  }

  let created = 0;
  const BATCH_SIZE = 500;
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const batch = rows.slice(i, i + BATCH_SIZE);
    const result = await delegate.createMany({ data: batch, skipDuplicates: true });
    created += result?.count ?? batch.length;
  }
  return created;
}

/**
 * AR equivalent of saveAPTransactionFacts. Writes one ARTransactionFact row
 * per SLArtrans event (Type=I/P/C/D). Sign normalization matches the
 * read-side helper:
 *   I, D -> +Amount (increases AR)
 *   P, C -> -Amount (reduces AR)
 *
 * Idempotent via the (companyId, coNum, customerId, invoiceNum, invSeq,
 * transType, sourceItemId) NULLS NOT DISTINCT unique index — re-syncing the
 * same SLArtrans rows is safe.
 */
async function saveARTransactionFacts(
  companyId: string,
  records: Record<string, unknown>[]
): Promise<number> {
  if (records.length === 0) return 0;
  const delegate = (prisma as any).aRTransactionFact;
  if (!delegate) return 0;

  // Default AR control account for tenants where SLArtrans does not return Acct.
  // Today both Infor CSI tenants use 11100; can be made configurable later.
  const AR_ACCT_DEFAULT = '11100';

  const rows: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();

  for (const record of records) {
    const tt = String(pickString(record, ['Type', 'type']) || '').trim().toUpperCase();
    if (!['I', 'P', 'C', 'D'].includes(tt)) continue;

    const originalInvoiceNum = pickString(record, ['InvNum', 'invNum']);
    const applyToInvNum = pickString(record, ['ApplyToInvNum', 'applyToInvNum']);
    // Payments, credits, and debits must reduce/increase the invoice they
    // apply to—not their own transaction reference.
    const invoiceNum = tt === 'I' ? originalInvoiceNum : applyToInvNum || originalInvoiceNum;
    if (!invoiceNum) continue;

    const invSeq = pickString(record, ['InvSeq', 'invSeq']) || '0';
    const coNum = pickString(record, ['CoNum', 'coNum']);
    const customerId = pickString(record, ['CustNum', 'custNum']);
    const sourceItemId = getArSourceItemId(record);
    const dedupKey = `${coNum || ''}|${customerId || ''}|${invoiceNum}|${invSeq}|${tt}|${sourceItemId || ''}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const amountRaw = pickNumber(record, ['Amount', 'amount']);
    if (!Number.isFinite(amountRaw) || amountRaw === 0) continue;
    // CSI's invoice posting includes charges beyond the line amount.
    // SLArtrans repeats invoice tax fields on payment/credit/debit rows, whose
    // Amount already represents the posted adjustment. Only invoice rows may
    // therefore be grossed up with the separate charge fields.
    const additionalArCharges =
      tt === 'I'
        ? [
            pickNumber(record, ['SalesTax', 'salesTax']),
            pickNumber(record, ['SalesTax2', 'salesTax2']),
            pickNumber(record, ['Freight', 'freight']),
            pickNumber(record, ['MiscCharges', 'miscCharges']),
          ].reduce((total, value) => total + Math.abs(Number.isFinite(value) ? value : 0), 0)
        : 0;
    const grossArAmount = Math.abs(amountRaw) + additionalArCharges;

    const invDateRaw = parseMaybeDate(pickString(record, ['InvDate', 'invDate']));
    const recordDateRaw = parseMaybeDate(pickString(record, ['RecordDate', 'recordDate']));
    const dueDateRaw = parseMaybeDate(pickString(record, ['DueDate', 'dueDate']));
    const resolvedDate = invDateRaw || recordDateRaw;
    if (!resolvedDate || resolvedDate.getTime() < Date.UTC(2023, 0, 1)) continue;

    const sign = (tt === 'P' || tt === 'C') ? -1 : 1;
    const normalized = sign * grossArAmount;

    rows.push({
      companyId,
      eventDate: startOfUtcDay(resolvedDate),
      recordDate: recordDateRaw ? startOfUtcDay(recordDateRaw) : null,
      arAcct: pickString(record, ['Acct', 'acct']) || AR_ACCT_DEFAULT,
      customerId: customerId || null,
      customerName:
        pickString(record, ['DerCustName', 'derCustName']) ||
        pickString(record, ['UbCustName', 'ubCustName']) ||
        pickString(record, ['CadName', 'cadName']) ||
        null,
      invoiceNum,
      invSeq,
      coNum: coNum || null,
      applyToInvNum: applyToInvNum || null,
      transType: tt,
      invoiceDate: invDateRaw ? startOfUtcDay(invDateRaw) : null,
      dueDate: dueDateRaw ? startOfUtcDay(dueDateRaw) : null,
      amount: grossArAmount,
      normalizedAmount: normalized,
      currencyCode: pickString(record, ['CurrCode', 'currCode']) || null,
      payType: pickString(record, ['PayType', 'payType']) || null,
      sourcePlatform: 'INFOR_CSI',
      sourceProgram: 'SLArtrans',
      sourceItemId: sourceItemId || null,
    });
  }

  if (rows.length === 0) return 0;

  let created = 0;
  const BATCH_SIZE = 500;
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const batch = rows.slice(i, i + BATCH_SIZE);
    const result = await delegate.createMany({ data: batch, skipDuplicates: true });
    created += result?.count ?? batch.length;
  }
  return created;
}

/**
 * Stable natural-key hash for an APPaymentFact row. Mirrors the SQL backfill
 * in 20260420180000_dedupe_ap_payment_fact_natural_key/migration.sql so that
 * Postgres' `APPaymentFact_companyId_sourceItemId_key` unique index (with
 * NULLS NOT DISTINCT) can collapse repeat-sync inserts.
 *
 * Format: md5( paymentDateUtc 'YYYY-MM-DD' | vendorName | billNo | amount )
 */
function computeApPaymentSourceItemId(input: {
  paymentDate: Date;
  vendorName: string | null | undefined;
  billNo: string | null | undefined;
  paidAmountHome: number;
}): string {
  const datePart = input.paymentDate.toISOString().slice(0, 10);
  const vendorPart = (input.vendorName || '').toString();
  const billPart = (input.billNo || '').toString();
  // Match Postgres ROUND(numeric, 2) + 'FM999999999999990.00' formatting.
  const amountPart = (Math.round(Number(input.paidAmountHome) * 100) / 100).toFixed(2);
  return createHash('md5')
    .update(`${datePart}|${vendorPart}|${billPart}|${amountPart}`)
    .digest('hex');
}

async function saveAPPayments(
  companyId: string,
  records: Record<string, unknown>[],
  context: { miProgram: string; transaction: string; cono?: string; divi?: string }
): Promise<number> {
  // Stage 1: pull each Infor record into a normalized row shape and compute
  // the natural-key sourceItemId. Drop rows we couldn't normalize.
  const stagedRows = records
    .map((record, idx) => {
      const typeToken = String(pickString(record, ['Type', 'type']) || '').trim().toUpperCase();
      // APTransactionFact is the sole ledger for Type=A adjustments. Writing
      // an adjustment into APPaymentFact as well makes the aging reconstruction
      // subtract it twice. Only Type=P represents a supplemental payment fact.
      if (typeToken !== 'P') return null;
      // Use the same accounting-date precedence as APTransactionFact. Never
      // derive the payment date from the invoice date or ingestion timestamp.
      const paymentDate =
        parseMaybeDate(pickString(record, ['DistDate', 'distDate'])) ||
        parseMaybeDate(pickString(record, ['RecordDate', 'recordDate']));
      if (!paymentDate) return null;
      if (!isApDateWithinHistoryWindow(paymentDate)) return null;
      const vendorName =
        pickString(record, ['UbVendName', 'VendaddrName', 'VendorName', ...VENDOR_NAME_KEYS]) || `Unknown Vendor ${idx + 1}`;
      const paidAmountHome = pickNumber(
        record,
        typeToken === 'P' || typeToken === 'A'
          ? [
              'paidAmountHome',
              'paidAmount',
              'AmtPaid',
              'UbPayment',
              'InvAmt',
              'DerDomAmtApplied',
              'DerForAmtApplied',
              'DomCheckAmt',
              'ForCheckAmt',
              'DerDomCheckAmount',
              'amount',
              'ACAM',
              'PYAM',
            ]
          : [
              'paidAmountHome',
              'paidAmount',
              'AmtPaid',
              'UbPayment',
              'DerDomAmtApplied',
              'DerForAmtApplied',
              'DomCheckAmt',
              'ForCheckAmt',
              'DerDomCheckAmount',
              'amount',
              'ACAM',
              'PYAM',
            ]
      );
      if (!Number.isFinite(paidAmountHome) || Math.abs(paidAmountHome) <= 0.0001) return null;
      const billNo = pickString(record, [
        'billNo',
        'billNumber',
        'invoiceNo',
        'InvNum',
        'Voucher',
        'voucher',
        'SINO',
      ]);
      const sourceItemId = computeApPaymentSourceItemId({
        paymentDate,
        vendorName,
        billNo,
        paidAmountHome: Math.abs(paidAmountHome),
      });
      return {
        companyId,
        paymentDate,
        vendorId: pickString(record, VENDOR_ID_KEYS),
        vendorName,
        billNo,
        currencyCode: pickString(record, ['currencyCode', 'currency', 'CUCD']),
        paidAmountCurrency: pickNumber(record, ['paidAmountCurrency', 'CUAM']) || null,
        paidAmountHome: Math.abs(paidAmountHome),
        sourcePlatform: 'INFOR_M3',
        sourceItemId,
        sourceProgram: context.miProgram,
        sourceTransaction: context.transaction,
        cono: context.cono || null,
        divi: context.divi || null,
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);

  if (!stagedRows.length) return 0;

  // Stage 2: dedupe within the batch by sourceItemId. The DB unique index
  // would catch these via skipDuplicates anyway, but pre-deduping keeps the
  // insert payload small (single sync run can yield thousands of internal
  // duplicates from a SLAptrxps full pull replaying the same voucher).
  const uniqueRows = Array.from(
    new Map(stagedRows.map((row) => [row.sourceItemId, row])).values()
  );

  // Stage 3: insert with skipDuplicates so the unique index suppresses any
  // rows that already exist in the table from a prior sync.
  const result = await (prisma as any).aPPaymentFact.createMany({
    data: uniqueRows,
    skipDuplicates: true,
  });
  return result?.count ?? uniqueRows.length;
}

const PRIOR_ORDER_LINE_BASELINE_LOOKBACK_DAYS = 45;

/**
 * QtyInvoiced on an order line is cumulative, so daily sales are the change
 * since the most recent earlier order-line pull. Returns null when no earlier
 * pull exists; treating a missing baseline as zero books every line's lifetime
 * invoiced quantity into a single day.
 */
async function loadPriorOrderLineInvoicedBaseline(
  companyId: string,
  snapshotDate: Date,
  lineKey: (record: Record<string, unknown>) => string
): Promise<Map<string, { qtyInvoiced: number; qtyShipped: number }> | null> {
  const snapshotDay = startOfUtcDay(snapshotDate);
  const lookbackStart = new Date(snapshotDay);
  lookbackStart.setUTCDate(lookbackStart.getUTCDate() - PRIOR_ORDER_LINE_BASELINE_LOOKBACK_DAYS);
  const where = {
    companyId,
    platform: { in: ['INFOR_M3', 'INFOR_CSI'] },
    miProgram: { in: ['SLCOITEMS', 'SLCoitems'] },
  };
  const prior = await (prisma as any).inforRawRecord.findFirst({
    where: { ...where, businessDate: { gte: lookbackStart, lt: snapshotDay } },
    orderBy: { businessDate: 'desc' },
    select: { businessDate: true },
  });
  if (!prior?.businessDate) return null;

  const prevRows = await (prisma as any).inforRawRecord.findMany({
    where: { ...where, businessDate: prior.businessDate },
    select: { payload: true },
    take: 300000,
  });
  const prevByLine = new Map<string, { qtyInvoiced: number; qtyShipped: number }>();
  for (const row of prevRows as any[]) {
    const payload = asRawRecordPayload(row.payload);
    if (!payload) continue;
    prevByLine.set(lineKey(payload), {
      qtyInvoiced: pickNumber(payload, ['QtyInvoiced', 'qtyInvoiced']),
      qtyShipped: pickNumber(payload, ['QtyShipped', 'qtyShipped']),
    });
  }
  return prevByLine.size > 0 ? prevByLine : null;
}

async function saveCustomerSales(
  companyId: string,
  snapshotDate: Date,
  frequency: 'daily' | 'weekly' | 'monthly',
  todayRecords: Record<string, unknown>[],
  orderCustomerLookup: Map<string, { customerId: string | null; customerName: string; orderDate: Date | null }>
): Promise<number> {
  // Order-line QtyInvoiced deltas depend on which re-pull is stored per day;
  // posted invoice lines own the daily snapshot whenever they exist.
  if (frequency === 'daily' && (await companyHasInvoiceLineFacts(companyId))) return 0;
  await prisma.customerSalesSnapshot.deleteMany({ where: { companyId, frequency, snapshotDate } });

  const lineKey = (r: Record<string, unknown>) => {
    const coNum = normalizeOrderJoinKey(pickString(r, ['CoNum', 'CONUM', 'coNum']));
    const coLine = String(pickString(r, ['CoLine', 'COLINE', 'coLine']) || '0').trim();
    const coRelease = String(pickString(r, ['CoRelease', 'CORELEASE', 'coRelease']) || '0').trim();
    return `${coNum}|${coLine}|${coRelease}`;
  };

  const prevByLine = await loadPriorOrderLineInvoicedBaseline(companyId, snapshotDate, lineKey);
  if (!prevByLine) {
    console.warn('[infor] customer sales skipped: no prior order-line baseline', {
      companyId,
      snapshotDate: snapshotDate.toISOString().slice(0, 10),
    });
    return 0;
  }

  const custItemCostLookup = new Map<string, number>();
  const custItemMasterRows = await (prisma as any).inforRawRecord.findMany({
    where: {
      companyId,
      platform: { in: ['INFOR_M3', 'INFOR_CSI'] },
      businessDate: startOfUtcDay(snapshotDate),
      miProgram: { in: ['SLItems', 'SLITEMS'] },
    },
    select: { payload: true },
    take: 300000,
  });
  for (const row of custItemMasterRows as any[]) {
    const payload = asRawRecordPayload(row.payload);
    if (!payload) continue;
    const itemCode = String(pickString(payload, ['Item', 'item', 'ITNO']) || '').trim();
    if (!itemCode) continue;
    const unitCost = pickNumber(payload, ['CurUCost', 'CurMatCost', 'CurMatlCost', 'AvgUCost']);
    if (unitCost > 0) custItemCostLookup.set(itemCode, unitCost);
  }

  const customerAgg = new Map<string, {
    customerId: string | null;
    customerName: string;
    revenue: number;
    cogs: number;
    invoiceCount: number;
  }>();

  for (const record of todayRecords) {
    const key = lineKey(record);
    const todayInvoiced = pickNumber(record, ['QtyInvoiced', 'qtyInvoiced']);
    const prev = prevByLine.get(key);
    const prevInvoiced = prev?.qtyInvoiced ?? 0;
    const delta = todayInvoiced - prevInvoiced;
    if (delta <= 0) continue;

    const price = pickNumber(record, SALES_UNIT_PRICE_KEYS);
    let cost = pickNumber(record, ['Cost', 'MatlCost', ...SALES_UNIT_COST_KEYS]);
    if (cost <= 0) {
      const itemCode = String(pickString(record, ['Item', 'item', 'ITNO']) || '').trim();
      cost = custItemCostLookup.get(itemCode) ?? 0;
    }
    const revenue = delta * price;
    const lineCogs = delta * cost;

    const coNum = normalizeOrderJoinKey(pickString(record, ['CoNum', 'CONUM', 'coNum']));
    const custInfo = orderCustomerLookup.get(coNum);
    const customerName = custInfo?.customerName || 'Unknown Customer';
    const customerId = custInfo?.customerId || null;
    const aggKey = `${customerId || ''}|${customerName.toLowerCase()}`;

    const existing = customerAgg.get(aggKey);
    if (existing) {
      existing.revenue += revenue;
      existing.cogs += lineCogs;
      existing.invoiceCount += 1;
    } else {
      customerAgg.set(aggKey, {
        customerId,
        customerName,
        revenue,
        cogs: lineCogs,
        invoiceCount: 1,
      });
    }
  }

  const rows = Array.from(customerAgg.values())
    .filter((row) => row.customerName && row.revenue > 0)
    .map((row) => ({
      companyId,
      snapshotDate,
      frequency,
      customerId: row.customerId,
      customerName: row.customerName,
      revenue: row.revenue,
      cogs: row.cogs,
      grossMargin: row.revenue - row.cogs,
      grossMarginPct: row.revenue > 0 ? ((row.revenue - row.cogs) / row.revenue) * 100 : null,
      invoiceCount: row.invoiceCount,
      avgInvoiceSize: row.invoiceCount > 0 ? row.revenue / row.invoiceCount : null,
    }));

  if (rows.length === 0) return 0;
  await prisma.customerSalesSnapshot.createMany({ data: rows });
  return rows.length;
}

async function saveProductSales(
  companyId: string,
  snapshotDate: Date,
  frequency: 'daily' | 'weekly' | 'monthly',
  records: Record<string, unknown>[]
): Promise<number> {
  const looksLikeItemCode = (value: string): boolean =>
    /[A-Za-z]/.test(value) || value.includes('-') || value.includes('/') || value.includes('_');
  const canonicalItemCode = (record: Record<string, unknown>): string | null => {
    const candidates = [
      pickString(record, ['Item']),
      pickString(record, ['ITNO']),
      pickString(record, ['itemCode']),
      pickString(record, ['itemId']),
      pickString(record, ['sku']),
    ]
      .map((v) => String(v || '').trim())
      .filter(Boolean);
    if (candidates.length === 0) return null;
    const preferred = candidates.find((value) => looksLikeItemCode(value)) || candidates[0];
    return preferred || null;
  };
  if (frequency === 'daily' && (await companyHasInvoiceLineFacts(companyId))) return 0;
  await prisma.productSalesSnapshot.deleteMany({ where: { companyId, frequency, snapshotDate } });

  const lineKey = (r: Record<string, unknown>) => {
    const coNum = normalizeOrderJoinKey(pickString(r, ['CoNum', 'CONUM', 'coNum']));
    const coLine = String(pickString(r, ['CoLine', 'COLINE', 'coLine']) || '0').trim();
    const coRelease = String(pickString(r, ['CoRelease', 'CORELEASE', 'coRelease']) || '0').trim();
    return `${coNum}|${coLine}|${coRelease}`;
  };

  const prevByLine = await loadPriorOrderLineInvoicedBaseline(companyId, snapshotDate, lineKey);
  if (!prevByLine) {
    console.warn('[infor] product sales skipped: no prior order-line baseline', {
      companyId,
      snapshotDate: snapshotDate.toISOString().slice(0, 10),
    });
    return 0;
  }

  const itemCostLookup = new Map<string, number>();
  const itemMasterRows = await (prisma as any).inforRawRecord.findMany({
    where: {
      companyId,
      platform: { in: ['INFOR_M3', 'INFOR_CSI'] },
      businessDate: startOfUtcDay(snapshotDate),
      miProgram: { in: ['SLItems', 'SLITEMS'] },
    },
    select: { payload: true },
    take: 300000,
  });
  for (const row of itemMasterRows as any[]) {
    const payload = asRawRecordPayload(row.payload);
    if (!payload) continue;
    const itemCode = String(pickString(payload, ['Item', 'item', 'ITNO']) || '').trim();
    if (!itemCode) continue;
    const unitCost = pickNumber(payload, ['CurUCost', 'CurMatCost', 'CurMatlCost', 'AvgUCost']);
    if (unitCost > 0) itemCostLookup.set(itemCode, unitCost);
  }

  const itemAgg = new Map<string, {
    itemId: string | null;
    itemName: string;
    sku: string | null;
    quantitySold: number;
    revenue: number;
    cogs: number;
  }>();

  for (const record of records) {
    const key = lineKey(record);
    const todayInvoiced = pickNumber(record, ['QtyInvoiced', 'qtyInvoiced']);
    const prev = prevByLine.get(key);
    const prevInvoiced = prev?.qtyInvoiced ?? 0;
    const delta = todayInvoiced - prevInvoiced;
    if (delta <= 0) continue;

    const price = pickNumber(record, SALES_UNIT_PRICE_KEYS);
    let cost = pickNumber(record, ['Cost', 'MatlCost', ...SALES_UNIT_COST_KEYS]);
    if (cost <= 0) {
      const itemCode = String(pickString(record, ['Item', 'item', 'ITNO']) || '').trim();
      cost = itemCostLookup.get(itemCode) ?? 0;
    }
    const revenue = delta * price;
    const lineCogs = delta * cost;

    const itemCode = canonicalItemCode(record);
    const itemName = pickString(record, ['itemName', 'name', 'ITDS', 'Description', 'Item']) || 'Unknown Item';
    const aggKey = itemCode || itemName;
    if (!aggKey) continue;

    const existing = itemAgg.get(aggKey);
    if (existing) {
      existing.quantitySold += delta;
      existing.revenue += revenue;
      existing.cogs += lineCogs;
    } else {
      itemAgg.set(aggKey, {
        itemId: itemCode,
        itemName,
        sku: itemCode,
        quantitySold: delta,
        revenue,
        cogs: lineCogs,
      });
    }
  }

  const rows = Array.from(itemAgg.values())
    .filter((item) => item.itemName && item.revenue > 0)
    .map((item) => {
      const grossMargin = item.revenue - item.cogs;
      return {
        companyId,
        snapshotDate,
        frequency,
        itemId: item.itemId,
        itemName: item.itemName,
        sku: item.sku,
        quantitySold: item.quantitySold,
        revenue: item.revenue,
        cogs: item.cogs,
        grossMargin,
        grossMarginPct: item.revenue > 0 ? (grossMargin / item.revenue) * 100 : null,
      };
    });

  if (rows.length === 0) return 0;
  await prisma.productSalesSnapshot.createMany({ data: rows });
  return rows.length;
}

async function saveInventory(
  companyId: string,
  snapshotDate: Date,
  frequency: 'daily' | 'weekly' | 'monthly',
  records: Record<string, unknown>[]
): Promise<number> {
  const looksLikeItemCode = (value: string): boolean =>
    /[A-Za-z]/.test(value) || value.includes('-') || value.includes('/') || value.includes('_');
  const canonicalItemCode = (record: Record<string, unknown>): string | null => {
    const candidates = [
      pickString(record, ['Item']),
      pickString(record, ['ITNO']),
      pickString(record, ['itemCode']),
      pickString(record, ['itemId']),
      pickString(record, ['sku']),
    ]
      .map((v) => String(v || '').trim())
      .filter(Boolean);
    if (candidates.length === 0) return null;
    const preferred = candidates.find((value) => looksLikeItemCode(value)) || candidates[0];
    return preferred || null;
  };
  await prisma.inventorySnapshot.deleteMany({ where: { companyId, frequency, snapshotDate } });
  const rows = records
    .map((record) => {
      const qtyOnHand = pickNumber(record, ['qtyOnHand', 'quantity', 'QTY', 'onHand', 'DerQtyOnHand', 'iwvQtyOnHand', 'ITWHQtyOnHand']);
      const avgCost = pickNumber(record, ['avgCost', 'cost', 'averageCost', 'UnitCost', 'AvgUCost', 'CurUCost', 'DerUnitCost']);
      const assetValue = pickNumber(record, ['assetValue', 'value', 'inventoryValue', 'UbValue', 'DerExtValue']) || qtyOnHand * avgCost;
      const itemCode = canonicalItemCode(record);
      return {
        companyId,
        snapshotDate,
        frequency,
        itemId: itemCode,
        itemName: pickString(record, ['itemName', 'name', 'ITDS', 'Description', 'Item']) || 'Unknown Item',
        sku: itemCode,
        warehouse: pickString(record, ['warehouse', 'Warehouse', 'WHLO', 'Whse', 'ITWHWhse', 'MfgWhse', 'SupplyWhse']),
        bin: pickString(record, ['bin', 'Bin', 'BANO', 'UbLocation', 'BflushLoc']),
        lot: pickString(record, ['lot', 'Lot', 'LOT', 'UbLotNumber', 'LotNum']),
        qtyOnHand,
        assetValue,
        avgCost: avgCost || null,
      };
    })
    .filter((row) => row.itemName);

  if (rows.length === 0) return 0;
  await prisma.inventorySnapshot.createMany({ data: rows });
  return rows.length;
}

async function saveVendorSnapshots(
  companyId: string,
  snapshotDate: Date,
  frequency: 'daily' | 'weekly' | 'monthly',
  records: Record<string, unknown>[],
  context: {
    miProgram: string;
    transaction: string;
    cono?: string;
    divi?: string;
    resetSnapshot?: boolean;
  }
): Promise<number> {
  const delegate = (prisma as any).vendorSnapshot;
  if (!delegate?.createMany || !delegate?.deleteMany) return 0;

  const snapshotDay = startOfUtcDay(snapshotDate);
  if (context.resetSnapshot) {
    await delegate.deleteMany({ where: { companyId, frequency, snapshotDate: snapshotDay } });
  }

  const pickNullableNumber = (record: Record<string, unknown>, keys: string[]): number | null => {
    for (const key of keys) {
      const raw = lookupRecordValue(record, key);
      if (raw === undefined) continue;
      const value = toNumber(raw);
      if (Number.isFinite(value)) return value;
    }
    return null;
  };

  const rowsByVendor = new Map<
    string,
    {
      recordDateMs: number;
      row: {
        companyId: string;
        snapshotDate: Date;
        frequency: 'daily' | 'weekly' | 'monthly';
        vendorId: string;
        vendorName: string;
        sourceRecordDate: Date | null;
        lastPaidDate: Date | null;
        lastPurchaseDate: Date | null;
        currencyCode: string | null;
        termsCode: string | null;
        payType: string | null;
        phone: string | null;
        status: string | null;
        addressLine1: string | null;
        city: string | null;
        state: string | null;
        postalCode: string | null;
        country: string | null;
        payYtd: number | null;
        payLastYear: number | null;
        purchaseYtd: number | null;
        purchaseLastYear: number | null;
        ageBalance1: number | null;
        ageBalance2: number | null;
        ageBalance3: number | null;
        ageBalance4: number | null;
        ageBalance5: number | null;
        ageBalance6: number | null;
        newAmount: number | null;
        oldAmount: number | null;
        sourcePlatform: 'INFOR_M3';
        sourceProgram: string;
        sourceTransaction: string;
        cono: string | null;
        divi: string | null;
      };
    }
  >();

  for (const record of records) {
    const vendorId = pickString(record, ['VendNum', 'vendorId', 'vendorNumber']);
    if (!vendorId) continue;
    const sourceRecordDate = parseMaybeDate(pickString(record, ['RecordDate', 'recordDate']));
    const recordDateMs = sourceRecordDate ? sourceRecordDate.getTime() : Number.NEGATIVE_INFINITY;
    const existing = rowsByVendor.get(vendorId);
    if (existing && existing.recordDateMs > recordDateMs) continue;
    rowsByVendor.set(vendorId, {
      recordDateMs,
      row: {
        companyId,
        snapshotDate: snapshotDay,
        frequency,
        vendorId,
        vendorName: pickString(record, ['Name', 'VadName', 'vendorName']) || `Vendor ${vendorId}`,
        sourceRecordDate: sourceRecordDate || null,
        lastPaidDate: parseMaybeDate(pickString(record, ['LastPaid', 'lastPaid'])),
        lastPurchaseDate: parseMaybeDate(pickString(record, ['LastPurch', 'lastPurchase', 'lastPurch'])),
        currencyCode: pickString(record, ['CurrCode', 'currencyCode']),
        termsCode: pickString(record, ['TermsCode', 'termsCode']),
        payType: pickString(record, ['PayType', 'payType']),
        phone: pickString(record, ['Phone', 'phone']),
        status: pickString(record, ['Stat', 'status']),
        addressLine1: pickString(record, ['VadAddr_1', 'addressLine1']),
        city: pickString(record, ['VadCity', 'city']),
        state: pickString(record, ['VadState', 'state']),
        postalCode: pickString(record, ['VadZip', 'postalCode', 'zip']),
        country: pickString(record, ['VadCountry', 'country']),
        payYtd: pickNullableNumber(record, ['PayYtd', 'DerPayYTD']),
        payLastYear: pickNullableNumber(record, ['PayLstYr']),
        purchaseYtd: pickNullableNumber(record, ['PurchYtd', 'DerPurchYTD']),
        purchaseLastYear: pickNullableNumber(record, ['PurchLstYr']),
        ageBalance1: pickNullableNumber(record, ['DerAgeBal1']),
        ageBalance2: pickNullableNumber(record, ['DerAgeBal2']),
        ageBalance3: pickNullableNumber(record, ['DerAgeBal3']),
        ageBalance4: pickNullableNumber(record, ['DerAgeBal4']),
        ageBalance5: pickNullableNumber(record, ['DerAgeBal5']),
        ageBalance6: pickNullableNumber(record, ['DerAgeBal6']),
        newAmount: pickNullableNumber(record, ['DerNewAmount']),
        oldAmount: pickNullableNumber(record, ['DerOldAmount']),
        sourcePlatform: 'INFOR_M3',
        sourceProgram: context.miProgram,
        sourceTransaction: context.transaction,
        cono: context.cono || null,
        divi: context.divi || null,
      },
    });
  }

  const rows = Array.from(rowsByVendor.values()).map((entry) => entry.row);
  if (!rows.length) return 0;
  await delegate.createMany({ data: rows, skipDuplicates: true });
  return rows.length;
}

type DailyFinancialSnapshotHydrationOutcome = {
  written: boolean;
  targetSnapshotDate: string;
  sourceDates: {
    cash: string | null;
    inventory: string | null;
    sales: string | null;
    ar: string | null;
    ap: string | null;
  };
  staleOrMissingSources: string[];
  reason: string | null;
};

function toIsoDayOrNull(value: Date | null | undefined): string | null {
  if (!value) return null;
  if (Number.isNaN(value.getTime())) return null;
  return value.toISOString().slice(0, 10);
}

export async function upsertDailyFinancialSnapshotFromOperationalTables(
  companyId: string,
  snapshotDate: Date,
  frequency: 'daily' | 'weekly' | 'monthly'
): Promise<DailyFinancialSnapshotHydrationOutcome> {
  // The historical body of this function composed the daily balance sheet by
  // summing `DailyFinancialMappedLine` rows (`targetField LIKE 'balance_movement:%'`)
  // cumulatively up to end-of-day. For tenants whose mapped-line table contains
  // multiple writes per (account, date) — or rows whose semantics are deltas
  // rather than balances — that produced wildly inflated values (e.g. Atlantic
  // Precision 2026-04-20: otherCurrentLiabilities of $14.27M vs the trusted
  // $138K, breaking the BS by $13.4M).
  //
  // The trusted path is `rebuildDailyFinancialSnapshotsFromGL`, which derives
  // each line directly from `GLTransactionFact` via `AccountMapping.targetField`,
  // anchored against `BalanceSheetAnchor` when available. Every "good" daily row
  // for Atlantic Precision (2026-04-13..04-19, 04-21) was written by that path;
  // only the catchup-written 04-20 row used the legacy composer and was wrong.
  //
  // We delegate to that path here so the operational sync's nightly + manual
  // finalize step writes the same correct snapshot the admin rebuild endpoint
  // and the post-mapping-change hook write. P&L is overwritten from GL truth so
  // monthly income-statement sums cannot retain stale operational daily values.
  // Atlantic month-to-date rows are also refreshed on sync-queue run completion.
  const targetSnapshotDate = toIsoDayOrNull(snapshotDate) || String(snapshotDate);
  const dailySnapshotDelegate = (prisma as any).dailyFinancialSnapshot;
  if (!dailySnapshotDelegate) {
    return {
      written: false,
      targetSnapshotDate,
      sourceDates: { cash: null, inventory: null, sales: null, ar: null, ap: null },
      staleOrMissingSources: ['dailyFinancialSnapshotModel'],
      reason: 'DailyFinancialSnapshot model delegate not available.',
    };
  }
  const dayStart = startOfUtcDay(snapshotDate);

  try {
    const result = await syncErpDailyFinancialsFromGL({
      companyId,
      startDate: dayStart,
      endDate: dayStart,
      frequency,
      syncMonthly: false,
    });
    return {
      written: Number(result.rebuilt?.rowsWritten || 0) > 0,
      targetSnapshotDate,
      // sourceDates / staleOrMissingSources are legacy concepts from the
      // operational-table composer; the GL rebuild path always writes a row
      // (zero-filled if no GL activity exists yet) so there are no "stale"
      // sources to surface here. We populate the same shape so callers that
      // log warnings on missing sources don't produce false positives.
      sourceDates: {
        cash: targetSnapshotDate,
        inventory: targetSnapshotDate,
        sales: targetSnapshotDate,
        ar: targetSnapshotDate,
        ap: targetSnapshotDate,
      },
      staleOrMissingSources: [],
      reason:
        (result.rebuilt?.unmappedTargetFields || []).length > 0
          ? `Daily snapshot rebuilt from GLTransactionFact via mapped accounts. Unmapped target fields ignored: ${(result.rebuilt?.unmappedTargetFields || []).join(', ')}.`
          : 'Daily snapshot rebuilt from GLTransactionFact via mapped accounts (anchored when available).',
    };
  } catch (error) {
    return {
      written: false,
      targetSnapshotDate,
      sourceDates: { cash: null, inventory: null, sales: null, ar: null, ap: null },
      staleOrMissingSources: ['glRebuild'],
      reason: `GL rebuild failed for ${targetSnapshotDate}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
}

// Legacy helper retained for reference / future re-enable once the
// DailyFinancialMappedLine balance-movement semantics are auditable. Currently
// unused — the exported entry point above delegates to GL rebuild instead.
async function _legacyComposeDailyFinancialSnapshotFromOperationalTables(
  companyId: string,
  snapshotDate: Date,
  frequency: 'daily' | 'weekly' | 'monthly'
): Promise<DailyFinancialSnapshotHydrationOutcome> {
  const dailySnapshotDelegate = (prisma as any).dailyFinancialSnapshot;
  const targetSnapshotDate = toIsoDayOrNull(snapshotDate) || String(snapshotDate);
  const dayStart = startOfUtcDay(snapshotDate);
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
  if (!dailySnapshotDelegate) {
    return {
      written: false,
      targetSnapshotDate,
      sourceDates: { cash: null, inventory: null, sales: null, ar: null, ap: null },
      staleOrMissingSources: ['dailyFinancialSnapshotModel'],
      reason: 'DailyFinancialSnapshot model delegate not available.',
    };
  }

  const mappedLineDelegate = (prisma as any).dailyFinancialMappedLine;
  const [cashAgg, inventoryRows, productAgg, arSnapshot, apSnapshot, glBalanceMovementRows, glBalanceMovementRowsToDate] = await Promise.all([
    prisma.cashSnapshot.aggregate({
      where: { companyId, frequency, snapshotDate: { gte: dayStart, lt: dayEnd } },
      _sum: { cashBalance: true },
      _count: { _all: true },
    }),
    prisma.inventorySnapshot.findMany({
      where: { companyId, frequency, snapshotDate: { gte: dayStart, lt: dayEnd } },
      select: {
        itemId: true,
        itemName: true,
        sku: true,
        qtyOnHand: true,
        assetValue: true,
        avgCost: true,
      },
    }),
    prisma.productSalesSnapshot.aggregate({
      where: { companyId, frequency, snapshotDate: { gte: dayStart, lt: dayEnd } },
      _sum: { revenue: true, cogs: true },
      _count: { _all: true },
    }),
    prisma.aRAgingSnapshot.findFirst({
      where: { companyId, frequency, snapshotDate: { gte: dayStart, lt: dayEnd } },
      select: { totalAR: true },
      orderBy: { snapshotDate: 'desc' },
    }),
    prisma.aPAgingSnapshot.findFirst({
      where: { companyId, frequency, snapshotDate: { gte: dayStart, lt: dayEnd } },
      select: { totalAP: true },
      orderBy: { snapshotDate: 'desc' },
    }),
    mappedLineDelegate
      ? mappedLineDelegate.findMany({
          where: {
            companyId,
            frequency,
            snapshotDate: { gte: dayStart, lt: dayEnd },
            sourceAccountType: 'gl_balance_account',
            targetField: { startsWith: 'balance_movement:' },
          },
          select: { targetField: true, amount: true },
        })
      : Promise.resolve([]),
    mappedLineDelegate
      ? mappedLineDelegate.findMany({
          where: {
            companyId,
            frequency,
            snapshotDate: { lt: dayEnd },
            sourceAccountType: 'gl_balance_account',
            targetField: { startsWith: 'balance_movement:' },
          },
          select: { targetField: true, amount: true },
        })
      : Promise.resolve([]),
  ]);

  const sourceDates = {
    cash: Number(cashAgg?._count?._all || 0) > 0 ? targetSnapshotDate : null,
    inventory: Array.isArray(inventoryRows) && inventoryRows.length > 0 ? targetSnapshotDate : null,
    sales: Number(productAgg?._count?._all || 0) > 0 ? targetSnapshotDate : null,
    ar: arSnapshot ? targetSnapshotDate : null,
    ap: apSnapshot ? targetSnapshotDate : null,
  };

  const staleOrMissingSources = Object.entries(sourceDates)
    .filter(([, day]) => !day)
    .map(([source]) => source);

  const hasAnyOperationalSource =
    Boolean(sourceDates.cash) ||
    Boolean(sourceDates.inventory) ||
    Boolean(sourceDates.sales) ||
    Boolean(sourceDates.ar) ||
    Boolean(sourceDates.ap);
  const hasAnyGlMappedRows = Array.isArray(glBalanceMovementRows) && glBalanceMovementRows.length > 0;
  if (!hasAnyOperationalSource && !hasAnyGlMappedRows) {
    return {
      written: false,
      targetSnapshotDate,
      sourceDates,
      staleOrMissingSources,
      reason: 'No same-day operational or GL mapped source rows found for target snapshot date.',
    };
  }

  // Keep daily inventory snapshot aligned with inventory table logic:
  // remove exact duplicate rows, then aggregate to unique SKU before summing value.
  const dedupeInventoryRowsExact = (rows: Array<{
    itemId: string | null;
    itemName: string;
    sku: string | null;
    qtyOnHand: number;
    assetValue: number;
    avgCost: number | null;
  }>) => {
    const seen = new Set<string>();
    const deduped: typeof rows = [];
    for (const row of rows) {
      const signature = [
        String(row.sku || '').trim(),
        String(row.itemId || '').trim(),
        String(row.itemName || '').trim(),
        Number(row.qtyOnHand || 0).toFixed(6),
        Number(row.assetValue || 0).toFixed(6),
        Number(row.avgCost || 0).toFixed(6),
      ].join('|');
      if (seen.has(signature)) continue;
      seen.add(signature);
      deduped.push(row);
    }
    return deduped;
  };
  const dedupedInventoryRows = dedupeInventoryRowsExact(inventoryRows as any);
  const inventoryBySku = new Map<string, number>();
  for (const row of dedupedInventoryRows) {
    const skuKey =
      String((row as any).sku || '').trim() ||
      String((row as any).itemId || '').trim() ||
      String((row as any).itemName || '').trim();
    inventoryBySku.set(skuKey, Number(inventoryBySku.get(skuKey) || 0) + Number((row as any).assetValue || 0));
  }

  const glMovementTotals = new Map<string, number>();
  for (const row of Array.isArray(glBalanceMovementRows) ? glBalanceMovementRows : []) {
    const rawTargetField = String((row as any).targetField || '').trim().toLowerCase();
    const amount = Number((row as any).amount || 0);
    if (!rawTargetField.startsWith('balance_movement:') || !Number.isFinite(amount)) continue;
    const field = rawTargetField.replace('balance_movement:', '').trim();
    if (!field) continue;
    glMovementTotals.set(field, Number(glMovementTotals.get(field) || 0) + Math.abs(amount));
  }

  const sumGlByPredicate = (predicate: (field: string) => boolean): number => {
    let total = 0;
    glMovementTotals.forEach((value, field) => {
      if (!predicate(field)) return;
      total += Number(value || 0);
    });
    return total;
  };
  const cumulativeBalanceTotals = new Map<string, number>();
  for (const row of Array.isArray(glBalanceMovementRowsToDate) ? glBalanceMovementRowsToDate : []) {
    const rawTargetField = String((row as any).targetField || '').trim().toLowerCase();
    const amount = Number((row as any).amount || 0);
    if (!rawTargetField.startsWith('balance_movement:') || !Number.isFinite(amount)) continue;
    const field = rawTargetField.replace('balance_movement:', '').trim();
    if (!field) continue;
    cumulativeBalanceTotals.set(field, Number(cumulativeBalanceTotals.get(field) || 0) + amount);
  }
  const normalizeGlTargetKey = (value: string): string => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const getGlTargetTotal = (aliases: string[]): number => {
    const aliasSet = new Set(aliases.map((alias) => normalizeGlTargetKey(alias)));
    return sumGlByPredicate((field) => aliasSet.has(normalizeGlTargetKey(field)));
  };
  const getCumulativeBalanceTargetTotal = (aliases: string[]): number => {
    const aliasSet = new Set(aliases.map((alias) => normalizeGlTargetKey(alias)));
    let total = 0;
    cumulativeBalanceTotals.forEach((value, field) => {
      if (!aliasSet.has(normalizeGlTargetKey(field))) return;
      total += Number(value || 0);
    });
    return total;
  };
  const hasExactSalesForDay = Boolean(sourceDates.sales);

  const cashFromOps = Number(cashAgg?._sum?.cashBalance || 0);
  const inventory = Array.from(inventoryBySku.values()).reduce((sum, value) => sum + Number(value || 0), 0);
  const revenueFromOps = Number(productAgg?._sum?.revenue || 0);
  const cogsFromOps = Number(productAgg?._sum?.cogs || 0);

  // Derive same-day GL P&L from `GLTransactionFact` directly using the slug
  // resolver (`resolveDfsColumnsForTargetField`). This replaces the previous
  // approach that read from `DailyFinancialMappedLine`, which is a partial
  // breakdown table that misses accounts (e.g. Atlantic Precision Jan 2026:
  // GL truth had $1,316k revenue / $700k COGS, but mappedLines only captured
  // $1,236k / $282k). Because the daily snapshot is written via
  //   revenue   = max(revenueFromOps, revenueFromGl)
  //   cogsTotal = max(cogsFromOps,   cogsFromGl)
  // pulling the GL value from an incomplete table silently caps DFS at the
  // lower number — the same root cause as the COGS display bug. Sourcing
  // from GLTransactionFact via the resolver gives us the same truth the GL
  // rebuild uses.
  const dayPnlFromGl = await computeDailyPnlMovementsFromGL(companyId, dayStart, dayEnd);
  const revenueFromGl = dayPnlFromGl.revenue;
  const cogsFromGl = dayPnlFromGl.cogsTotal;
  const expenseFromGl = dayPnlFromGl.expense;

  const revenue = hasExactSalesForDay ? Math.max(revenueFromOps, revenueFromGl) : revenueFromGl;
  const cogsTotal = hasExactSalesForDay ? Math.max(cogsFromOps, cogsFromGl) : cogsFromGl;
  const expense = expenseFromGl;
  // Daily balance sheet is end-of-day balance by account (cumulative ledger),
  // not same-day movement.
  const cashFromGl = getCumulativeBalanceTargetTotal(['cash']);
  const arFromGl = getCumulativeBalanceTargetTotal(['ar', 'accountsReceivable']);
  const inventoryFromGl = getCumulativeBalanceTargetTotal(['inventory']);
  const otherCAFromGl = getCumulativeBalanceTargetTotal(['otherCA', 'otherCurrentAssets']);
  const fixedAssetsFromGl = getCumulativeBalanceTargetTotal(['fixedAssets']);
  const otherAssetsFromGl = getCumulativeBalanceTargetTotal(['otherAssets']);
  const apFromGl = getCumulativeBalanceTargetTotal(['ap', 'accountsPayable']);
  const locFromGl = getCumulativeBalanceTargetTotal(['loc', 'lineOfCredit']);
  const otherCLFromGl = getCumulativeBalanceTargetTotal(['otherCL', 'otherCurrentLiabilities']);
  const ltdFromGl = getCumulativeBalanceTargetTotal(['ltd', 'longTermDebt']);
  const tcaFromGl = getCumulativeBalanceTargetTotal(['tca', 'totalCurrentAssets']);
  const tclFromGl = getCumulativeBalanceTargetTotal(['tcl', 'totalCurrentLiabilities']);
  const totalAssetsFromGl = getCumulativeBalanceTargetTotal(['totalAssets']);
  const totalLiabFromGl = getCumulativeBalanceTargetTotal(['totalLiab', 'totalLiabilities']);
  const ownersCapitalFromGl = getCumulativeBalanceTargetTotal(['ownersCapital']);
  const ownersDrawFromGl = getCumulativeBalanceTargetTotal(['ownersDraw']);
  const commonStockFromGl = getCumulativeBalanceTargetTotal(['commonStock']);
  const preferredStockFromGl = getCumulativeBalanceTargetTotal(['preferredStock']);
  const retainedEarningsFromGl = getCumulativeBalanceTargetTotal(['retainedEarnings']);
  const additionalPaidInCapitalFromGl = getCumulativeBalanceTargetTotal(['additionalPaidInCapital']);
  const treasuryStockFromGl = getCumulativeBalanceTargetTotal(['treasuryStock']);
  const totalEquityFromGl = getCumulativeBalanceTargetTotal(['totalEquity']);
  const totalLAndEFromGl = getCumulativeBalanceTargetTotal(['totalLAndE', 'totalLiabilitiesAndEquity']);

  const cash = (() => {
    const sameDayCash = Number(cashAgg?._sum?.cashBalance || 0);
    if (Number.isFinite(sameDayCash) && sameDayCash !== 0) return Math.abs(sameDayCash);
    return Math.abs(cashFromGl);
  })();
  const ar = Math.abs(arFromGl);
  const inventoryEffective = Math.abs(inventoryFromGl);
  const otherCA = Math.abs(otherCAFromGl);
  const fixedAssets = Math.abs(fixedAssetsFromGl);
  const otherAssets = Math.abs(otherAssetsFromGl);
  const ap = Math.abs(apFromGl);
  const loc = Math.abs(locFromGl);
  const otherCL = Math.abs(otherCLFromGl);
  const ltd = Math.abs(ltdFromGl);
  const tca = Math.abs(tcaFromGl) > 0 ? Math.abs(tcaFromGl) : cash + ar + inventoryEffective + otherCA;
  const tcl = Math.abs(tclFromGl) > 0 ? Math.abs(tclFromGl) : ap + loc + otherCL;
  const totalAssets = Math.abs(totalAssetsFromGl) > 0 ? Math.abs(totalAssetsFromGl) : tca + fixedAssets + otherAssets;
  const totalLiab = Math.abs(totalLiabFromGl) > 0 ? Math.abs(totalLiabFromGl) : tcl + ltd;
  const ownersCapital = Math.abs(ownersCapitalFromGl);
  const ownersDraw = Math.abs(ownersDrawFromGl);
  const commonStock = Math.abs(commonStockFromGl);
  const preferredStock = Math.abs(preferredStockFromGl);
  const retainedEarnings = Math.abs(retainedEarningsFromGl);
  const additionalPaidInCapital = Math.abs(additionalPaidInCapitalFromGl);
  const treasuryStock = Math.abs(treasuryStockFromGl);
  const totalEquity =
    Math.abs(totalEquityFromGl) > 0
      ? Math.abs(totalEquityFromGl)
      : ownersCapital + ownersDraw + commonStock + preferredStock + retainedEarnings + additionalPaidInCapital + treasuryStock;
  const totalLAndE = totalLiab + totalEquity;

  const payload = {
    companyId,
    snapshotDate,
    frequency,
    sourcePlatform: 'INFOR_M3',
    revenue,
    cogsTotal,
    expense,
    otherExpense: expenseFromGl,
    cash,
    ar,
    inventory: inventoryEffective,
    otherCA,
    tca,
    fixedAssets,
    otherAssets,
    totalAssets,
    ap,
    loc,
    otherCL,
    tcl,
    ltd,
    totalLiab,
    ownersCapital,
    ownersDraw,
    commonStock,
    preferredStock,
    retainedEarnings,
    additionalPaidInCapital,
    treasuryStock,
    totalEquity,
    totalLAndE: totalLAndEFromGl > 0 ? totalLAndEFromGl : totalLAndE,
  };

  await dailySnapshotDelegate.upsert({
    where: {
      companyId_snapshotDate_frequency: {
        companyId,
        snapshotDate,
        frequency,
      },
    },
    create: payload,
    update: payload,
  });
  return {
    written: true,
    targetSnapshotDate,
    sourceDates,
    staleOrMissingSources,
    reason: (() => {
      const notes: string[] = [];
      if (staleOrMissingSources.length > 0) {
        notes.push('Daily snapshot written from same-day available source data.');
      }
      if (!hasExactSalesForDay) {
        if (revenueFromGl > 0 || cogsFromGl > 0 || expenseFromGl > 0) {
          notes.push('Daily P&L inferred from same-day GL mapped movements due to missing sales snapshot rows.');
        } else {
          notes.push('Daily revenue/cogs suppressed because no same-day sales snapshot was available.');
        }
      }
      if (cashFromGl !== 0 || arFromGl !== 0 || inventoryFromGl !== 0 || apFromGl !== 0 || totalAssetsFromGl !== 0 || totalLiabFromGl !== 0) {
        notes.push('Daily balance sheet fields were hydrated from end-of-day cumulative GL ledger balances.');
      }
      return notes.length > 0 ? notes.join(' ') : null;
    })(),
  };
}

export async function syncInforM3OperationalData(
  companyId: string,
  frequency: 'daily' | 'weekly' | 'monthly' = 'daily',
  siteOverride?: string,
  syncWindow?: SyncWindow,
  options?: SyncOptions
): Promise<InforOperationalSyncResult> {
  const debugSync = process.env.SYNC_DEBUG === '1';
  const errors: string[] = [];
  let recordsCreated = 0;
  const syncStartedAtMs = Date.now();
  let requestCount = 0;
  let successRequestCount = 0;
  let failedRequestCount = 0;
  let requestDurationTotalMs = 0;
  let bufferedApiSyncLogWriteFailures = 0;
  let apiSyncLogFlushCount = 0;
  let apiSyncLogRowsFlushed = 0;
  let apiSyncLogBackpressureFlushCount = 0;
  const adaptivePressureEnabled = process.env.SYNC_ADAPTIVE_PRESSURE === '1';
  const adaptivePressureWindowRaw = Number(process.env.SYNC_ADAPTIVE_PRESSURE_WINDOW || 25);
  const adaptivePressureWindow =
    Number.isFinite(adaptivePressureWindowRaw) && adaptivePressureWindowRaw >= 5
      ? Math.floor(adaptivePressureWindowRaw)
      : 25;
  const adaptiveSlowRequestMsRaw = Number(process.env.SYNC_ADAPTIVE_SLOW_REQUEST_MS || 45000);
  const adaptiveSlowRequestMs =
    Number.isFinite(adaptiveSlowRequestMsRaw) && adaptiveSlowRequestMsRaw >= 5000
      ? Math.floor(adaptiveSlowRequestMsRaw)
      : 45000;
  const adaptiveRecoverRequestMsRaw = Number(process.env.SYNC_ADAPTIVE_RECOVER_REQUEST_MS || 20000);
  const adaptiveRecoverRequestMs =
    Number.isFinite(adaptiveRecoverRequestMsRaw) && adaptiveRecoverRequestMsRaw >= 2000
      ? Math.floor(adaptiveRecoverRequestMsRaw)
      : 20000;
  const adaptiveHighErrorRateRaw = Number(process.env.SYNC_ADAPTIVE_HIGH_ERROR_RATE || 0.25);
  const adaptiveHighErrorRate =
    Number.isFinite(adaptiveHighErrorRateRaw) && adaptiveHighErrorRateRaw > 0 && adaptiveHighErrorRateRaw < 1
      ? adaptiveHighErrorRateRaw
      : 0.25;
  const adaptiveLowErrorRateRaw = Number(process.env.SYNC_ADAPTIVE_LOW_ERROR_RATE || 0.1);
  const adaptiveLowErrorRate =
    Number.isFinite(adaptiveLowErrorRateRaw) && adaptiveLowErrorRateRaw >= 0 && adaptiveLowErrorRateRaw < 1
      ? adaptiveLowErrorRateRaw
      : 0.1;
  const adaptiveMinPageScaleRaw = Number(process.env.SYNC_ADAPTIVE_MIN_PAGE_SCALE || 0.25);
  const adaptiveMinPageScale =
    Number.isFinite(adaptiveMinPageScaleRaw) && adaptiveMinPageScaleRaw > 0 && adaptiveMinPageScaleRaw <= 1
      ? adaptiveMinPageScaleRaw
      : 0.25;
  const adaptiveMaxTimeoutScaleRaw = Number(process.env.SYNC_ADAPTIVE_MAX_TIMEOUT_SCALE || 1.75);
  const adaptiveMaxTimeoutScale =
    Number.isFinite(adaptiveMaxTimeoutScaleRaw) && adaptiveMaxTimeoutScaleRaw >= 1
      ? adaptiveMaxTimeoutScaleRaw
      : 1.75;
  let adaptivePageScale = 1;
  let adaptiveTimeoutScale = 1;
  let adaptiveThrottleAdjustments = 0;
  let adaptiveRecoveryAdjustments = 0;
  const recentPressureSamples: Array<{ durationMs: number; failed: boolean }> = [];
  const syncTypeStats = new Map<
    string,
    { requestCount: number; successCount: number; errorCount: number; durationMs: number; recordsImported: number }
  >();
  const bufferedApiSyncLogs: Prisma.ApiSyncLogCreateManyInput[] = [];
  const apiSyncLogFlushSizeRaw = Number(process.env.SYNC_API_LOG_FLUSH_SIZE || 20);
  const apiSyncLogFlushSize = Number.isFinite(apiSyncLogFlushSizeRaw) && apiSyncLogFlushSizeRaw > 0
    ? Math.floor(apiSyncLogFlushSizeRaw)
    : 20;
  const apiSyncLogMaxBufferRaw = Number(process.env.SYNC_API_LOG_MAX_BUFFER || 200);
  const apiSyncLogMaxBuffer = Number.isFinite(apiSyncLogMaxBufferRaw) && apiSyncLogMaxBufferRaw >= apiSyncLogFlushSize
    ? Math.floor(apiSyncLogMaxBufferRaw)
    : Math.max(200, apiSyncLogFlushSize * 4);
  const apiSyncLogFlushIntervalMsRaw = Number(process.env.SYNC_API_LOG_FLUSH_INTERVAL_MS || 2500);
  const apiSyncLogFlushIntervalMs = Number.isFinite(apiSyncLogFlushIntervalMsRaw) && apiSyncLogFlushIntervalMsRaw > 0
    ? Math.floor(apiSyncLogFlushIntervalMsRaw)
    : 2500;
  let lastApiSyncLogFlushAtMs = Date.now();
  const flushBufferedApiSyncLogs = async (
    force = false,
    reason: 'size' | 'time' | 'backpressure' | 'final' = 'size'
  ) => {
    const nowMs = Date.now();
    const shouldFlushByTime = nowMs - lastApiSyncLogFlushAtMs >= apiSyncLogFlushIntervalMs;
    if (!force && bufferedApiSyncLogs.length < apiSyncLogFlushSize && !shouldFlushByTime) return;
    if (bufferedApiSyncLogs.length === 0) return;
    const shouldDrainAll = force || reason === 'backpressure';
    const batch = bufferedApiSyncLogs.splice(
      0,
      shouldDrainAll ? bufferedApiSyncLogs.length : Math.min(apiSyncLogFlushSize, bufferedApiSyncLogs.length)
    );
    try {
      await prisma.apiSyncLog.createMany({ data: batch });
      apiSyncLogFlushCount += 1;
      apiSyncLogRowsFlushed += batch.length;
      if (reason === 'backpressure') {
        apiSyncLogBackpressureFlushCount += 1;
      }
      lastApiSyncLogFlushAtMs = Date.now();
    } catch (error) {
      // Keep the sync alive if telemetry write fails.
      const message = error instanceof Error ? error.message : 'Failed to write ApiSyncLog batch';
      bufferedApiSyncLogWriteFailures += batch.length;
      errors.push(`apiSyncLog_write_batch: ${message}`);
      if (debugSync) {
        console.warn(
          JSON.stringify({
            event: 'sync_log_write_batch_failed',
            syncRunId,
            batchSize: batch.length,
            message,
          })
        );
      }
    }
  };
  const syncRunId = String(options?.syncRunId || '').trim() || randomUUID();
  // Queue continuation payloads are not a reliable source of rebuild intent:
  // verify it once from the persisted run before deciding whether globally
  // deduplicated raw AR rows may be reused.
  let persistedArHistoryRebuildRun: boolean | null = null;
  const fanoutMaxPagesRaw = Number(process.env.SYNC_FANOUT_MAX_PAGES_PER_REQUEST || 60);
  const fanoutMaxPagesPerRequest =
    Number.isFinite(fanoutMaxPagesRaw) && fanoutMaxPagesRaw > 0
      ? Math.min(240, Math.max(MAX_CSI_PAGES_PER_REQUEST, Math.floor(fanoutMaxPagesRaw)))
      : 60;
  const fanoutGlPeriodMaxPagesRaw = Number(process.env.SYNC_FANOUT_GL_PERIOD_MAX_PAGES_PER_REQUEST || 120);
  const fanoutGlPeriodMaxPagesPerRequest =
    Number.isFinite(fanoutGlPeriodMaxPagesRaw) && fanoutGlPeriodMaxPagesRaw > 0
      ? Math.min(300, Math.max(fanoutMaxPagesPerRequest, Math.floor(fanoutGlPeriodMaxPagesRaw)))
      : 120;
  // SLCoitems can exceed 20k rows (20 pages × recordCap 1000). Continuation chunks
  // are easy to lose in raw-only queue runs; allow a higher per-request page budget.
  const slCoitemsMaxPagesRaw = Number(process.env.SYNC_SLCOITEMS_MAX_PAGES_PER_REQUEST || 60);
  const slCoitemsMaxPagesPerRequest =
    Number.isFinite(slCoitemsMaxPagesRaw) && slCoitemsMaxPagesRaw > 0
      ? Math.min(240, Math.max(MAX_CSI_PAGES_PER_REQUEST, Math.floor(slCoitemsMaxPagesRaw)))
      : 60;
  const rawIngestEnabledFromEnv =
    String(process.env.INFOR_RAW_INGEST_ENABLED || '').trim().toLowerCase() === 'true';
  const rawIngestOnlyFromEnv =
    rawIngestEnabledFromEnv &&
    String(process.env.INFOR_RAW_INGEST_ONLY || '').trim().toLowerCase() === 'true';
  const forceIngestOnly = options?.ingestOnly === true;
  const rawIngestEnabled = rawIngestEnabledFromEnv || forceIngestOnly;
  const rawIngestOnly = rawIngestOnlyFromEnv || forceIngestOnly;
  const rawIngestRecordCapRaw = Number(process.env.INFOR_RAW_INGEST_RECORD_CAP_PER_BATCH || 50000);
  const rawIngestRecordCap =
    Number.isFinite(rawIngestRecordCapRaw) && rawIngestRecordCapRaw > 0
      ? Math.min(100000, Math.max(100, Math.floor(rawIngestRecordCapRaw)))
      : 50000;
  // Normalize to a UTC calendar day key so repeated runs do not create
  // mixed local-time snapshot variants (e.g. 00:00 and 07:00).
  // For explicit/manual windows, anchor snapshot day to the requested window
  // end date so a 4/7-4/7 run is stamped as 4/7 (not "today").
  const explicitWindowSnapshotDate =
    syncWindow && syncWindow.mode !== 'daily_overlap' ? estCalendarDateUtc(new Date(syncWindow.endDate)) : null;
  const snapshotDate = estCalendarDateUtc(
    options?.snapshotDateOverride
      ? new Date(options.snapshotDateOverride)
      : explicitWindowSnapshotDate || new Date()
  );

  const connectionRows = await prisma.$queryRaw<
    Array<{ accountingProgramsBySystem: unknown; accountingPrograms: unknown }>
  >`
    SELECT
      "connectionMetadata"->'accountingProgramsBySystem' AS "accountingProgramsBySystem",
      "connectionMetadata"->'accountingPrograms' AS "accountingPrograms"
    FROM "AccountingConnection"
    WHERE "companyId" = ${companyId}
      AND platform = 'INFOR_M3'
    LIMIT 1
  `;
  const metadataRow = connectionRows[0];
  const metadata = {
    accountingProgramsBySystem:
      metadataRow?.accountingProgramsBySystem && typeof metadataRow.accountingProgramsBySystem === 'object'
        ? metadataRow.accountingProgramsBySystem
        : null,
    accountingPrograms:
      metadataRow?.accountingPrograms && Array.isArray(metadataRow.accountingPrograms)
        ? metadataRow.accountingPrograms
        : null,
  } as Record<string, unknown>;
  const company = await prisma.company.findUnique({
    where: { id: companyId },
    select: { accountingSystem: true },
  });
  const inforSystem = normalizeInforSystem(company?.accountingSystem);
  // Routine CSI slices must be bounded to their requested dates. The AP and AR
  // history rebuild actions opt into their broader population explicitly.
  const noFullPulls =
    inforSystem === 'INFOR_CSI' &&
    frequency === 'daily' &&
    Boolean(syncWindow) &&
    (!options?.apOnlyBackfill && !options?.fullArFactHistory) &&
    (syncWindow?.mode !== 'backfill' || envTrue('INFOR_CSI_NO_FULL_PULLS'));
  const programsBySystem =
    metadata.accountingProgramsBySystem && typeof metadata.accountingProgramsBySystem === 'object'
      ? (metadata.accountingProgramsBySystem as Record<string, unknown>)
      : {};

  const hasSystemProgramKey = Object.prototype.hasOwnProperty.call(programsBySystem, inforSystem);
  const configuredSystemProgramsRaw = hasSystemProgramKey ? programsBySystem[inforSystem] : null;
  const configuredSystemPrograms =
    Array.isArray(configuredSystemProgramsRaw)
      ? configuredSystemProgramsRaw
      : null;
  const configuredGlobalPrograms =
    Array.isArray(metadata.accountingPrograms) && metadata.accountingPrograms.length > 0
      ? metadata.accountingPrograms
      : null;
  const hasAnyConfiguredProgramSet = hasSystemProgramKey || Boolean(configuredGlobalPrograms);
  const configuredProgramSource =
    hasSystemProgramKey
      ? configuredSystemPrograms
      : configuredGlobalPrograms;

  const parsedProgramRows = parsePrograms(configuredProgramSource).filter(
    (row) => row.module.trim().toLowerCase() !== 'accounts'
  );
  if (hasAnyConfiguredProgramSet && parsedProgramRows.length === 0) {
    return {
      success: false,
      recordsCreated: 0,
      errors: [
        `Configured accounting programs could not be resolved for ${inforSystem}. ` +
          'Sync aborted to avoid fallback to default program rows. Save valid accounting programs for this company and retry.',
      ],
      credentialSource: null,
      hasMore: false,
      nextProgramOffset: null,
      continuation: null,
      totalProgramRows: 0,
    };
  }
  const csiFinancialIdoContract =
    inforSystem === 'INFOR_CSI' &&
    metadata.inforCsiFinancialIdoContract &&
    typeof metadata.inforCsiFinancialIdoContract === 'object' &&
    !Array.isArray(metadata.inforCsiFinancialIdoContract)
      ? (metadata.inforCsiFinancialIdoContract as CsiFinancialIdoContract)
      : null;
  const baseProgramRowsRaw = parsedProgramRows.length > 0 ? parsedProgramRows : DEFAULT_CSI_PROGRAM_ROWS;
  const baseProgramRows =
    inforSystem === 'INFOR_CSI'
      ? applyCsiFinancialIdoContract(baseProgramRowsRaw, csiFinancialIdoContract)
      : baseProgramRowsRaw;
  const requestedProgramIds = new Set(
    (options?.programIds || []).map((value) => String(value || '').trim().toUpperCase()).filter(Boolean)
  );
  const explicitlyScopedProgramRows =
    requestedProgramIds.size > 0
      ? baseProgramRows.filter((row) => requestedProgramIds.has(resolveCsiProgramId(row, row.endpointPath)))
      : baseProgramRows;
  if (persistedArHistoryRebuildRun === null) {
    const rebuildRun = await prisma.inforSyncRun.findFirst({
      where: { id: syncRunId, companyId, mode: 'ar_history_rebuild' },
      select: { id: true },
    });
    persistedArHistoryRebuildRun = Boolean(rebuildRun);
  }
  const isArHistoryRebuild =
    options?.fullArFactHistory === true || persistedArHistoryRebuildRun;
  const isDailyBackfillWindow = frequency === 'daily' && syncWindow?.mode === 'backfill';
  const arOnlyBackfill = (() => {
    if (isArHistoryRebuild) return true;
    if (typeof options?.arOnlyBackfill === 'boolean') return options.arOnlyBackfill;
    if (typeof process.env.SYNC_AR_BACKFILL_AR_ONLY === 'string') return process.env.SYNC_AR_BACKFILL_AR_ONLY === '1';
    return isDailyBackfillWindow;
  })();
  const skipDailySnapshotHydrationForArBackfill = (() => {
    if (typeof options?.skipDailySnapshotHydration === 'boolean') return options.skipDailySnapshotHydration;
    if (typeof process.env.SYNC_AR_BACKFILL_SKIP_DAILY_SNAPSHOT === 'string') {
      return process.env.SYNC_AR_BACKFILL_SKIP_DAILY_SNAPSHOT === '1';
    }
    return isDailyBackfillWindow;
  })();
  const isArBackfillFastPath =
    frequency === 'daily' &&
    arOnlyBackfill &&
    Boolean(syncWindow);
  // Voucher headers carry terms and the AP account; the transaction IDO carries
  // payments and open balances; vendors supply the terms fallback used to derive
  // due dates when a voucher has none.
  const AP_REBUILD_PROGRAM_IDS = [
    'SLAPTRXPS',
    'SLAPTRX',
    'SLAPTRXP',
    'SLAPTRXS',
    'SLAPPMTS',
    'SLVCHHDRS',
    'SLVENDORS',
  ];
  const isApBackfillFastPath = options?.apOnlyBackfill === true && Boolean(syncWindow);
  const filteredProgramRows = isApBackfillFastPath
    ? explicitlyScopedProgramRows.filter((row) =>
        AP_REBUILD_PROGRAM_IDS.includes(resolveCsiProgramId(row, row.endpointPath))
      )
    : isArBackfillFastPath
    ? explicitlyScopedProgramRows.filter((row) =>
        isArHistoryRebuild
          // CSI needs both its transaction history and its current open-item
          // population. Restricting rebuilds to SLArtrans leaves the current
          // detail stale whenever that transaction feed trails the books.
          ? ['SLARTRANS', 'SLCUSTDRFTS'].includes(resolveCsiProgramId(row, row.endpointPath))
          : classifyModule(row.module) === 'ar'
      )
    : explicitlyScopedProgramRows;
  const salesOnly = options?.salesOnly === true;
  const SALES_ONLY_PROGRAM_IDS = new Set(['SLCOHDRS', 'SLCOS', 'SLCOITEMS']);
  const programRows = salesOnly
    ? filteredProgramRows.filter((row) => SALES_ONLY_PROGRAM_IDS.has(resolveCsiProgramId(row, row.endpointPath)))
    : filteredProgramRows;
  const hasSlCustDrftsProgram = programRows.some(
    (row) => row.enabled && resolveCsiProgramId(row, row.endpointPath) === 'SLCUSTDRFTS'
  );
  const totalProgramRows = programRows.length;
  const programOffset = Math.max(0, Math.floor(Number(options?.programOffset || 0)));
  const requestedLimit =
    options?.programLimit && Number.isFinite(options.programLimit) && Number(options.programLimit) > 0
      ? Math.floor(Number(options.programLimit))
      : totalProgramRows;
  const requestedProgramEndOffset =
    options?.programEndOffset !== undefined &&
    options?.programEndOffset !== null &&
    Number.isFinite(Number(options.programEndOffset))
      ? Math.floor(Number(options.programEndOffset))
      : null;
  const effectiveProgramEndOffset =
    requestedProgramEndOffset === null
      ? totalProgramRows
      : Math.min(totalProgramRows, Math.max(programOffset, requestedProgramEndOffset));
  const programRowsToProcess = programRows.slice(
    programOffset,
    Math.min(programOffset + requestedLimit, effectiveProgramEndOffset)
  );
  const nextProgramOffset =
    programOffset + programRowsToProcess.length < effectiveProgramEndOffset
      ? programOffset + programRowsToProcess.length
      : null;

  if (programRows.length === 0) {
    return {
      success: true,
      recordsCreated: 0,
      errors: [],
      credentialSource: null,
      hasMore: false,
      nextProgramOffset: null,
      continuation: null,
      totalProgramRows,
    };
  }

  const { credentials, source: credentialSource } = await getInforM3CredentialsWithOptionalEnvFallback(
    companyId,
    inforSystem
  );
  if (!credentials) {
    return {
      success: false,
      recordsCreated: 0,
      errors: ['Infor M3 credentials are not configured for this company (no database/env credentials resolved).'],
      credentialSource: null,
      hasMore: false,
      nextProgramOffset: null,
      continuation: null,
      totalProgramRows,
    };
  }

  let continuation: InforOperationalSyncResult['continuation'] = null;
  const orderCustomerLookup = new Map<string, { customerId: string | null; customerName: string; orderDate: Date | null }>();
  const glAccountMasterById = new Map<string, GlAccountMasterEntry>();
  let attemptedSlCosLookupHydration = false;
  const hydrateOrderLookupFromSlCos = async (): Promise<{ loaded: number; message?: string }> => {
    if (attemptedSlCosLookupHydration) return { loaded: 0, message: 'lookup_hydration_already_attempted' };
    attemptedSlCosLookupHydration = true;

    const slcosRow = programRows.find((candidate) => {
      const moduleType = String(candidate.module || '').trim().toLowerCase();
      const miProgram = String(candidate.miProgram || '').trim().toUpperCase();
      return moduleType === 'sales' && miProgram === 'SLCOS' && candidate.enabled;
    });
    if (!slcosRow) return { loaded: 0, message: 'slcos_program_not_found' };

    const slcosBaseEndpoint = buildCsiEndpointPath(slcosRow);
    if (!slcosBaseEndpoint) return { loaded: 0, message: 'slcos_endpoint_missing' };

    let endpoint = ensureCsiProperties(slcosBaseEndpoint, ['CoNum', 'CustNum', 'DerCustNoName', 'Stat', 'OrderDate', 'DueDate']);
    const slcosRequestedSite = String(slcosRow.site || siteOverride || '').trim();
    const headers: Record<string, string> = {};
    if (slcosRow.mongooseConfig) headers['X-Infor-MongooseConfig'] = slcosRow.mongooseConfig;
    if (slcosRequestedSite) headers['X-Infor-Site'] = slcosRequestedSite;
    let response = await callInforIonApi(credentials, endpoint, {
      timeoutMs: 30000,
      headers,
    });
    if (!isTransportAndPayloadSuccess(response)) {
      let attempts = 0;
      while (attempts < 5) {
        attempts += 1;
        const retryMessage = extractResponseMessage(response.body);
        const missingProperty = parseMissingPropertyFromMessage(retryMessage);
        if (!missingProperty) break;
        const reduced = removePropertyFromEndpoint(endpoint, missingProperty);
        if (!reduced || reduced === endpoint) break;
        endpoint = reduced;
        response = await callInforIonApi(credentials, endpoint, {
          timeoutMs: 30000,
          headers,
        });
        if (isTransportAndPayloadSuccess(response)) break;
      }
    }
    if (!isTransportAndPayloadSuccess(response)) {
      return { loaded: 0, message: extractResponseMessage(response.body) || 'slcos_fetch_failed' };
    }

    let records = extractRecords(response.body);
    let paging = extractPagingState(response.body);
    let pagesFetched = 1;
    while (paging.moreRowsExist && paging.bookmark && pagesFetched < MAX_CSI_PAGES_PER_REQUEST) {
      const nextPath = appendBookmarkToEndpoint(endpoint, paging.bookmark);
      const nextResponse = await callInforIonApi(credentials, nextPath, {
        timeoutMs: 30000,
        headers,
      });
      if (!isTransportAndPayloadSuccess(nextResponse)) break;
      records = records.concat(extractRecords(nextResponse.body));
      paging = extractPagingState(nextResponse.body);
      response = nextResponse;
      pagesFetched += 1;
    }

    for (const rec of records) {
      const orderId = normalizeOrderJoinKey(pickString(rec, ['CoNum', 'coNum', 'orderNo', 'orderNumber']));
      if (!orderId) continue;
      const customerId = pickString(rec, ['CustNum', 'custNum', 'CoCustNum', 'CustNo', ...CUSTOMER_ID_KEYS]) || null;
      const customerName =
        parseCustomerNameFromComposite(pickString(rec, ['DerCustNoName'])) ||
        pickString(rec, ['CustName', 'DerCustName', 'Name', ...CUSTOMER_NAME_KEYS]) ||
        (customerId ? `Customer ${customerId}` : 'Unknown Customer');
      const orderDate = firstRecordDate(rec, ['OrderDate', 'orderDate']);
      orderCustomerLookup.set(orderId, { customerId, customerName, orderDate: orderDate || null });
    }
    return { loaded: orderCustomerLookup.size, message: 'ok' };
  };
  for (let rowIndex = 0; rowIndex < programRowsToProcess.length; rowIndex += 1) {
    const row = programRowsToProcess[rowIndex];
    const absoluteProgramOffset = programOffset + rowIndex;
    const requests: Array<{ transaction: string; endpointPath: string; headers?: Record<string, string> }> = [];
    const requestedSite = String(row.site || siteOverride || '').trim();

    if (row.endpointPath || (row.miProgram && row.miProgram.toUpperCase().startsWith('SL'))) {
      const endpointPath = buildCsiEndpointPath(row);
      if (endpointPath) {
        const requestHeaders: Record<string, string> = {};
        if (row.mongooseConfig) requestHeaders['X-Infor-MongooseConfig'] = row.mongooseConfig;
        if (requestedSite) requestHeaders['X-Infor-Site'] = requestedSite;
        requests.push({
          transaction: row.endpointPath ? 'CSI_LOAD' : 'CSI_AUTO',
          endpointPath,
          headers: Object.keys(requestHeaders).length > 0 ? requestHeaders : undefined,
        });
      }
    } else if (row.miProgram) {
      const txs = row.transactions.length > 0 ? row.transactions : ['GET'];
      for (const transaction of txs) {
        const params = new URLSearchParams();
        if (row.divi) params.set('DIVI', row.divi);
        if (row.cono) params.set('CONO', row.cono);
        const endpointPath = `/M3/m3api-rest/execute/${row.miProgram}/${transaction}${
          params.toString() ? `?${params.toString()}` : ''
        }`;
        requests.push({ transaction, endpointPath });
      }
    }

    const requestStartIndex =
      absoluteProgramOffset === programOffset
        ? Math.max(0, Math.floor(Number(options?.requestOffset || 0)))
        : 0;

    for (let reqIndex = requestStartIndex; reqIndex < requests.length; reqIndex += 1) {
      const req = requests[reqIndex];
      const startedAt = Date.now();
      const programId = resolveCsiProgramId(row, req.endpointPath);
      const moduleType = classifyModuleFromProgramId(programId) ?? classifyModule(row.module);
      const syncType = `operational_${moduleType}_${req.transaction}`;
      const isSlCoitemsProgram = moduleType === 'sales' && programId === 'SLCOITEMS';
      // PO feeds can contain years of line history. Limit each queue lease to
      // one CSI page; the bookmark continuation schedules the next page and
      // avoids exceeding the 300-second Vercel worker limit.
      const isPurchaseOrderProgram = programId === 'SLPOS' || programId === 'SLPOITEMS';
      const isSlArtransProgram = moduleType === 'ar' && programId === 'SLARTRANS';
      const isFullArFactHistoryBackfill =
        isSlArtransProgram && options?.fullArFactHistory === true;
      const isGlAcctPeriodBalancesProgram = moduleType === 'gl' && programId === 'GLACCTPERIODBALANCES';
      const isHistoricalDailySliceRequest = frequency === 'daily' && Boolean(options?.snapshotDateOverride);
      const isFanoutHistoricalDailySlice = isHistoricalDailySliceRequest && options?.businessDayFanout === true;
      const isArBackfillWindow = moduleType === 'ar' && syncWindow?.mode === 'backfill';
      const baseRequestTimeoutMs = moduleType === 'inventory' || isArBackfillWindow || isSlCoitemsProgram ? 120000 : 30000;
      const requestTimeoutMs = Math.max(
        baseRequestTimeoutMs,
        Math.floor(baseRequestTimeoutMs * adaptiveTimeoutScale)
      );
      const baseMaxPagesPerRequest =
        isPurchaseOrderProgram
          ? 1
          : isSlCoitemsProgram
          ? slCoitemsMaxPagesPerRequest
          : isGlAcctPeriodBalancesProgram && isFanoutHistoricalDailySlice
            ? fanoutGlPeriodMaxPagesPerRequest
            : isFanoutHistoricalDailySlice
              ? fanoutMaxPagesPerRequest
          : isSlArtransProgram && isHistoricalDailySliceRequest && !isFullArFactHistoryBackfill
            ? 2
            : MAX_CSI_PAGES_PER_REQUEST;
      const maxPagesPerRequest = Math.max(1, Math.floor(baseMaxPagesPerRequest * adaptivePageScale));
      const sourceWindowPathResult = applyCsiSourceWindowAndSort(req.endpointPath, row, moduleType, syncWindow, {
        noFullPulls,
        includeFullArFactHistory: isFullArFactHistoryBackfill,
        useApVoucherHistoryFloor: options?.apOnlyBackfill === true,
      });
      if (debugSync) {
        console.log(
          JSON.stringify({
            event: 'sync_request_start',
            syncRunId,
            moduleType,
            programId,
            absoluteProgramOffset,
            reqIndex,
            requestStartIndex,
            hasInputBookmark: Boolean(options?.bookmark),
            endpointPath: req.endpointPath,
          })
        );
      }
      const sourceWindowBaseEndpointPath = applyProgramEndpointPropertyPolicy(
        sourceWindowPathResult.endpointPath,
        programId
      );
      const fallbackBaseEndpointPath = applyProgramEndpointPropertyPolicy(req.endpointPath, programId);
      let initialEndpointPath = sourceWindowBaseEndpointPath;
      const rawInputBookmark = typeof options?.bookmark === 'string' && options.bookmark.trim() ? options.bookmark.trim() : null;
      // Historical business-day fanout tasks must start each business date at FIRST.
      // Reusing a bookmark from a prior day replays the same cursor page into every slice.
      const inputBookmark = isFanoutHistoricalDailySlice ? null : rawInputBookmark;
      const inputKeyset = decodeSlInvHdrsKeysetBookmark(inputBookmark);
      const inputCustomersKeyset = decodeSlCustomersKeysetBookmark(inputBookmark);
      const inputArtransKeyset = decodeSlArtransKeysetBookmark(inputBookmark);
      const inputSlLedgersKeyset = decodeSlLedgersKeysetBookmark(inputBookmark);
      if (
        absoluteProgramOffset === programOffset &&
        reqIndex === requestStartIndex &&
        inputBookmark
      ) {
        const isSlInvHdrs = moduleType === 'sales' && programId === 'SLINVHDRS';
        const isSlCoitems = moduleType === 'sales' && programId === 'SLCOITEMS';
        const isSlCustomers = moduleType === 'customer' && programId === 'SLCUSTOMERS';
        const isSlArtrans = moduleType === 'ar' && programId === 'SLARTRANS';
        const isSlLedgers = moduleType === 'gl' && programId === 'SLLEDGERS';
        if (isSlInvHdrs && inputKeyset) {
          initialEndpointPath = applySlInvHdrsKeysetCursor(sourceWindowBaseEndpointPath, inputKeyset);
        } else if (isSlCoitems) {
          // For active continuation within the same run, we must honor the returned bookmark
          // or we will restart at FIRST and repeatedly import the same page band.
          initialEndpointPath = appendBookmarkToEndpoint(sourceWindowBaseEndpointPath, inputBookmark);
        } else if (isSlCustomers && inputCustomersKeyset) {
          initialEndpointPath = applySlCustomersKeysetCursor(sourceWindowBaseEndpointPath, inputCustomersKeyset);
        } else if (isSlArtrans && inputArtransKeyset) {
          initialEndpointPath = applySlArtransKeysetCursor(sourceWindowBaseEndpointPath, inputArtransKeyset);
        } else if (isSlLedgers && inputSlLedgersKeyset) {
          initialEndpointPath = applySlLedgersKeysetCursor(sourceWindowBaseEndpointPath, inputSlLedgersKeyset);
        } else {
          initialEndpointPath = appendBookmarkToEndpoint(sourceWindowBaseEndpointPath, inputBookmark);
        }
      }
      if (isSlVchHdrsProgramLike({ programId, row, endpointPath: req.endpointPath })) {
        initialEndpointPath = buildCanonicalSlVchHdrsEndpointPath(req.endpointPath, syncWindow, row.site, inputBookmark, {
          noFullPulls,
          useApVoucherHistoryFloor: options?.apOnlyBackfill === true,
        });
        if (debugSync) {
          const initialShape = (() => {
            const [, queryString = ''] = initialEndpointPath.split('?');
            const searchParams = new URLSearchParams(queryString);
            const orderBy = String(searchParams.get('orderby') || searchParams.get('orderBy') || '');
            return {
              filterPresent: /RecordDate/i.test(String(searchParams.get('filter') || '')),
              orderByPresent: /RecordDate/i.test(orderBy) && /Voucher/i.test(orderBy),
            };
          })();
          console.log(
            JSON.stringify({
              event: 'slvchhdrs_initial_endpoint',
              syncRunId,
              snapshotDate: snapshotDate.toISOString(),
              absoluteProgramOffset,
              reqIndex,
              reqEndpointPath: req.endpointPath,
              sourceWindowBaseEndpointPath,
              initialEndpointPath,
              inputBookmark,
              inputBookmarkShape: classifySlVchHdrsBookmarkShape(inputBookmark),
              filterPresent: initialShape.filterPresent,
              orderByPresent: initialShape.orderByPresent,
            })
          );
        }
      }

      const normalizedInitialEndpointPath = applyProgramEndpointPropertyPolicy(
        resolveSlPoItemsSafePath(initialEndpointPath) ||
          resolveSlCoitemsSafePath(initialEndpointPath) ||
          initialEndpointPath,
        programId
      );
      const isSlVchHdrs = isSlVchHdrsProgramLike({ programId, row, endpointPath: req.endpointPath });
      let effectiveEndpointPath = normalizedInitialEndpointPath;
      let response: Awaited<ReturnType<typeof callInforIonApi>>;
      let rawRecords: Record<string, unknown>[] = [];
      let pagesFetched = 1;
      let paginationTruncated = false;
      let paginationBookmarkStalled = false;
      let paginationState: { moreRowsExist: boolean; bookmark: string | null } = {
        moreRowsExist: false,
        bookmark: null,
      };
      if (isSlVchHdrs) {
        const slVchHdrsResult = await fetchSlVchHdrsCanonicalPages({
          credentials,
          baseEndpointPath: req.endpointPath,
          window: syncWindow,
          site: row.site,
          inputBookmark,
          noFullPulls,
          requestTimeoutMs,
          headers: req.headers,
          maxPagesPerRequest,
          debugSync,
          syncRunId,
          snapshotDate,
          absoluteProgramOffset,
          reqIndex,
          startedAt,
        });
        effectiveEndpointPath = slVchHdrsResult.effectiveEndpointPath;
        response = slVchHdrsResult.response;
        rawRecords = slVchHdrsResult.rawRecords;
        pagesFetched = slVchHdrsResult.pagesFetched;
        paginationTruncated = slVchHdrsResult.paginationTruncated;
        paginationBookmarkStalled = slVchHdrsResult.paginationBookmarkStalled;
        paginationState = slVchHdrsResult.paginationState;
      } else {
        if (isSlVchHdrsProgramLike({ programId, row, endpointPath: normalizedInitialEndpointPath })) {
          console.error(
            JSON.stringify({
              event: 'slvchhdrs_generic_branch_blocked',
              syncRunId,
              snapshotDate: snapshotDate.toISOString(),
              moduleType,
              programId,
              rowModule: row.module,
              rowProgram: row.miProgram || null,
              reqEndpointPath: req.endpointPath,
              normalizedInitialEndpointPath,
              stack: new Error().stack,
            })
          );
          throw new Error(
            `SLVCHHDRS attempted generic CSI request branch: module=${row.module} program=${programId || row.miProgram || 'unknown'}`
          );
        }
        response = await callInforIonApi(credentials, normalizedInitialEndpointPath, {
          timeoutMs: requestTimeoutMs,
          headers: req.headers,
        });
        if (debugSync) {
          console.log(
            JSON.stringify({
              event: 'sync_request_first_response',
              syncRunId,
              moduleType,
              programId,
              absoluteProgramOffset,
              reqIndex,
              responseStatus: response.status,
              elapsedMs: Date.now() - startedAt,
            })
          );
        }
        if (
          !isTransportAndPayloadSuccess(response) &&
          sourceWindowPathResult.applied &&
          sourceWindowPathResult.allowRetryWithoutSourceWindow &&
          shouldRetryWithoutSourceWindowHint(extractResponseMessage(response.body))
        ) {
          const fallbackInitialPath =
            absoluteProgramOffset === programOffset &&
            reqIndex === requestStartIndex &&
            inputBookmark
              ? appendBookmarkToEndpoint(fallbackBaseEndpointPath, inputBookmark)
              : fallbackBaseEndpointPath;
          const fallbackResponse = await callInforIonApi(credentials, fallbackInitialPath, {
            timeoutMs: requestTimeoutMs,
            headers: req.headers,
          });
          if (isTransportAndPayloadSuccess(fallbackResponse)) {
            response = fallbackResponse;
            effectiveEndpointPath = fallbackInitialPath;
          }
        }
        if (
          !isTransportAndPayloadSuccess(response) &&
          req.headers?.['X-Infor-MongooseConfig'] &&
          shouldRetryWithoutMongooseConfig(extractResponseMessage(response.body))
        ) {
          const headersWithoutMongoose = { ...(req.headers || {}) };
          delete headersWithoutMongoose['X-Infor-MongooseConfig'];
          const retryWithoutMongooseResponse = await callInforIonApi(credentials, effectiveEndpointPath, {
            timeoutMs: requestTimeoutMs,
            headers: Object.keys(headersWithoutMongoose).length > 0 ? headersWithoutMongoose : undefined,
          });
          if (isTransportAndPayloadSuccess(retryWithoutMongooseResponse)) {
            response = retryWithoutMongooseResponse;
          }
        }
        if (
          !isTransportAndPayloadSuccess(response) &&
          (moduleType === 'ap' || programId === 'SLPOITEMS') &&
          /\/IDORequestService\/ido\/load\//i.test(effectiveEndpointPath)
        ) {
          // AP IDOs vary by tenant/version; peel rejected projected fields in-place.
          let currentPath = effectiveEndpointPath;
          let attempts = 0;
          while (currentPath && attempts < 8) {
            const retryMessage = extractResponseMessage(response.body);
            const missingProperty = parseMissingPropertyFromMessage(retryMessage);
            if (!missingProperty) break;
            const reducedPath = removePropertyFromEndpoint(currentPath, missingProperty);
            if (!reducedPath || reducedPath === currentPath) break;
            attempts += 1;
            const reducedRetry = await callInforIonApi(credentials, reducedPath, {
              timeoutMs: requestTimeoutMs,
              headers: req.headers,
            });
            response = reducedRetry;
            effectiveEndpointPath = reducedPath;
            currentPath = reducedPath;
            if (isTransportAndPayloadSuccess(response)) break;
          }
        }
        // Some CSI environments expose SLAptrx* variants with broken projections or missing IDOs.
        // Retry with narrowed properties first, then hop between SLAptrx* aliases.
        const initialMessage = extractResponseMessage(response.body);
        const shouldTryApAliasFallback =
          /\/load\/SLAptrx|\/load\/SLAptrxp|\/load\/SLAptrxps/i.test(req.endpointPath) &&
          (
            /invalid column name 'vendor_bank_id'/i.test(initialMessage) ||
            isCsiIdoNotFoundMessage(initialMessage)
          );
        if (
          !isTransportAndPayloadSuccess(response) &&
          shouldTryApAliasFallback
        ) {
          const safePropertyPath = resolveSlaPtrxSafePropertyPath(req.endpointPath);
          if (safePropertyPath && safePropertyPath !== req.endpointPath) {
            const safeRetry = await callInforIonApi(credentials, safePropertyPath, {
              timeoutMs: requestTimeoutMs,
              headers: req.headers,
            });
            response = safeRetry;
            effectiveEndpointPath = safePropertyPath;
          }
          if (!isTransportAndPayloadSuccess(response)) {
            const fallbackPath = resolveSlaPtrxFallbackPath(req.endpointPath);
            if (fallbackPath) {
              let fallbackWithProperties = ensureCsiProperties(fallbackPath, SLA_PTRX_SAFE_PROPERTIES);
              let attempts = 0;
              while (fallbackWithProperties && fallbackWithProperties !== effectiveEndpointPath && attempts < 5) {
                attempts += 1;
                const legacyRetry = await callInforIonApi(credentials, fallbackWithProperties, {
                  timeoutMs: requestTimeoutMs,
                  headers: req.headers,
                });
                response = legacyRetry;
                effectiveEndpointPath = fallbackWithProperties;
                if (isTransportAndPayloadSuccess(response)) break;

                const retryMessage = extractResponseMessage(response.body);
                const missingProperty = parseMissingPropertyFromMessage(retryMessage);
                if (!missingProperty) break;
                const reducedPath = removePropertyFromEndpoint(fallbackWithProperties, missingProperty);
                if (!reducedPath || reducedPath === fallbackWithProperties) break;
                fallbackWithProperties = reducedPath;
              }
            }
          }
        }
        if (
          !isTransportAndPayloadSuccess(response) &&
          /\/load\/SLCoitems/i.test(req.endpointPath)
        ) {
          const missingPropertyFromInitial = parseMissingPropertyFromMessage(initialMessage);
          const shouldTryCoitemsPropertyFallback =
            /invalid column name 'contract_price_method'/i.test(initialMessage) || Boolean(missingPropertyFromInitial);
          if (!shouldTryCoitemsPropertyFallback) {
            // Continue with normal error handling for non-property related failures.
          } else {
          const safeCoitemsPath = resolveSlCoitemsSafePath(req.endpointPath);
          if (safeCoitemsPath && safeCoitemsPath !== req.endpointPath) {
            let currentPath = safeCoitemsPath;
            let attempts = 0;
            while (currentPath && attempts < 6) {
              attempts += 1;
              const retry = await callInforIonApi(credentials, currentPath, {
                timeoutMs: requestTimeoutMs,
                headers: req.headers,
              });
              response = retry;
              effectiveEndpointPath = currentPath;
              if (isTransportAndPayloadSuccess(response)) break;

              const retryMessage = extractResponseMessage(response.body);
              const missingProperty = parseMissingPropertyFromMessage(retryMessage);
              if (!missingProperty) break;
              const reducedPath = removePropertyFromEndpoint(currentPath, missingProperty);
              if (!reducedPath || reducedPath === currentPath) break;
              currentPath = reducedPath;
            }
          }
          }
        }
        if (moduleType === 'ap' && !isTransportAndPayloadSuccess(response)) {
          const apErrorMessage = extractResponseMessage(response.body);
          if (isCsiIdoNotFoundMessage(apErrorMessage) && /\/load\//i.test(effectiveEndpointPath)) {
            const candidates = buildApSlaPtrxCandidatePaths(effectiveEndpointPath);
            for (const candidatePath of candidates) {
              if (candidatePath === effectiveEndpointPath) continue;
              const candidateResponse = await callInforIonApi(credentials, candidatePath, {
                timeoutMs: requestTimeoutMs,
                headers: req.headers,
              });
              if (!isTransportAndPayloadSuccess(candidateResponse)) continue;
              response = candidateResponse;
              effectiveEndpointPath = candidatePath;
              break;
            }
          }
        }
        if (moduleType === 'gl' && !isTransportAndPayloadSuccess(response)) {
          const glErrorMessage = extractResponseMessage(response.body);
          if (
            /\/load\//i.test(effectiveEndpointPath) &&
            (
              isCsiIdoNotFoundMessage(glErrorMessage) ||
              /property .* not found/i.test(glErrorMessage) ||
              /invalid column name/i.test(glErrorMessage)
            )
          ) {
            const candidates = buildGlTransactionCandidatePaths(effectiveEndpointPath);
            for (const candidatePath of candidates) {
              if (candidatePath === effectiveEndpointPath) continue;
              let currentPath = candidatePath;
              let attempts = 0;
              while (currentPath && attempts < 6) {
                attempts += 1;
                const candidateResponse = await callInforIonApi(credentials, currentPath, {
                  timeoutMs: requestTimeoutMs,
                  headers: req.headers,
                });
                response = candidateResponse;
                effectiveEndpointPath = currentPath;
                if (isTransportAndPayloadSuccess(candidateResponse)) break;

                const retryMessage = extractResponseMessage(candidateResponse.body);
                const missingProperty = parseMissingPropertyFromMessage(retryMessage);
                if (!missingProperty) break;
                const reducedPath = removePropertyFromEndpoint(currentPath, missingProperty);
                if (!reducedPath || reducedPath === currentPath) break;
                currentPath = reducedPath;
              }
              if (isTransportAndPayloadSuccess(response)) break;
            }
          }
        }
        rawRecords = extractRecords(response.body);
        const isCsiLoadEndpoint = /\/IDORequestService\/ido\/load\//i.test(effectiveEndpointPath);
        if (isCsiLoadEndpoint && isTransportAndPayloadSuccess(response)) {
          paginationState = extractPagingState(response.body);
          while (
            paginationState.moreRowsExist &&
            paginationState.bookmark &&
            pagesFetched < maxPagesPerRequest
          ) {
            const priorBookmark = paginationState.bookmark;
            const nextEndpointPath = appendBookmarkToEndpoint(effectiveEndpointPath, priorBookmark);
            const nextResponse = await callInforIonApi(credentials, nextEndpointPath, {
              timeoutMs: requestTimeoutMs,
              headers: req.headers,
            });
            if (!isTransportAndPayloadSuccess(nextResponse)) {
              paginationTruncated = true;
              break;
            }
            const nextRecords = extractRecords(nextResponse.body);
            rawRecords = rawRecords.concat(nextRecords);
            response = nextResponse;
            effectiveEndpointPath = nextEndpointPath;
            pagesFetched += 1;
            paginationState = extractPagingState(nextResponse.body);
            if (
              paginationState.moreRowsExist &&
              paginationState.bookmark &&
              paginationState.bookmark === priorBookmark
            ) {
              paginationBookmarkStalled = true;
              paginationTruncated = true;
              break;
            }
          }
          if (debugSync) {
            console.log(
              JSON.stringify({
                event: 'sync_request_paging_complete',
                syncRunId,
                moduleType,
                programId,
                absoluteProgramOffset,
                reqIndex,
                pagesFetched,
                paginationTruncated,
                rawRecordCount: rawRecords.length,
                elapsedMs: Date.now() - startedAt,
              })
            );
          }
        }
        if (pagesFetched >= maxPagesPerRequest && paginationState.moreRowsExist && paginationState.bookmark) {
          paginationTruncated = true;
          let continuationBookmark: string | null = paginationState.bookmark;
          const isSlInvHdrs = moduleType === 'sales' && String(row.miProgram || '').trim().toUpperCase() === 'SLINVHDRS';
          const shouldForceKeysetContinuation =
            isSlInvHdrs &&
            (
              Boolean(inputKeyset) ||
              (inputBookmark && continuationBookmark && continuationBookmark === inputBookmark)
            );
          if (shouldForceKeysetContinuation) {
            const keysetBookmark = buildSlInvHdrsKeysetBookmarkFromRecords(rawRecords);
            if (keysetBookmark) {
              continuationBookmark = keysetBookmark;
            } else if (inputKeyset && inputBookmark) {
              // Keep keyset mode sticky even on sparse pages.
              continuationBookmark = inputBookmark;
            }
          }
          const isSlCustomers = moduleType === 'customer' && String(row.miProgram || '').trim().toUpperCase() === 'SLCUSTOMERS';
          const shouldForceCustomersKeysetContinuation =
            isSlCustomers &&
            (
              Boolean(inputCustomersKeyset) ||
              (inputBookmark && continuationBookmark && continuationBookmark === inputBookmark)
            );
          if (shouldForceCustomersKeysetContinuation) {
            const keysetBookmark = buildSlCustomersKeysetBookmarkFromRecords(rawRecords);
            if (keysetBookmark) {
              continuationBookmark = keysetBookmark;
            } else if (inputCustomersKeyset && inputBookmark) {
              continuationBookmark = inputBookmark;
            }
          }
          const isSlArtrans = moduleType === 'ar' && String(row.miProgram || '').trim().toUpperCase() === 'SLARTRANS';
          const shouldForceArtransKeysetContinuation =
            isSlArtrans &&
            (
              Boolean(inputArtransKeyset) ||
              (inputBookmark && continuationBookmark && continuationBookmark === inputBookmark)
            );
          if (shouldForceArtransKeysetContinuation) {
            const keysetBookmark = buildSlArtransKeysetBookmarkFromRecords(rawRecords);
            if (keysetBookmark) {
              continuationBookmark = keysetBookmark;
            } else if (inputArtransKeyset && inputBookmark) {
              continuationBookmark = inputBookmark;
            }
          }
          const isSlLedgers = moduleType === 'gl' && String(row.miProgram || '').trim().toUpperCase() === 'SLLEDGERS';
          const shouldForceSlLedgersKeysetContinuation =
            isSlLedgers &&
            (
              paginationBookmarkStalled ||
              Boolean(inputSlLedgersKeyset) ||
              (inputBookmark && continuationBookmark && continuationBookmark === inputBookmark)
            );
          if (shouldForceSlLedgersKeysetContinuation) {
            const keysetBookmark =
              buildSlLedgersKeysetBookmarkFromRecords(rawRecords) ||
              buildSlLedgersKeysetBookmarkFromCsiBookmark(continuationBookmark) ||
              buildSlLedgersKeysetBookmarkFromCsiBookmark(inputBookmark);
            if (keysetBookmark) {
              continuationBookmark = keysetBookmark;
            } else if (inputSlLedgersKeyset && inputBookmark) {
              continuationBookmark = inputBookmark;
            }
          }
          const bookmarkDidNotAdvance =
            Boolean(inputBookmark) &&
            Boolean(continuationBookmark) &&
            continuationBookmark === inputBookmark;
          if (paginationBookmarkStalled && bookmarkDidNotAdvance) {
            // Avoid infinite cursor loops when CSI keeps returning the same bookmark.
            if (nextProgramOffset !== null) {
              continuation = {
                programOffset: nextProgramOffset,
                requestOffset: 0,
                bookmark: null,
                programEndOffset:
                  effectiveProgramEndOffset < totalProgramRows ? effectiveProgramEndOffset : undefined,
              };
            } else {
              continuation = null;
            }
            errors.push(
              `${row.module}/${row.miProgram || row.endpointPath || req.transaction}: CSI pagination bookmark did not advance; skipping continuation for this program to avoid infinite loop.`
            );
          } else {
            continuation = {
              programOffset: absoluteProgramOffset,
              requestOffset: reqIndex,
              bookmark: continuationBookmark,
              programEndOffset:
                effectiveProgramEndOffset < totalProgramRows ? effectiveProgramEndOffset : undefined,
            };
          }
        }
      }
      // AP SLAptrx* payloads can succeed but return 0 rows on one IDO variant.
      // Probe a short list of safe sibling endpoints and keep the first non-empty result.
      if (
        moduleType === 'ap' &&
        isTransportAndPayloadSuccess(response) &&
        rawRecords.length === 0 &&
        /\/load\/SLAptrxp|\/load\/SLAptrxps|\/load\/SLAptrx/i.test(effectiveEndpointPath)
      ) {
        const candidates = buildApSlaPtrxCandidatePaths(effectiveEndpointPath);
        for (const candidatePath of candidates) {
          if (candidatePath === effectiveEndpointPath) continue;
          const candidateResponse = await callInforIonApi(credentials, candidatePath, {
            timeoutMs: requestTimeoutMs,
            headers: req.headers,
          });
          if (!isTransportAndPayloadSuccess(candidateResponse)) continue;
          const candidateRecords = extractRecords(candidateResponse.body);
          if (candidateRecords.length === 0) continue;
          response = candidateResponse;
          effectiveEndpointPath = candidatePath;
          rawRecords = candidateRecords;
          break;
        }
      }
      const arApFlow = moduleType === 'ar' || moduleType === 'ap' ? classifyArApFlow(moduleType, req.transaction) : null;
      const sitePolicy = resolveSitePolicy(row, moduleType);
      const siteDetected = hasRecordSiteDimension(rawRecords);
      // GL/other site-agnostic modules should not be narrowed to a single site code.
      // Restrict explicit site filtering to modules that declare required/optional site policy.
      const recordsAfterSiteFilter =
        sitePolicy === 'none'
          ? rawRecords
          : filterRecordsBySiteIfSupported(rawRecords, row.site);
      // Only explicit AR/AP history rebuilds may keep a broad open-item
      // population. Routine daily slices must honor their date window.
      const isArOpenSnapshotProgram =
        moduleType === 'ar' &&
        ['SLARTRANS', 'SLCUSTDRFTS'].includes(String(row.miProgram || '').trim().toUpperCase());
      const isApOpenSupportProgram =
        moduleType === 'ap' &&
        ['SLAPTRX', 'SLAPTRXPS', 'SLAPPMTS', 'SLAPTRXP', 'SLAPTRXS'].includes(String(row.miProgram || '').trim().toUpperCase());
      const isApOpenSnapshotProgram = isSlVchHdrsProgramLike({ programId, row, endpointPath: req.endpointPath });
      const isArApOpenFlow =
        ((moduleType === 'ar' || moduleType === 'ap') && arApFlow === 'open') || isArOpenSnapshotProgram;
      const keepFullArApPopulation =
        !noFullPulls &&
        (options?.apOnlyBackfill === true || isFullArFactHistoryBackfill) &&
        (isArOpenSnapshotProgram ||
          isApOpenSnapshotProgram ||
          isApOpenSupportProgram ||
          (isArApOpenFlow && syncWindow?.mode === 'daily_overlap'));
      // CSI returns ALL current order lines regardless of date parameters.
      // Date-window filtering must be skipped for SLCoitems in every sync mode
      // because the data is always a full point-in-time snapshot, not date-scoped.
      const isOrderLineProgram = moduleType === 'sales' && programId === 'SLCOITEMS';
      const keepFullOrderLinePopulation = !noFullPulls && isOrderLineProgram;
      const shouldApplyDateWindow =
        !keepFullArApPopulation && !keepFullOrderLinePopulation;
      const recordsAfterDateWindow = shouldApplyDateWindow
        ? filterRecordsByDateWindow(recordsAfterSiteFilter, moduleType, syncWindow)
        : recordsAfterSiteFilter;
      // Raw ingest always stores the full (pre-date-filter) population so the
      // transform path can reconstruct complete point-in-time snapshots.
      const rawRecordsForIngest = recordsAfterSiteFilter;
      const shouldAggregateForRollup =
        !isOrderLineProgram && !requestedSite && siteDetected && (sitePolicy === 'required' || sitePolicy === 'optional');
      const records = shouldAggregateForRollup
        ? aggregateForCompanyRollup(recordsAfterDateWindow, moduleType, arApFlow)
        : recordsAfterDateWindow;
      const payloadOk = isTransportAndPayloadSuccess(response);
      const payloadMsg = extractResponseMessage(response.body) || `HTTP ${response.status}`;
      const optionalProgramMissing = !payloadOk
        ? isOptionalCsiGlSummaryIdoMissing({
            moduleType,
            row,
            endpointPath: effectiveEndpointPath,
            payloadMessage: payloadMsg,
          })
        : false;
      const optionalProgramFilterUnsupported = !payloadOk
        ? isOptionalCsiGlPeriodBalancesFilterUnsupported({
            moduleType,
            programId,
            payloadMessage: payloadMsg,
          })
        : false;
      const requestSucceeded = payloadOk || optionalProgramMissing || optionalProgramFilterUnsupported;
      const statusText = requestSucceeded ? 'success' : 'error';

      let moduleRecordsCreated = 0;
      let modulePersistDebug: Record<string, unknown> | null = null;
      if (requestSucceeded) {
        if (rawIngestOnly) {
          moduleRecordsCreated = rawRecords.length;
        } else {
          try {
            const salesProgramId = programId;
            if (moduleType === 'sales' && (salesProgramId === 'SLCOS' || salesProgramId === 'SLCOHDRS')) {
              for (const rec of recordsAfterSiteFilter) {
                const coNumRaw = pickString(rec, ['CoNum', 'CONUM', 'coNum', 'orderNo', 'orderNumber', 'OrderNum']);
                if (!coNumRaw) continue;
                const coNum = normalizeOrderJoinKey(coNumRaw);
                if (!coNum) continue;
                const composite = pickString(rec, ['DerCustNoName', 'customerComposite', 'CustNumName']);
                const customerId =
                  pickString(rec, ['CustNum', 'custNum', 'CoCustNum', 'CustNo', ...CUSTOMER_ID_KEYS]) ||
                  parseCustomerIdFromComposite(composite);
                const customerName =
                  pickCustomerDisplayName(rec) ||
                  pickString(rec, ['BillToName', 'CustName', 'DerCustName', ...CUSTOMER_NAME_KEYS]) ||
                  'Unknown Customer';
                const orderDate = firstRecordDate(rec, ['OrderDate', 'orderDate']);
                orderCustomerLookup.set(coNum, { customerId: customerId || null, customerName, orderDate: orderDate || null });
              }
            }
            switch (moduleType) {
            case 'cash':
              {
                const isHistoricalDailySlice =
                  frequency === 'daily' &&
                  Boolean(options?.snapshotDateOverride);
                const shouldPreserveSliceCashSnapshot = Boolean(options?.preserveCashSnapshot);
                if (isHistoricalDailySlice && !shouldPreserveSliceCashSnapshot) {
                  // SLBankHdrs is snapshot-oriented in this tenant and cannot be
                  // reliably filtered by day. During business-day backfill we
                  // remove per-day cash snapshots to avoid persisting duplicated
                  // "current snapshot" values across historical dates.
                  await prisma.cashSnapshot.deleteMany({
                    where: { companyId, frequency, snapshotDate },
                  });
                  moduleRecordsCreated = 0;
                } else {
                  await prisma.cashSnapshot.deleteMany({
                    where: { companyId, frequency, snapshotDate },
                  });
                  moduleRecordsCreated = await saveCash(companyId, snapshotDate, frequency, records);
                }
              }
              break;
            case 'gl':
              {
                const glProgram = String(programId || row.miProgram || '').trim().toUpperCase();
                if (GL_ACCOUNT_MASTER_PROGRAM_IDS.has(glProgram)) {
                  warnIfUnexpectedLedgerPayload(companyId, glProgram, records, 'accountMaster');
                  for (const record of records) {
                    const parsed = parseGlAccountMasterEntry(record);
                    if (!parsed) continue;
                    const key = normalizeGlAccountKey(parsed.accountId);
                    if (!key) continue;
                    const existing = glAccountMasterById.get(key);
                    if (!existing) {
                      glAccountMasterById.set(key, parsed);
                      continue;
                    }
                    glAccountMasterById.set(key, {
                      accountId: existing.accountId || parsed.accountId,
                      accountName: existing.accountName || parsed.accountName,
                      accountType: existing.accountType || parsed.accountType,
                      accountCategory: existing.accountCategory || parsed.accountCategory,
                    });
                  }
                }
                if (glProgram === 'GLACCTPERIODBALANCES') {
                  warnIfUnexpectedLedgerPayload(companyId, glProgram, records, 'periodBalance');
                  const periodAnchorRowsCreated = await saveBalanceSheetAccountAnchorsFromPeriodBalances(
                    companyId,
                    records,
                    { miProgram: row.miProgram || row.module, transaction: req.transaction },
                    glAccountMasterById
                  );
                  moduleRecordsCreated += periodAnchorRowsCreated;
                }
                const glContext = {
                  miProgram: row.miProgram || row.module,
                  transaction: req.transaction,
                  cono: row.cono,
                  divi: row.divi,
                };
                const isGlFactSource = glProgram === 'SLGLTRANS' || glProgram === 'SLLEDGERS';
                const glFactRowsCreated = isGlFactSource
                    ? await saveGLTransactionFacts(companyId, records, glContext, glAccountMasterById)
                    : 0;
                if (glProgram === 'SLGLTRANS' || glProgram === 'SLLEDGERS') {
                moduleRecordsCreated =
                  glFactRowsCreated +
                  (await saveBalanceMovementsFromGl(
                    companyId,
                    frequency,
                    records,
                    glAccountMasterById
                  ));
                } else {
                  moduleRecordsCreated += records.length;
                }
              }
              break;
            case 'ar':
              {
                const arProgramId = programId;
                const isSlArtransProgram = arProgramId === 'SLARTRANS';
                const isSlCustDrftsProgram = arProgramId === 'SLCUSTDRFTS';
                const isHistoricalDailySlice = frequency === 'daily' && Boolean(options?.snapshotDateOverride);
                const context = {
                  miProgram: row.miProgram || row.module,
                  transaction: req.transaction,
                  cono: row.cono,
                  divi: row.divi,
                  resetSnapshot: !options?.bookmark,
                };
                // SLArtrans rows always feed the ARTransactionFact event store,
                // regardless of arApFlow. The read-side aging-rule helper in
                // app/api/operational-data/route.ts (buildDailyArSeriesByAgingRule)
                // depends on this table being kept current — analogous to how
                // SLVchHdrs feeds APTransactionFact for AP. Idempotent via the
                // table's NULLS NOT DISTINCT unique index, so re-runs are safe.
                if (isSlArtransProgram) {
                  const arFactRows = await saveARTransactionFacts(companyId, records);
                  moduleRecordsCreated += arFactRows;
                }
                if (arApFlow === 'payments') {
                  moduleRecordsCreated += await saveARPayments(companyId, records, context);
                  if (!isHistoricalDailySlice) {
                    await upsertArContractSupportTables(companyId, snapshotDate, frequency);
                  }
                } else if (arApFlow === 'open') {
                  // Prefer SLCustDrfts for open-item snapshots whenever configured.
                  // Keep SLArtrans for payment/reconciliation facts to avoid double counting open AR.
                  const preferCustDrftsForOpen =
                    hasSlCustDrftsProgram && isSlArtransProgram && !isHistoricalDailySlice;
                  const skipCustDrftsOpenForHistoricalSlice = false;
                  const skipOpenForProgram = preferCustDrftsForOpen || skipCustDrftsOpenForHistoricalSlice;
                  const openRowsCreated = skipOpenForProgram
                    ? 0
                    // SLCustDrfts returns CSI's current open-item balances.
                    // It must never be interpreted as a transaction-movement
                    // feed, including controlled AR history rebuilds.
                    : isSlCustDrftsProgram
                      ? await saveAROpenInvoicesNoFullPullsFromCustDrfts({
                          companyId,
                          snapshotDate,
                          frequency,
                          records,
                          context,
                        })
                      : await saveAROpenInvoices(companyId, snapshotDate, frequency, records, context);
                  const agingRowsCreated = skipOpenForProgram
                    ? 0
                    : await saveARAging(companyId, snapshotDate, frequency, records);
                  const paymentRowsCreated =
                    isSlCustDrftsProgram ? 0 : await saveARPayments(companyId, records, context);
                  moduleRecordsCreated += openRowsCreated + agingRowsCreated + paymentRowsCreated;
                  if (!isHistoricalDailySlice) {
                    await upsertArContractSupportTables(companyId, snapshotDate, frequency);
                  }
                } else {
                  moduleRecordsCreated += await saveARAging(companyId, snapshotDate, frequency, records);
                }
              }
              break;
            case 'ap':
              {
                const context = {
                  miProgram: row.miProgram || row.module,
                  transaction: req.transaction,
                  cono: row.cono,
                  divi: row.divi,
                  resetSnapshot: !options?.bookmark,
                };
                const apProgramId = String(row.miProgram || '').trim().toUpperCase();
                // SLAptrx* carries both open-item balances (DerAmtBal) and payment
                // activity (Type=P / AmtPaid). Historically CSI_LOAD was classified
                // as arApFlow='open', so SLAptrxps only wrote open bills and
                // APPaymentFact / Type=P event ingest stopped — which inflated the
                // aging-rule AP trend to multi-million totals. Dual-write both.
                const isSlAptrxFamily =
                  apProgramId === 'SLAPTRX' ||
                  apProgramId === 'SLAPTRXPS' ||
                  apProgramId === 'SLAPTRXP' ||
                  apProgramId === 'SLAPTRXS' ||
                  apProgramId === 'SLAPPMTS';
                const isSlVchHdrsProgram = apProgramId === 'SLVCHHDRS';
                const shouldWriteApTransactionFacts = isSlVchHdrsProgram || isSlAptrxFamily;
                const shouldWriteApPayments =
                  isSlAptrxFamily || arApFlow === 'payments';
                const shouldWriteApOpen =
                  arApFlow === 'open' || isSlAptrxFamily || isSlVchHdrsProgram;

                if (shouldWriteApTransactionFacts) {
                  // SLVchHdrs is the canonical voucher-header source. The
                  // SLAptrx* stream repeats Type=V voucher rows alongside
                  // payment activity; do not turn those repeats into second
                  // invoice events. Preserve non-V events (P/A/C/D) from that
                  // stream so the ledger has actual settlements and credits.
                  // SLVchHdrs Type=A rows hold full adjusted totals, not the
                  // adjustment, so only the SLAptrx* Type=A rows are kept.
                  const apFactRecords = isSlAptrxFamily
                    ? records.filter(
                        (record) =>
                          String(pickString(record, ['Type', 'type']) || '')
                            .trim()
                            .toUpperCase() !== 'V'
                      )
                    : records.filter(
                        (record) =>
                          String(pickString(record, ['Type', 'type']) || '')
                            .trim()
                            .toUpperCase() !== 'A'
                      );
                  const apFactRows = await saveAPTransactionFacts(companyId, apFactRecords);
                  moduleRecordsCreated += apFactRows;
                }
                if (shouldWriteApPayments) {
                  moduleRecordsCreated += await saveAPPayments(companyId, records, context);
                }
                if (shouldWriteApOpen) {
                  const openRowsCreated = noFullPulls
                    ? await saveAPOpenBillsNoFullPullsDeltaState({
                        companyId,
                        snapshotDate,
                        frequency,
                        records,
                        context,
                      })
                    : await saveAPOpenBills(companyId, snapshotDate, frequency, records, context);
                  const agingRowsCreated = await saveAPAging(companyId, snapshotDate, frequency, records);
                  moduleRecordsCreated += openRowsCreated + agingRowsCreated;
                } else if (!shouldWriteApPayments) {
                  moduleRecordsCreated += await saveAPAging(companyId, snapshotDate, frequency, records);
                }
              }
              break;
            case 'customer':
              break;
            case 'sales':
              {
                const context = {
                  miProgram: programId || row.miProgram || row.module,
                  transaction: req.transaction,
                  cono: row.cono,
                  divi: row.divi,
                };
                if (debugSync) {
                  console.log(
                    JSON.stringify({
                      event: 'sync_sales_persist_start',
                      syncRunId,
                      salesProgram: salesProgramId,
                      recordsCount: records.length,
                      recordsAfterDateWindowCount: recordsAfterDateWindow.length,
                      elapsedMs: Date.now() - startedAt,
                    })
                  );
                }
                const isSlcoitemsProgram = String(salesProgramId || '').toUpperCase() === 'SLCOITEMS';
                const isSlInvItemsProgram = isInvoiceLineProgram(salesProgramId);
                const salesRowsCreated = isSlcoitemsProgram
                  ? await saveProductSales(companyId, snapshotDate, frequency, records)
                  : 0;
                if (debugSync) {
                  console.log(
                    JSON.stringify({
                      event: 'sync_sales_productsales_done',
                      syncRunId,
                      salesProgram: salesProgramId,
                      salesRowsCreated,
                      elapsedMs: Date.now() - startedAt,
                    })
                  );
                }
                const salesProgram = salesProgramId;
                // The CSI filter already scoped invoice lines to the window; the
                // invoice-date window would drop lines keyed after their date.
                const invoiceLineRecords = recordsAfterSiteFilter;
                const invoiceLineRowsCreated = isSlInvItemsProgram
                  ? await saveProductInvoiceLines(companyId, invoiceLineRecords, context)
                  : 0;
                if (invoiceLineRowsCreated > 0 && frequency === 'daily') {
                  try {
                    await rebuildSalesSnapshotsForInvoiceRecords(companyId, invoiceLineRecords);
                  } catch (snapshotError) {
                    const msg = snapshotError instanceof Error ? snapshotError.message : 'invoice-line sales snapshot rebuild failed';
                    errors.push(`Sales/rebuildSalesSnapshotsFromInvoiceLines: ${msg}`);
                  }
                }
                let slcosHydrationResult: { loaded: number; message?: string } | null = null;
                const invoiceHeaderRowsCreated =
                  salesProgram === 'SLINVHDRS'
                    ? await saveSalesInvoiceHeaders(companyId, snapshotDate, frequency, recordsAfterDateWindow, {
                        ...context,
                        resetSnapshot: !options?.bookmark,
                      })
                    : 0;
                if (salesProgram === 'SLINVHDRS') {
                  try {
                    const adjustments = await saveInvoiceAdjustmentLines(companyId, recordsAfterSiteFilter);
                    if (adjustments.minDay && adjustments.maxDay && frequency === 'daily') {
                      await rebuildDailySalesSnapshotsFromInvoiceLines(companyId, adjustments.minDay, adjustments.maxDay);
                    }
                  } catch (adjustmentError) {
                    const msg = adjustmentError instanceof Error ? adjustmentError.message : 'invoice adjustment save failed';
                    errors.push(`Sales/saveInvoiceAdjustmentLines: ${msg}`);
                  }
                }
                if (salesProgram === 'SLCOITEMS') {
                  slcosHydrationResult = await hydrateOrderLookupFromSlCos();
                  if (debugSync) {
                    console.log(
                      JSON.stringify({
                        event: 'sync_sales_slcos_hydration_done',
                        syncRunId,
                        salesProgram,
                        slcosHydrationResult,
                        orderCustomerLookupSize: orderCustomerLookup.size,
                        elapsedMs: Date.now() - startedAt,
                      })
                    );
                  }
                  try {
                    await saveCustomerSales(companyId, snapshotDate, frequency, records, orderCustomerLookup);
                  } catch (customerSalesError) {
                    const csMsg = customerSalesError instanceof Error ? customerSalesError.message : 'saveCustomerSales failed';
                    errors.push(`Sales/saveCustomerSales: ${csMsg}`);
                  }
                }
                const contractPersistResult =
                  salesProgram === 'SLCOITEMS'
                    ? await saveCustomerOrderLines(companyId, snapshotDate, frequency, recordsAfterDateWindow, {
                        ...context,
                        resetSnapshot: !options?.bookmark,
                        incrementalNoFullPulls: noFullPulls,
                        orderCustomerLookup,
                      })
                    : { persisted: 0, debug: null as any };
                if (debugSync) {
                  console.log(
                    JSON.stringify({
                      event: 'sync_sales_customerorderlines_done',
                      syncRunId,
                      salesProgram,
                      contractPersisted: Number(contractPersistResult?.persisted || 0),
                      elapsedMs: Date.now() - startedAt,
                    })
                  );
                }
                const contractRowsCreated = Number(contractPersistResult?.persisted || 0);
                if (salesProgram === 'SLCOITEMS') {
                  modulePersistDebug = {
                    orderCustomerLookupSize: orderCustomerLookup.size,
                    slcosHydration: slcosHydrationResult,
                    slcoitemsPersist: contractPersistResult.debug,
                  };
                }
                if (salesProgram === 'SLCOITEMS') {
                  // Rebuild customer contract status immediately after order-line load
                  // so Contract Total / Invoiced / Remaining stay in sync with sales data.
                  await upsertArContractSupportTables(companyId, snapshotDate, frequency);
                }
                moduleRecordsCreated = salesRowsCreated + contractRowsCreated + invoiceHeaderRowsCreated + invoiceLineRowsCreated;
              }
              break;
            case 'inventory':
              moduleRecordsCreated = await saveInventory(companyId, snapshotDate, frequency, records);
              break;
            case 'other':
              if (programId === 'SLVENDORS') {
                const isHistoricalDailySlice =
                  frequency === 'daily' &&
                  Boolean(options?.snapshotDateOverride);
                if (isHistoricalDailySlice) {
                  // SLVendors is current-state master data in this tenant.
                  // Avoid stamping the same current row across historical business dates.
                  await (prisma as any).vendorSnapshot?.deleteMany?.({
                    where: { companyId, frequency, snapshotDate: startOfUtcDay(snapshotDate) },
                  });
                  moduleRecordsCreated = 0;
                } else {
                  moduleRecordsCreated = await saveVendorSnapshots(companyId, snapshotDate, frequency, records, {
                    miProgram: row.miProgram || row.module,
                    transaction: req.transaction,
                    cono: row.cono,
                    divi: row.divi,
                    resetSnapshot: !options?.bookmark,
                  });
                }
                break;
              }
              moduleRecordsCreated = records.length;
              break;
            default:
              moduleRecordsCreated = records.length;
              break;
          }
          if (debugSync) {
            console.log(
              JSON.stringify({
                event: 'sync_request_persist_complete',
                syncRunId,
                moduleType,
                programId,
                absoluteProgramOffset,
                reqIndex,
                moduleRecordsCreated,
                elapsedMs: Date.now() - startedAt,
              })
            );
          }
          } catch (persistError) {
            const message = persistError instanceof Error ? persistError.message : 'Failed to persist records';
            errors.push(
              `${row.module}/${row.miProgram || row.endpointPath || req.transaction}: ${message} (credentials source: ${credentialSource})`
            );
          }
        }
      } else {
        errors.push(
          `${row.module}/${row.miProgram || row.endpointPath || req.transaction}: ${payloadMsg} (credentials source: ${credentialSource})`
        );
      }

      recordsCreated += moduleRecordsCreated;
      const requestDurationMs = Date.now() - startedAt;
      requestCount += 1;
      requestDurationTotalMs += requestDurationMs;
      if (statusText === 'success') {
        successRequestCount += 1;
      } else {
        failedRequestCount += 1;
      }
      const existingSyncTypeStats = syncTypeStats.get(syncType) || {
        requestCount: 0,
        successCount: 0,
        errorCount: 0,
        durationMs: 0,
        recordsImported: 0,
      };
      existingSyncTypeStats.requestCount += 1;
      existingSyncTypeStats.durationMs += requestDurationMs;
      existingSyncTypeStats.recordsImported += moduleRecordsCreated;
      if (statusText === 'success') {
        existingSyncTypeStats.successCount += 1;
      } else {
        existingSyncTypeStats.errorCount += 1;
      }
      syncTypeStats.set(syncType, existingSyncTypeStats);
      if (adaptivePressureEnabled) {
        recentPressureSamples.push({
          durationMs: requestDurationMs,
          failed: statusText !== 'success',
        });
        while (recentPressureSamples.length > adaptivePressureWindow) {
          recentPressureSamples.shift();
        }
        const sampleCount = recentPressureSamples.length;
        if (sampleCount >= Math.min(8, adaptivePressureWindow)) {
          const totalDuration = recentPressureSamples.reduce((sum, sample) => sum + sample.durationMs, 0);
          const failedCount = recentPressureSamples.reduce((sum, sample) => sum + (sample.failed ? 1 : 0), 0);
          const avgDurationMs = totalDuration / sampleCount;
          const errorRate = failedCount / sampleCount;
          const shouldThrottle = avgDurationMs >= adaptiveSlowRequestMs || errorRate >= adaptiveHighErrorRate;
          const shouldRecover = avgDurationMs <= adaptiveRecoverRequestMs && errorRate <= adaptiveLowErrorRate;
          if (shouldThrottle) {
            const nextPageScale = Math.max(adaptiveMinPageScale, Number((adaptivePageScale - 0.1).toFixed(2)));
            const nextTimeoutScale = Math.min(adaptiveMaxTimeoutScale, Number((adaptiveTimeoutScale + 0.1).toFixed(2)));
            if (nextPageScale !== adaptivePageScale || nextTimeoutScale !== adaptiveTimeoutScale) {
              adaptivePageScale = nextPageScale;
              adaptiveTimeoutScale = nextTimeoutScale;
              adaptiveThrottleAdjustments += 1;
            }
          } else if (shouldRecover) {
            const nextPageScale = Math.min(1, Number((adaptivePageScale + 0.1).toFixed(2)));
            const nextTimeoutScale = Math.max(1, Number((adaptiveTimeoutScale - 0.1).toFixed(2)));
            if (nextPageScale !== adaptivePageScale || nextTimeoutScale !== adaptiveTimeoutScale) {
              adaptivePageScale = nextPageScale;
              adaptiveTimeoutScale = nextTimeoutScale;
              adaptiveRecoveryAdjustments += 1;
            }
          }
        }
      }

      try {
        if (rawIngestEnabled) {
          const ingestedRecords = rawRecordsForIngest.slice(0, rawIngestRecordCap);
          let batchId: string = randomUUID();
          const syncWindowStartIso = syncWindow?.startDate ? syncWindow.startDate.toISOString() : null;
          const persistedEndpointPath =
            isSlVchHdrsProgramLike({ programId, row, endpointPath: effectiveEndpointPath })
              ? assertSlVchHdrsPersistedBatchPath(
                  effectiveEndpointPath,
                  'slvchhdrs.persist.raw_batch',
                  syncWindow
                )
              : effectiveEndpointPath || null;
          const bookmarkOut =
            continuation &&
            continuation.programOffset === absoluteProgramOffset &&
            continuation.requestOffset === reqIndex
              ? continuation.bookmark
              : null;
          const payloadHash = createHash('sha256')
            .update(
              `${companyId}|${syncRunId}|${moduleType}|${programId || ''}|${req.transaction}|${effectiveEndpointPath}|${rawRecordsForIngest.length}|${requestDurationMs}|${response.status}`
            )
            .digest('hex');
          try {
            await (prisma as any).inforRawBatch.create({
              data: {
                id: batchId,
                companyId,
                platform: 'INFOR_M3',
                syncRunId,
                frequency,
                mode: syncWindow?.mode || null,
                windowStart: syncWindow?.startDate || null,
                windowEnd: syncWindow?.endDate || null,
                businessDate: snapshotDate,
                module: row.module || null,
                miProgram: row.miProgram || null,
                transaction: req.transaction || null,
                endpointPath: persistedEndpointPath,
                pageNo: pagesFetched,
                bookmarkIn: inputBookmark,
                bookmarkOut,
                recordCount: ingestedRecords.length,
                httpStatus: response.status,
                durationMs: requestDurationMs,
                payloadHash,
                status: statusText,
                errorMessage: statusText === 'success' ? null : payloadMsg || null,
              },
            });
          } catch (rawBatchCreateError) {
            // P2002 = unique constraint on
            // (companyId, platform, syncRunId, module, miProgram, transaction, businessDate, pageNo, bookmarkIn).
            // This fires on chunk-level retries: a previous attempt of THIS exact
            // (syncRunId, miProgram, transaction, pageNo, bookmarkIn) already
            // persisted the batch + its records before crashing. Treat as
            // idempotent success and skip the child records insert (which would
            // otherwise FK-fail against the abandoned batchId).
            const code = (rawBatchCreateError as { code?: string })?.code;
            if (code === 'P2002') {
              const existingBatch = await (prisma as any).inforRawBatch.findFirst({
                where: {
                  companyId,
                  platform: 'INFOR_M3',
                  syncRunId,
                  module: row.module || null,
                  miProgram: row.miProgram || null,
                  transaction: req.transaction || null,
                  businessDate: snapshotDate,
                  pageNo: pagesFetched,
                  bookmarkIn: inputBookmark,
                },
                select: { id: true },
              });
              if (!existingBatch?.id) {
                throw rawBatchCreateError;
              }
              batchId = String(existingBatch.id);
              console.log(
                JSON.stringify({
                  event: 'sync_raw_batch_already_present',
                  syncRunId,
                  miProgram: row.miProgram || null,
                  transaction: req.transaction || null,
                  pageNo: pagesFetched,
                  bookmarkIn: inputBookmark,
                  recordCount: ingestedRecords.length,
                  existingBatchId: batchId,
                })
              );
            } else {
              throw rawBatchCreateError;
            }
          }
          if (ingestedRecords.length > 0) {
            // Drop records whose business date precedes our hard ingest floor.
            // See INFOR_RAW_MIN_BUSINESS_DATE_COMPACT. Records without a
            // configured business-date field (reference data) pass through.
            const eligibleRecords = ingestedRecords.filter(
              (record) => !recordIsBeforeMinBusinessDate(record, row.miProgram)
            );
            const skippedPreCutoff = ingestedRecords.length - eligibleRecords.length;
            if (skippedPreCutoff > 0) {
              console.log(
                JSON.stringify({
                  event: 'sync_record_skipped_pre_cutoff',
                  syncRunId,
                  miProgram: row.miProgram || null,
                  cutoffYyyymmdd: INFOR_RAW_MIN_BUSINESS_DATE_COMPACT,
                  skipped: skippedPreCutoff,
                  ingested: eligibleRecords.length,
                })
              );
            }
            if (eligibleRecords.length > 0) {
              const persistSourceRecordId = shouldPersistGlobalRawSourceRecordId(row.miProgram);
              const rawRows = eligibleRecords.map((record) => {
                const payloadJson = JSON.stringify(record);
                const sourceRecordHash = createHash('sha256').update(payloadJson).digest('hex');
                return {
                  id: randomUUID(),
                  batchId,
                  companyId,
                  platform: 'INFOR_M3',
                  syncRunId,
                  businessDate: snapshotDate,
                  module: row.module || null,
                  miProgram: row.miProgram || null,
                  transaction: req.transaction || null,
                  sourceRecordId: persistSourceRecordId ? resolveRawSourceRecordId(record) : null,
                  sourceRecordHash,
                  payload: record as Prisma.InputJsonValue,
                  fetchedAt: new Date(),
                };
              });
              const rawWriteBatchSize = Math.min(
                250,
                Math.max(25, Number(process.env.INFOR_RAW_RECORD_WRITE_BATCH_SIZE || 100))
              );
              let persistedRawCount = 0;
              for (let rawOffset = 0; rawOffset < rawRows.length; rawOffset += rawWriteBatchSize) {
                const rawBatch = rawRows.slice(rawOffset, rawOffset + rawWriteBatchSize);
                const written = await retryOnTransientPostgresWrite(
                  `inforRawRecord.createMany.${row.miProgram || 'unknown'}.${rawOffset}`,
                  () =>
                    (prisma as any).inforRawRecord.createMany({
                      data: rawBatch,
                      skipDuplicates: true,
                    })
                );
                const writtenCount =
                  written && typeof written === 'object' && 'count' in written
                    ? Number((written as { count?: unknown }).count || 0)
                    : 0;
                persistedRawCount += writtenCount;
              }
              if (persistedRawCount === 0) {
                const existingChildCount = await (prisma as any).inforRawRecord.count({
                  where: { batchId },
                });
                if (Number(existingChildCount || 0) === 0) {
                  // A task retry replays its chunk from the start, so sources
                  // that already persisted on the failed attempt return rows
                  // whose hashes exist under this run/day. Transforms read raw
                  // rows by syncRunId + businessDate, not batchId, so that is
                  // an idempotent replay only when every distinct hash is
                  // already present in this exact run scope.
                  const sourceRecordHashes = Array.from(
                    new Set(
                      rawRows
                        .map((rawRow) => String(rawRow.sourceRecordHash || '').trim())
                        .filter((hash) => hash.length > 0)
                    )
                  );
                  // Postgres caps a prepared statement at 32,767 bind variables.
                  const hashCountBatchSize = 10000;
                  let existingSameRunRecordCount = 0;
                  for (let hashOffset = 0; hashOffset < sourceRecordHashes.length; hashOffset += hashCountBatchSize) {
                    existingSameRunRecordCount += Number(
                      (await (prisma as any).inforRawRecord.count({
                        where: {
                          companyId,
                          platform: 'INFOR_M3',
                          syncRunId,
                          businessDate: snapshotDate,
                          miProgram: row.miProgram || null,
                          transaction: req.transaction || null,
                          sourceRecordHash: { in: sourceRecordHashes.slice(hashOffset, hashOffset + hashCountBatchSize) },
                        },
                      })) || 0
                    );
                  }
                  const reusedSameRunRecords =
                    sourceRecordHashes.length > 0 && existingSameRunRecordCount >= sourceRecordHashes.length;
                  // AR history rebuilds also intentionally reuse canonical
                  // SLARTRANS rows staged by prior runs.
                  const sourceProgramId = String(row.miProgram || '').trim().toUpperCase();
                  if (!reusedSameRunRecords && persistedArHistoryRebuildRun === null) {
                    const rebuildRun = await prisma.inforSyncRun.findFirst({
                      where: { id: syncRunId, companyId, mode: 'ar_history_rebuild' },
                      select: { id: true },
                    });
                    persistedArHistoryRebuildRun = Boolean(rebuildRun);
                  }
                  const isArHistoryReuse =
                    sourceProgramId === 'SLARTRANS' &&
                    (options?.fullArFactHistory === true || persistedArHistoryRebuildRun);
                  // Rows whose _ItemId an earlier run already stored (e.g. a failed
                  // run for the same business day) are skipped by the global
                  // sourceRecordId index, yet the transform reads this run's rows.
                  // Store this run's copy without the global id; the run-scoped
                  // hash key prevents duplicates within the run, and the transform
                  // dedupes by _ItemId.
                  let runScopedRawCount = 0;
                  if (!reusedSameRunRecords && !isArHistoryReuse && rawRows.some((rawRow) => rawRow.sourceRecordId)) {
                    for (let rawOffset = 0; rawOffset < rawRows.length; rawOffset += rawWriteBatchSize) {
                      const rawBatch = rawRows.slice(rawOffset, rawOffset + rawWriteBatchSize);
                      const written = await retryOnTransientPostgresWrite(
                        `inforRawRecord.createMany.${row.miProgram || 'unknown'}.${rawOffset}.runScoped`,
                        () =>
                          (prisma as any).inforRawRecord.createMany({
                            data: rawBatch.map((rawRow) => ({ ...rawRow, id: randomUUID(), sourceRecordId: null })),
                            skipDuplicates: true,
                          })
                      );
                      runScopedRawCount +=
                        written && typeof written === 'object' && 'count' in written
                          ? Number((written as { count?: unknown }).count || 0)
                          : 0;
                    }
                  }
                  if (reusedSameRunRecords) {
                    console.log(
                      `Raw ingest reusing ${sourceRecordHashes.length} already-persisted ${row.miProgram || 'unknown'} rows for ${syncRunId}.`
                    );
                  } else if (isArHistoryReuse) {
                    console.log(
                      `AR history rebuild reusing existing canonical SLARTRANS raw rows for ${syncRunId}.`
                    );
                  } else if (runScopedRawCount > 0) {
                    console.log(
                      `Raw ingest stored ${runScopedRawCount} run-scoped ${row.miProgram || 'unknown'} rows already persisted by an earlier run for ${syncRunId}.`
                    );
                  } else {
                    throw new Error(
                      `Raw ingest saved 0/${eligibleRecords.length} ${row.miProgram || 'unknown'} rows for this request (syncRunId=${syncRunId}). CSI returned rows but persist skipped them.`
                    );
                  }
                }
              }
            }
          }
          const sourceKey = resolveRawCompletenessSourceKey(moduleType);
          if (sourceKey && syncWindowStartIso) {
            await prisma.$executeRaw`
              INSERT INTO "InforRawCompleteness"
                ("id","companyId","platform","syncRunId","businessDate","sourceKey","isComplete","lastBatchId","statusMessage","lastSeenAt","createdAt","updatedAt")
              VALUES
                (${randomUUID()}, ${companyId}, 'INFOR_M3', ${syncRunId}, ${snapshotDate}, ${sourceKey}, false, ${batchId}, ${`ingested_chunk:${statusText}`}, NOW(), NOW(), NOW())
              ON CONFLICT ("companyId","platform","syncRunId","businessDate","sourceKey")
              DO UPDATE SET
                "lastBatchId" = EXCLUDED."lastBatchId",
                "statusMessage" = EXCLUDED."statusMessage",
                "lastSeenAt" = NOW(),
                "updatedAt" = NOW()
            `;
          }
        }

        const responseBodyForLog = isHistoricalDailySliceRequest ? null : response.body;
        bufferedApiSyncLogs.push({
          companyId,
          platform: 'INFOR_M3',
          syncType,
          status: statusText,
          recordsImported: moduleRecordsCreated,
          errorCount: statusText === 'success' ? 0 : 1,
          duration: requestDurationMs,
          errorDetails: ({
            syncRunId,
            module: row.module,
            miProgram: row.miProgram || null,
            resolvedProgramId: programId || null,
            absoluteProgramOffset,
            requestIndex: reqIndex,
            transaction: req.transaction,
            cono: row.cono || null,
            divi: row.divi || null,
            mongooseConfig: row.mongooseConfig || null,
            endpointPath: effectiveEndpointPath,
            credentialsSource: credentialSource,
            responseStatus: response.status,
            sitePolicy,
            requestedSite: requestedSite || null,
            siteDetected,
            sourceRecordCount: rawRecords.length,
            storedRawRecordCount: rawRecordsForIngest.length,
            postWindowRecordCount: recordsAfterDateWindow.length,
            persistedRecordCount: records.length,
            companyRollupApplied: shouldAggregateForRollup,
            pagesFetched,
            paginationTruncated,
            rawIngestEnabled,
            rawIngestOnly,
            syncWindow: syncWindow
              ? {
                  mode: syncWindow.mode,
                  startDate: syncWindow.startDate.toISOString(),
                  endDate: syncWindow.endDate.toISOString(),
                }
              : null,
            optionalProgramSkipped: optionalProgramMissing,
            optionalProgramSkipReason:
              optionalProgramMissing || optionalProgramFilterUnsupported ? payloadMsg : null,
            persistDebug: modulePersistDebug,
            response: responseBodyForLog,
          } as unknown as Prisma.InputJsonValue),
        });
        if (bufferedApiSyncLogs.length >= apiSyncLogMaxBuffer) {
          await flushBufferedApiSyncLogs(false, 'backpressure');
        } else {
          await flushBufferedApiSyncLogs(false, 'size');
          await flushBufferedApiSyncLogs(false, 'time');
        }
      } catch (logWriteError) {
        const logWriteMessage =
          logWriteError instanceof Error ? logWriteError.message : 'Failed to buffer ApiSyncLog';
        errors.push(`rawIngest_or_log_write: ${logWriteMessage}`);
        console.warn(
          JSON.stringify({
            event: 'raw_ingest_or_log_write_failed',
            syncRunId,
            moduleType,
            programId,
            absoluteProgramOffset,
            reqIndex,
            rawIngestEnabled,
            rawIngestOnly,
            message: logWriteMessage,
          })
        );
      }

      if (continuation) break;
    }
    if (continuation) break;
  }

  if (!continuation && nextProgramOffset !== null) {
    continuation = {
      programOffset: nextProgramOffset,
      requestOffset: 0,
      bookmark: null,
      programEndOffset:
        effectiveProgramEndOffset < totalProgramRows ? effectiveProgramEndOffset : undefined,
    };
  }

  if (!continuation && !rawIngestOnly) {
    // Finalize open-item snapshot after all continuation pages are applied.
    // During continuation accumulation we may temporarily carry zero/negative
    // balances; keep only true open invoices at completion.
    const snapshotDayStart = startOfUtcDay(snapshotDate);
    const snapshotDayEnd = new Date(snapshotDayStart.getTime() + 24 * 60 * 60 * 1000);
    await prisma.aROpenInvoiceSnapshot.deleteMany({
      where: {
        companyId,
        frequency,
        snapshotDate: { gte: snapshotDayStart, lt: snapshotDayEnd },
        amountDueHome: { lte: 0 },
      },
    });
    const shouldSkipDailySnapshotHydration =
      frequency === 'daily' &&
      (
        options?.deferDailySnapshotHydration === true ||
        (syncWindow?.mode === 'backfill' && (isArBackfillFastPath || skipDailySnapshotHydrationForArBackfill))
      );
    if (!shouldSkipDailySnapshotHydration) {
      try {
        const dailySnapshotOutcome = await upsertDailyFinancialSnapshotFromOperationalTables(
          companyId,
          snapshotDate,
          frequency
        );
        if (!dailySnapshotOutcome.written || dailySnapshotOutcome.staleOrMissingSources.length > 0) {
          const staleList = dailySnapshotOutcome.staleOrMissingSources.join(', ') || 'none';
          const message = !dailySnapshotOutcome.written
            ? `Daily financial snapshot skipped: source data stale/missing for target ${dailySnapshotOutcome.targetSnapshotDate}.`
            : `Daily financial snapshot used prior source dates for target ${dailySnapshotOutcome.targetSnapshotDate}.`;
          await prisma.apiSyncLog.create({
            data: {
              companyId,
              platform: 'INFOR_M3',
              syncType: 'operational_data_sync',
              status: 'warning',
              recordsImported: dailySnapshotOutcome.written ? 1 : 0,
              errorCount: 0,
              errorDetails: {
                syncRunId,
                module: 'DAILY_FINANCIAL',
                transaction: 'UPSERT_SNAPSHOT',
                responseMessage: `${message} Sources: ${staleList}.`,
                targetSnapshotDate: dailySnapshotOutcome.targetSnapshotDate,
                staleSources: dailySnapshotOutcome.staleOrMissingSources,
                sourceDates: dailySnapshotOutcome.sourceDates,
                reason: dailySnapshotOutcome.reason || null,
              } as unknown as Prisma.InputJsonValue,
            },
          });
          if (!dailySnapshotOutcome.written) {
            errors.push(
              `daily-financial-snapshot: ${message} ${dailySnapshotOutcome.reason || 'No DailyFinancialSnapshot row written.'}`
            );
          }
        }
      } catch (dailyPersistError) {
        const message =
          dailyPersistError instanceof Error ? dailyPersistError.message : 'Failed to upsert DailyFinancialSnapshot row';
        errors.push(`daily-financial-snapshot: ${message}`);
      }
    }
  }

  while (bufferedApiSyncLogs.length > 0) {
    await flushBufferedApiSyncLogs(true, 'final');
  }

  if (!options?.skipPrune && !continuation && !rawIngestOnly) {
    await pruneCompanyOperationalData(companyId);
  }
  try {
    await seedUnmappedAccountsFromGlSources(companyId, glAccountMasterById);
  } catch (seedError) {
    const message =
      seedError instanceof Error ? seedError.message : 'Failed to seed unmapped GL accounts into Data Mapping';
    errors.push(`account-mapping-seed: ${message}`);
  }
  const syncTypeBreakdown = Array.from(syncTypeStats.entries())
    .map(([syncType, stats]) => {
      const avgDurationMs = stats.requestCount > 0 ? Math.round(stats.durationMs / stats.requestCount) : 0;
      const recordsPerSecond = stats.durationMs > 0
        ? Number(((stats.recordsImported * 1000) / stats.durationMs).toFixed(2))
        : 0;
      return {
        syncType,
        requestCount: stats.requestCount,
        successCount: stats.successCount,
        errorCount: stats.errorCount,
        recordsImported: stats.recordsImported,
        totalDurationMs: stats.durationMs,
        avgDurationMs,
        recordsPerSecond,
      };
    })
    .sort((a, b) => b.recordsImported - a.recordsImported);

  try {
    await prisma.apiSyncLog.create({
      data: {
        companyId,
        platform: 'INFOR_M3',
        syncType: 'operational_run_summary',
        status: errors.length === 0 ? 'success' : 'warning',
        recordsImported: recordsCreated,
        errorCount: errors.length,
        duration: Date.now() - syncStartedAtMs,
        errorDetails: {
          syncRunId,
          frequency,
          hasMore: continuation !== null,
          totalProgramRows,
          requestCount,
          successRequestCount,
          failedRequestCount,
          avgRequestDurationMs: requestCount > 0 ? Math.round(requestDurationTotalMs / requestCount) : 0,
          apiSyncLogFlushCount,
          apiSyncLogRowsFlushed,
          apiSyncLogBackpressureFlushCount,
          apiSyncLogBufferedWriteFailures: bufferedApiSyncLogWriteFailures,
          adaptivePressure: {
            enabled: adaptivePressureEnabled,
            windowSize: adaptivePressureWindow,
            slowRequestMs: adaptiveSlowRequestMs,
            recoverRequestMs: adaptiveRecoverRequestMs,
            highErrorRate: adaptiveHighErrorRate,
            lowErrorRate: adaptiveLowErrorRate,
            minPageScale: adaptiveMinPageScale,
            maxTimeoutScale: adaptiveMaxTimeoutScale,
            finalPageScale: adaptivePageScale,
            finalTimeoutScale: adaptiveTimeoutScale,
            throttleAdjustments: adaptiveThrottleAdjustments,
            recoveryAdjustments: adaptiveRecoveryAdjustments,
            sampledRequests: recentPressureSamples.length,
          },
          syncTypeBreakdown,
          rawIngest: {
            enabled: rawIngestEnabled,
            ingestOnly: rawIngestOnly,
            recordCapPerBatch: rawIngestRecordCap,
          },
          runMode: syncWindow?.mode || null,
          syncWindow: syncWindow
            ? {
                startDate: syncWindow.startDate.toISOString(),
                endDate: syncWindow.endDate.toISOString(),
              }
            : null,
        } as unknown as Prisma.InputJsonValue,
      },
    });
  } catch (summaryLogError) {
    const message =
      summaryLogError instanceof Error ? summaryLogError.message : 'Failed to write operational run summary log';
    errors.push(`apiSyncLog_summary_write: ${message}`);
  }

  return {
    success: errors.length === 0,
    recordsCreated,
    errors,
    credentialSource,
    hasMore: continuation !== null,
    nextProgramOffset: continuation ? continuation.programOffset : null,
    continuation,
    totalProgramRows,
  };
}

type InforRawTransformResult = {
  success: boolean;
  daysProcessed: number;
  rawRecordsRead: number;
  recordsCreated: number;
  errors: string[];
};

function asRawRecordPayload(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export async function transformInforM3RawRun(options: {
  companyId: string;
  syncRunId: string;
  frequency?: 'daily' | 'weekly' | 'monthly';
  businessDateIso?: string;
  maxBusinessDates?: number;
  batchSize?: number;
  /** Rebuild from global, deduplicated SLARTRANS raw records across prior runs. */
  reuseCanonicalSlArtrans?: boolean;
  /** Rebuild AR facts without rewriting point-in-time invoice snapshots. */
  arFactsOnly?: boolean;
  /** Rebuild AP payment events without replaying voucher headers. */
  apPaymentsOnly?: boolean;
  /**
   * The unmapped-account seed scans every GL fact for the company. Multi-day
   * replays set this and seed once after the last day instead of per day.
   */
  skipAccountMappingSeed?: boolean;
}): Promise<InforRawTransformResult> {
  const companyId = String(options.companyId || '').trim();
  const syncRunId = String(options.syncRunId || '').trim();
  const frequency = options.frequency || 'daily';
  const reuseCanonicalSlArtrans = options.reuseCanonicalSlArtrans === true;
  const arFactsOnly = options.arFactsOnly === true || reuseCanonicalSlArtrans;
  const apPaymentsOnly = options.apPaymentsOnly === true;
  const errors: string[] = [];
  if (!companyId) return { success: false, daysProcessed: 0, rawRecordsRead: 0, recordsCreated: 0, errors: ['Missing companyId'] };
  if (!syncRunId) return { success: false, daysProcessed: 0, rawRecordsRead: 0, recordsCreated: 0, errors: ['Missing syncRunId'] };

  const maxBusinessDatesRaw = Number(options.maxBusinessDates || 0);
  const maxBusinessDates =
    Number.isFinite(maxBusinessDatesRaw) && maxBusinessDatesRaw > 0
      ? Math.min(366, Math.max(1, Math.floor(maxBusinessDatesRaw)))
      : null;
  const batchSizeRaw = Number(options.batchSize || 2000);
  const batchSize =
    Number.isFinite(batchSizeRaw) && batchSizeRaw > 0
      ? Math.min(10000, Math.max(25, Math.floor(batchSizeRaw)))
      : 2000;

  const requestedBusinessDate = String(options.businessDateIso || '').trim();
  const businessDateFilter =
    requestedBusinessDate.length === 10 && /^\d{4}-\d{2}-\d{2}$/.test(requestedBusinessDate)
      ? requestedBusinessDate
      : null;

  // Use both batch-level and record-level business dates. Some historical runs
  // can have complete raw records while batch-date coverage is sparse; relying on
  // batches alone can skip transform days and leave downstream snapshots empty.
  const businessDateRows = await prisma.$queryRaw<Array<{ businessDate: Date }>>`
    SELECT DISTINCT "businessDate"
    FROM (
      SELECT b."businessDate"
      FROM "InforRawBatch" b
      WHERE b."companyId" = ${companyId}
        AND b.platform = 'INFOR_M3'
        ${reuseCanonicalSlArtrans
          ? Prisma.sql`AND UPPER(COALESCE(b."miProgram", '')) = 'SLARTRANS'`
          : Prisma.sql`AND b."syncRunId" = ${syncRunId}`}
        ${businessDateFilter ? Prisma.sql`AND b."businessDate" = ${new Date(`${businessDateFilter}T00:00:00.000Z`)}` : Prisma.sql``}

      UNION

      SELECT r."businessDate"
      FROM "InforRawRecord" r
      WHERE r."companyId" = ${companyId}
        AND r.platform = 'INFOR_M3'
        ${reuseCanonicalSlArtrans
          ? Prisma.sql`AND UPPER(COALESCE(r."miProgram", '')) = 'SLARTRANS'`
          : Prisma.sql`AND r."syncRunId" = ${syncRunId}`}
        ${businessDateFilter ? Prisma.sql`AND r."businessDate" = ${new Date(`${businessDateFilter}T00:00:00.000Z`)}` : Prisma.sql``}
    ) q
    WHERE q."businessDate" IS NOT NULL
    ORDER BY "businessDate" ASC
    ${maxBusinessDates ? Prisma.sql`LIMIT ${maxBusinessDates}` : Prisma.sql``}
  `;

  let daysProcessed = 0;
  let rawRecordsRead = 0;
  let recordsCreated = 0;
  const cumulativeApPaymentsByKey = new Map<string, Record<string, unknown>>();
  const cumulativeApOpenByKey = new Map<string, Record<string, unknown>>();
  const cumulativeApFactsByKey = new Map<string, Record<string, unknown>>();
  for (const businessDateRow of businessDateRows) {
    const snapshotDate = startOfUtcDay(new Date(businessDateRow.businessDate));
    const rawByModuleProgram = new Map<string, {
      moduleType: ReturnType<typeof classifyModule>;
      module: string;
      miProgram: string;
      transaction: string;
      records: Record<string, unknown>[];
    }>();

    const dedupByProgram = new Map<string, Map<string, Record<string, unknown>>>();
    let cursorId: string | null = null;
    while (true) {
      // Must filter by this run. After persist started storing SLLedgers
      // children, loading every historical payload for the calendar day OOM'd
      // the 2 GB worker (4k CSI rows × N re-pulls).
      const rows = await (prisma as any).inforRawRecord.findMany({
        where: {
          companyId,
          platform: { in: ['INFOR_M3', 'INFOR_CSI'] },
          ...(reuseCanonicalSlArtrans
            ? { miProgram: { equals: 'SLARTRANS', mode: 'insensitive' } }
            : { syncRunId }),
          businessDate: snapshotDate,
        },
        select: {
          id: true,
          module: true,
          miProgram: true,
          transaction: true,
          payload: true,
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
        take: batchSize,
      });
      if (!rows.length) break;
      for (const row of rows) {
        const payload = asRawRecordPayload(row.payload);
        if (!payload) continue;
        const moduleName = String(row.module || '').trim();
        const miProgram = String(row.miProgram || '').trim().toUpperCase();
        if (reuseCanonicalSlArtrans && miProgram !== 'SLARTRANS') continue;
        // A targeted AP recovery replaces payment events only. Replaying
        // SLVCHHDRS here can create duplicate voucher-header adjustment rows;
        // those headers are deliberately preserved outside this recovery path.
        if (
          apPaymentsOnly &&
          !['SLAPPMTS', 'SLAPTRXP', 'SLAPTRXPS', 'SLAPTRX', 'SLAPTRXS'].includes(miProgram)
        ) {
          continue;
        }
        const transaction = String(row.transaction || 'CSI_LOAD').trim() || 'CSI_LOAD';
        const moduleType = classifyModuleFromProgramId(miProgram) ?? classifyModule(moduleName);
        const key = `${moduleType}||${miProgram}||${transaction}`;
        if (!rawByModuleProgram.has(key)) {
          rawByModuleProgram.set(key, { moduleType, module: moduleName, miProgram, transaction, records: [] });
        }

        const itemId = String(payload['_ItemId'] || payload['RowPointer'] || payload['rowPointer'] || '').trim();
        if (itemId) {
          if (!dedupByProgram.has(key)) dedupByProgram.set(key, new Map());
          dedupByProgram.get(key)!.set(itemId, payload);
        } else {
          rawByModuleProgram.get(key)!.records.push(payload);
        }
      }
      rawRecordsRead += rows.length;
      cursorId = String(rows[rows.length - 1].id);
    }
    for (const [key, itemMap] of Array.from(dedupByProgram.entries())) {
      const group = rawByModuleProgram.get(key);
      if (group) {
        for (const payload of Array.from(itemMap.values())) {
          group.records.push(payload);
        }
      }
    }

    const rawSourceKeys = new Set<NonNullable<ReturnType<typeof resolveRawCompletenessSourceKey>>>();
    const completedSourceKeys = new Set<NonNullable<ReturnType<typeof resolveRawCompletenessSourceKey>>>();
    const sourceErrorMessages = new Map<NonNullable<ReturnType<typeof resolveRawCompletenessSourceKey>>, string>();
    for (const item of Array.from(rawByModuleProgram.values())) {
      if (item.records.length === 0) continue;
      const sourceKey = resolveRawCompletenessSourceKey(item.moduleType);
      if (sourceKey) rawSourceKeys.add(sourceKey);
    }

    const glAccountMasterById = new Map<string, GlAccountMasterEntry>();
    for (const item of Array.from(rawByModuleProgram.values())) {
      if (item.moduleType !== 'gl' || !GL_ACCOUNT_MASTER_PROGRAM_IDS.has(item.miProgram)) continue;
      for (const record of item.records) {
        const parsed = parseGlAccountMasterEntry(record);
        if (!parsed) continue;
        const key = normalizeGlAccountKey(parsed.accountId);
        if (!key) continue;
        const existing = glAccountMasterById.get(key);
        if (!existing) {
          glAccountMasterById.set(key, parsed);
          continue;
        }
        glAccountMasterById.set(key, {
          accountId: existing.accountId || parsed.accountId,
          accountName: existing.accountName || parsed.accountName,
          accountType: existing.accountType || parsed.accountType,
          accountCategory: existing.accountCategory || parsed.accountCategory,
        });
      }
    }

    try {
      const cashRecords = Array.from(rawByModuleProgram.values())
        .filter((item) => item.moduleType === 'cash')
        .flatMap((item) => item.records);
      if (cashRecords.length > 0) {
        const cashRowsCreated = await saveCash(companyId, snapshotDate, frequency, cashRecords);
        recordsCreated += cashRowsCreated;
        if (cashRowsCreated <= 0) {
          throw new Error(
            `Cash raw replay read ${cashRecords.length} records but wrote 0 CashSnapshot rows for ${snapshotDate.toISOString().slice(0, 10)}.`
          );
        }
        completedSourceKeys.add('cash');
      }

      const arCustDrfts = Array.from(rawByModuleProgram.values())
        .filter((item) => item.moduleType === 'ar' && item.miProgram === 'SLCUSTDRFTS')
        .flatMap((item) => item.records);
      const arTrans = Array.from(rawByModuleProgram.values())
        .filter((item) => item.moduleType === 'ar' && item.miProgram === 'SLARTRANS')
        .flatMap((item) => item.records);
      const arOpenSource = arCustDrfts.length > 0 ? arCustDrfts : arTrans;
      try {
        if (!arFactsOnly && arOpenSource.length > 0) {
          recordsCreated += await saveAROpenInvoices(companyId, snapshotDate, frequency, arOpenSource, {
            miProgram: arCustDrfts.length > 0 ? 'SLCUSTDRFTS' : 'SLARTRANS',
            transaction: 'RAW_REPLAY',
            resetSnapshot: true,
          });
          recordsCreated += await saveARAging(companyId, snapshotDate, frequency, arOpenSource);
        }
        if (arTrans.length > 0) {
          // Keep the AR event ledger populated during raw replay, matching
          // the direct-sync path and AP replay behavior. The fact table's
          // unique key plus skipDuplicates makes repeated replays idempotent.
          recordsCreated += await saveARTransactionFacts(companyId, arTrans);
          recordsCreated += await saveARPayments(companyId, arTrans, {
            miProgram: 'SLARTRANS',
            transaction: 'RAW_REPLAY',
          });
          if (!arFactsOnly) {
            await upsertArContractSupportTables(companyId, snapshotDate, frequency);
          }
        }
        if (arOpenSource.length > 0 || arTrans.length > 0) {
          completedSourceKeys.add('ar');
        }
      } catch (arError) {
        const message = arError instanceof Error ? arError.message : 'AR raw replay failed';
        sourceErrorMessages.set('ar', message);
        errors.push(`${snapshotDate.toISOString().slice(0, 10)} ar: ${message}`);
      }

      const apPayments = Array.from(rawByModuleProgram.values())
        .filter((item) =>
          item.moduleType === 'ap' &&
          ['SLAPPMTS', 'SLAPTRXP', 'SLAPTRXPS', 'SLAPTRX', 'SLAPTRXS'].includes(item.miProgram)
        )
        .flatMap((item) => item.records);
      const apOpen = Array.from(rawByModuleProgram.values())
        .filter((item) => item.moduleType === 'ap')
        .flatMap((item) => item.records);
      const apRecordIdentity = (record: Record<string, unknown>): string => {
        const voucher = pickString(record, ['Voucher', 'voucher', 'billNo', 'billNumber', 'invoiceNo', 'InvNum', 'SINO']) || '';
        const vendorId = pickString(record, VENDOR_ID_KEYS) || '';
        const recordDate = pickString(record, ['RecordDate', 'recordDate', 'DistDate', 'InvDate', 'date']) || '';
        const rowPointer = pickString(record, ['RowPointer', 'rowPointer', '_ItemId']) || '';
        const type = pickString(record, ['Type', 'type']) || '';
        return [vendorId, voucher, type, recordDate, rowPointer].join('||');
      };
      for (const record of apOpen) {
        // The event store must see every record the live sync path would see.
        // resolveApBillDateFromRecord returns the *invoice* date even on a
        // payment row, so filtering the event store by AP_MIN_BILL_DATE drops
        // payments settling invoices older than the floor while the fact
        // writer's own 2023-01-01 floor still admits those invoices. Atlantic
        // ended up with 1,249 vouchers and 560 payments in 2023 and $6.2M
        // permanently open. The bill-date window stays on the open-bill and
        // aging snapshots below, which are as-of views and genuinely want it.
        cumulativeApFactsByKey.set(apRecordIdentity(record), record);
        const billDate = resolveApBillDateFromRecord(record);
        if (!isApDateWithinHistoryWindow(billDate)) continue;
        cumulativeApOpenByKey.set(apRecordIdentity(record), record);
      }
      for (const record of apPayments) {
        const billDate = resolveApBillDateFromRecord(record);
        if (!isApDateWithinHistoryWindow(billDate)) continue;
        cumulativeApPaymentsByKey.set(apRecordIdentity(record), record);
      }
      const cumulativeApFacts = Array.from(cumulativeApFactsByKey.values());
      if (cumulativeApFacts.length > 0) {
        recordsCreated += await saveAPTransactionFacts(companyId, cumulativeApFacts);
      }
      const cumulativeApOpen = Array.from(cumulativeApOpenByKey.values());
      if (cumulativeApOpen.length > 0) {
        recordsCreated += await saveAPOpenBills(companyId, snapshotDate, frequency, cumulativeApOpen, {
          miProgram: 'AP_OPEN',
          transaction: 'RAW_REPLAY',
        });
        recordsCreated += await saveAPAging(companyId, snapshotDate, frequency, cumulativeApOpen);
      }
      if (cumulativeApPaymentsByKey.size > 0) {
        recordsCreated += await saveAPPayments(companyId, Array.from(cumulativeApPaymentsByKey.values()), {
          miProgram: 'AP_PAYMENTS',
          transaction: 'RAW_REPLAY',
        });
      }
      if (apOpen.length > 0 || apPayments.length > 0) {
        completedSourceKeys.add('ap');
      }

      const glTrans = Array.from(rawByModuleProgram.values())
        .filter((item) => item.moduleType === 'gl' && item.miProgram === 'SLGLTRANS')
        .flatMap((item) => item.records);
      if (glTrans.length > 0) {
        recordsCreated += await saveGLTransactionFacts(
          companyId,
          glTrans,
          { miProgram: 'SLGLTRANS', transaction: 'RAW_REPLAY' },
          glAccountMasterById
        );
        recordsCreated += await saveBalanceMovementsFromGl(companyId, frequency, glTrans, glAccountMasterById);
      }

      const glLedgers = Array.from(rawByModuleProgram.values())
        .filter((item) => item.moduleType === 'gl' && item.miProgram.toUpperCase() === 'SLLEDGERS')
        .flatMap((item) => item.records);
      if (glLedgers.length > 0) {
        recordsCreated += await saveGLTransactionFacts(
          companyId,
          glLedgers,
          { miProgram: 'SLLedgers', transaction: 'RAW_REPLAY' },
          glAccountMasterById
        );
        recordsCreated += await saveBalanceMovementsFromGl(companyId, frequency, glLedgers, glAccountMasterById);
      }

      const glPeriodBalances = Array.from(rawByModuleProgram.values())
        .filter((item) => item.moduleType === 'gl' && item.miProgram.toUpperCase() === 'GLACCTPERIODBALANCES')
        .flatMap((item) => item.records);
      if (glPeriodBalances.length > 0) {
        recordsCreated += await saveBalanceSheetAccountAnchorsFromPeriodBalances(
          companyId,
          glPeriodBalances,
          { miProgram: 'GLAcctPeriodBalances', transaction: 'RAW_REPLAY' },
          glAccountMasterById
        );
      }

      const inventoryRecords = Array.from(rawByModuleProgram.values())
        .filter((item) => item.moduleType === 'inventory')
        .flatMap((item) => item.records);
      if (inventoryRecords.length > 0) {
        const inventoryRowsCreated = await saveInventory(companyId, snapshotDate, frequency, inventoryRecords);
        recordsCreated += inventoryRowsCreated;
        if (inventoryRowsCreated <= 0) {
          throw new Error(
            `Inventory raw replay read ${inventoryRecords.length} records but wrote 0 InventorySnapshot rows for ${snapshotDate.toISOString().slice(0, 10)}.`
          );
        }
        completedSourceKeys.add('inventory');
      }

      const salesProgramItems = Array.from(rawByModuleProgram.values()).filter((item) => item.moduleType === 'sales');
      const salesInvoiceHeaderRecords = salesProgramItems
        .filter((item) => String(item.miProgram || '').toUpperCase() === 'SLINVHDRS')
        .flatMap((item) => item.records);
      if (salesInvoiceHeaderRecords.length > 0) {
        const invoiceHeaderRowsCreated = await saveSalesInvoiceHeaders(
          companyId,
          snapshotDate,
          frequency,
          salesInvoiceHeaderRecords,
          {
            miProgram: 'SLINVHDRS',
            transaction: 'RAW_REPLAY',
            resetSnapshot: true,
          }
        );
        recordsCreated += invoiceHeaderRowsCreated;
        if (invoiceHeaderRowsCreated > 0) {
          completedSourceKeys.add('sales');
        }
      }
      const invoiceLineProgramItems = salesProgramItems.filter((item) => isInvoiceLineProgram(item.miProgram));
      for (const item of invoiceLineProgramItems) {
        try {
          const invoiceLineRowsCreated = await saveProductInvoiceLines(companyId, item.records, { miProgram: item.miProgram });
          recordsCreated += invoiceLineRowsCreated;
          if (invoiceLineRowsCreated > 0 && frequency === 'daily') {
            await rebuildSalesSnapshotsForInvoiceRecords(companyId, item.records);
          }
        } catch (invoiceLineError) {
          const msg = invoiceLineError instanceof Error ? invoiceLineError.message : 'invoice-line replay failed';
          errors.push(`transform/saveProductInvoiceLines: ${msg}`);
        }
      }
      if (salesInvoiceHeaderRecords.length > 0) {
        try {
          const adjustments = await saveInvoiceAdjustmentLines(companyId, salesInvoiceHeaderRecords);
          recordsCreated += adjustments.saved;
          if (adjustments.minDay && adjustments.maxDay && frequency === 'daily') {
            await rebuildDailySalesSnapshotsFromInvoiceLines(companyId, adjustments.minDay, adjustments.maxDay);
          }
        } catch (adjustmentError) {
          const msg = adjustmentError instanceof Error ? adjustmentError.message : 'invoice adjustment replay failed';
          errors.push(`transform/saveInvoiceAdjustmentLines: ${msg}`);
        }
      }
      const slcoitemsRecords = salesProgramItems
        .filter((item) => String(item.miProgram || '').toUpperCase() === 'SLCOITEMS')
        .flatMap((item) => item.records);
      if (slcoitemsRecords.length > 0) {
        const orderCustomerLookup = new Map<string, { customerId: string | null; customerName: string; orderDate: Date | null }>();
        const salesHeaderRecords = salesProgramItems
          .filter((item) => {
            const p = String(item.miProgram || '').toUpperCase();
            return p === 'SLCOHDRS' || p === 'SLCOS';
          })
          .flatMap((item) => item.records);
        for (const record of salesHeaderRecords) {
          const orderId = normalizeOrderJoinKey(
            pickString(record, ['CoNum', 'CONUM', 'coNum', 'orderNo', 'orderNumber', 'OrderNum'])
          );
          if (!orderId) continue;
          const customerComposite = pickString(record, ['DerCustNoName', 'customerComposite', 'CustNumName']);
          const customerName =
            pickCustomerDisplayName(record) ||
            pickString(record, ['BillToName', 'CustName', 'DerCustName', ...CUSTOMER_NAME_KEYS]) ||
            `Unknown Customer`;
          const customerId =
            pickString(record, ['CustNum', 'custNum', 'CoCustNum', 'CustNo', ...CUSTOMER_ID_KEYS]) ||
            parseCustomerIdFromComposite(customerComposite);
          const orderDate = firstRecordDate(record, ['OrderDate', 'orderDate']);
          const existing = orderCustomerLookup.get(orderId);
          if (!existing) {
            orderCustomerLookup.set(orderId, {
              customerId: customerId || null,
              customerName,
              orderDate: orderDate || null,
            });
            continue;
          }
          orderCustomerLookup.set(orderId, {
            customerId: existing.customerId || customerId || null,
            customerName: existing.customerName || customerName,
            orderDate: existing.orderDate || orderDate || null,
          });
        }
        try {
          recordsCreated += await saveCustomerSales(companyId, snapshotDate, frequency, slcoitemsRecords, orderCustomerLookup);
        } catch (csError) {
          const msg = csError instanceof Error ? csError.message : 'saveCustomerSales failed';
          errors.push(`transform/saveCustomerSales: ${msg}`);
        }
        try {
          recordsCreated += await saveProductSales(companyId, snapshotDate, frequency, slcoitemsRecords);
        } catch (psError) {
          const msg = psError instanceof Error ? psError.message : 'saveProductSales failed';
          errors.push(`transform/saveProductSales: ${msg}`);
        }
        try {
          const contractPersistResult = await saveCustomerOrderLines(companyId, snapshotDate, frequency, slcoitemsRecords, {
            miProgram: 'SLCOITEMS',
            transaction: 'RAW_REPLAY',
            resetSnapshot: true,
            orderCustomerLookup,
          });
          recordsCreated += Number(contractPersistResult?.persisted || 0);
          recordsCreated += await enrichCustomerOrderLineItemsFromRaw({
            companyId,
            snapshotDate,
            frequency,
            syncRunId,
          });
          await upsertArContractSupportTables(companyId, snapshotDate, frequency);
          completedSourceKeys.add('sales');
        } catch (salesError) {
          const msg = salesError instanceof Error ? salesError.message : 'saveCustomerOrderLines failed';
          sourceErrorMessages.set('sales', msg);
          errors.push(`${snapshotDate.toISOString().slice(0, 10)} sales: ${msg}`);
        }
      } else if (salesProgramItems.length > 0) {
        // SLCos/SLCoHdrs can be lookup-only context for later SLCoitems pages.
        // If a day has sales raw but no output-producing sales IDO, do not mark
        // it as a transform failure.
        completedSourceKeys.add('sales');
      } else if (rawSourceKeys.has('sales')) {
        // SLCUSTOMERS maps to the sales completeness key but has no sales
        // output; without this, customer-only days stay incomplete forever.
        completedSourceKeys.add('sales');
      }

      const vendorRecords = Array.from(rawByModuleProgram.values())
        .filter((item) => item.miProgram === 'SLVENDORS')
        .flatMap((item) => item.records);
      if (vendorRecords.length > 0) {
        recordsCreated += await saveVendorSnapshots(companyId, snapshotDate, frequency, vendorRecords, {
          miProgram: 'SLVENDORS',
          transaction: 'RAW_REPLAY',
          resetSnapshot: true,
        });
      }

      await prisma.aROpenInvoiceSnapshot.deleteMany({
        where: {
          companyId,
          frequency,
          snapshotDate: { gte: snapshotDate, lt: new Date(snapshotDate.getTime() + 24 * 60 * 60 * 1000) },
          amountDueHome: { lte: 0 },
        },
      });
      await upsertDailyFinancialSnapshotFromOperationalTables(companyId, snapshotDate, frequency);

      const completenessRows = await (prisma as any).inforRawCompleteness.findMany({
        where: {
          companyId,
          platform: 'INFOR_M3',
          syncRunId,
          businessDate: snapshotDate,
        },
        select: { sourceKey: true },
      });
      for (const row of completenessRows) {
        const sourceKey = String(row.sourceKey || '') as NonNullable<ReturnType<typeof resolveRawCompletenessSourceKey>>;
        const didComplete = completedSourceKeys.has(sourceKey);
        const sawRawInput = rawSourceKeys.has(sourceKey);
        const sourceError = sourceErrorMessages.get(sourceKey);
        await (prisma as any).inforRawCompleteness.updateMany({
          where: {
            companyId,
            platform: 'INFOR_M3',
            syncRunId,
            businessDate: snapshotDate,
            sourceKey,
          },
          data: {
            isComplete: didComplete,
            statusMessage: didComplete
              ? 'transformed'
              : sourceError
                ? `transform_failed:${String(sourceError).slice(0, 220)}`
              : sawRawInput
                ? `transform_failed:${sourceKey}_output_missing`
                : `raw_missing:${sourceKey}_inputs`,
            lastSeenAt: new Date(),
            updatedAt: new Date(),
          },
        });
      }
      daysProcessed += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Raw transform day processing failed';
      await (prisma as any).inforRawCompleteness.updateMany({
        where: {
          companyId,
          platform: 'INFOR_M3',
          syncRunId,
          businessDate: snapshotDate,
        },
        data: {
          isComplete: false,
          statusMessage: `transform_failed:${String(message).slice(0, 240)}`,
          lastSeenAt: new Date(),
          updatedAt: new Date(),
        },
      });
      errors.push(`${snapshotDate.toISOString().slice(0, 10)}: ${message}`);
    }
  }

  if (options.skipAccountMappingSeed !== true) {
    try {
      await ensureUnmappedInforAccountMappings(companyId);
    } catch (seedError) {
      const message =
        seedError instanceof Error ? seedError.message : 'Failed to seed unmapped GL accounts into Data Mapping';
      errors.push(`account-mapping-seed: ${message}`);
    }
  }

  return {
    success: errors.length === 0,
    daysProcessed,
    rawRecordsRead,
    recordsCreated,
    errors,
  };
}

export async function processPendingInforRawTransforms(options?: {
  maxDaysPerTick?: number;
  companyId?: string;
}): Promise<{
  processedDays: number;
  failedDays: number;
  results: Array<{ companyId: string; syncRunId: string; businessDateIso: string; ok: boolean; errors: string[] }>;
}> {
  const limitRaw = Number(options?.maxDaysPerTick || 1);
  const companyIdFilter = String(options?.companyId || '').trim() || null;
  const maxDaysPerTick =
    Number.isFinite(limitRaw) && limitRaw > 0
      ? Math.min(50, Math.max(1, Math.floor(limitRaw)))
      : 1;

  const pendingDays = await prisma.$queryRaw<Array<{
    companyId: string;
    syncRunId: string;
    businessDate: Date;
    frequency: string | null;
    oldestUpdatedAt: Date;
    runPriorityAt: Date | null;
  }>>`
    SELECT
      rc."companyId",
      rc."syncRunId",
      rc."businessDate",
      sr."frequency",
      MIN(rc."updatedAt") AS "oldestUpdatedAt",
      MAX(COALESCE(sr."finishedAt", sr."updatedAt", sr."createdAt")) AS "runPriorityAt"
    FROM "InforRawCompleteness" rc
    INNER JOIN "InforSyncRun" sr
      ON sr.id = rc."syncRunId"
      AND sr.status IN ('done', 'failed', 'cancelled')
    WHERE rc.platform = 'INFOR_M3'
      AND rc."isComplete" = false
      AND COALESCE(rc."statusMessage", '') NOT LIKE 'raw_missing:%'
      ${companyIdFilter ? Prisma.sql`AND rc."companyId" = ${companyIdFilter}` : Prisma.sql``}
    GROUP BY rc."companyId", rc."syncRunId", rc."businessDate", sr."frequency"
    ORDER BY
      MAX(COALESCE(sr."finishedAt", sr."updatedAt", sr."createdAt")) DESC NULLS LAST,
      MIN(rc."updatedAt") ASC
    LIMIT ${maxDaysPerTick}
  `;

  let processedDays = 0;
  let failedDays = 0;
  const results: Array<{ companyId: string; syncRunId: string; businessDateIso: string; ok: boolean; errors: string[] }> = [];

  for (const row of pendingDays) {
    const businessDateIso = startOfUtcDay(new Date(row.businessDate)).toISOString().slice(0, 10);
    const frequencyRaw = String(row.frequency || '').trim().toLowerCase();
    const frequency: 'daily' | 'weekly' | 'monthly' =
      frequencyRaw === 'weekly' ? 'weekly' : frequencyRaw === 'monthly' ? 'monthly' : 'daily';

    const transformed = await transformInforM3RawRun({
      companyId: String(row.companyId),
      syncRunId: String(row.syncRunId),
      frequency,
      businessDateIso,
      maxBusinessDates: 1,
    });
    const ok = transformed.success;
    if (ok) processedDays += 1;
    else failedDays += 1;
    results.push({
      companyId: String(row.companyId),
      syncRunId: String(row.syncRunId),
      businessDateIso,
      ok,
      errors: transformed.errors,
    });
  }

  return { processedDays, failedDays, results };
}
