// @ts-nocheck
import prisma from "@/lib/prisma";
import { isFoodReadyInventorySource } from "@/lib/operational-data/foodready-inventory";
import { buildQuickBooksDesktopOperationalPayload } from "@/lib/quickbooks-desktop/backfill-payloads";

type Frequency = "daily" | "weekly" | "monthly";

type CashRow = {
  accountId?: string | null;
  accountName?: string | null;
  accountNumber?: string | null;
  cashBalance?: number | string | null;
};

type ARAgingRow = {
  totalAR?: number | string | null;
  current?: number | string | null;
  days1to30?: number | string | null;
  days31to60?: number | string | null;
  days61to90?: number | string | null;
  days90plus?: number | string | null;
};

type APAgingRow = {
  totalAP?: number | string | null;
  current?: number | string | null;
  days1to30?: number | string | null;
  days31to60?: number | string | null;
  days61to90?: number | string | null;
  days90plus?: number | string | null;
};

type CustomerSalesRow = {
  customerId?: string | null;
  customerName?: string | null;
  revenue?: number | string | null;
  invoiceCount?: number | string | null;
  avgInvoiceSize?: number | string | null;
};

type ProductSalesRow = {
  itemId?: string | null;
  itemName?: string | null;
  sku?: string | null;
  quantitySold?: number | string | null;
  revenue?: number | string | null;
  cogs?: number | string | null;
  grossMargin?: number | string | null;
  grossMarginPct?: number | string | null;
};

type InventoryRow = {
  itemId?: string | null;
  itemName?: string | null;
  sku?: string | null;
  qtyOnHand?: number | string | null;
  assetValue?: number | string | null;
  avgCost?: number | string | null;
};

type AROpenInvoiceRow = {
  customerId?: string | null;
  customerName?: string | null;
  invoiceNo?: string | null;
  invoiceDate?: string | Date | null;
  dueDate?: string | Date | null;
  status?: string | null;
  currencyCode?: string | null;
  amountCurrency?: number | string | null;
  amountHome?: number | string | null;
  amountDueHome?: number | string | null;
  sourceTransaction?: string | null;
};

type ARPaymentRow = {
  paymentDate?: string | Date | null;
  customerId?: string | null;
  customerName?: string | null;
  invoiceNo?: string | null;
  currencyCode?: string | null;
  paidAmountCurrency?: number | string | null;
  paidAmountHome?: number | string | null;
  sourceTransaction?: string | null;
};

type APOpenBillRow = {
  vendorId?: string | null;
  vendorName?: string | null;
  billNo?: string | null;
  billDate?: string | Date | null;
  dueDate?: string | Date | null;
  status?: string | null;
  currencyCode?: string | null;
  amountCurrency?: number | string | null;
  amountHome?: number | string | null;
  amountDueHome?: number | string | null;
  sourceTransaction?: string | null;
};

type APPaymentRow = {
  paymentDate?: string | Date | null;
  vendorId?: string | null;
  vendorName?: string | null;
  billNo?: string | null;
  currencyCode?: string | null;
  paidAmountCurrency?: number | string | null;
  paidAmountHome?: number | string | null;
  sourceTransaction?: string | null;
  sourceItemId?: string | null;
};

export type QbDesktopOperationalPayload = {
  asOfDate?: string | null;
  __qbdSourceDateRange?: Record<string, any> | null;
  __qbdModifiedFilter?: boolean;
  __qbdInvoices?: Array<Record<string, any>>;
  __qbdBills?: Array<Record<string, any>>;
  __qbdReceivePayments?: Array<Record<string, any>>;
  __qbdBillPayments?: Array<Record<string, any>>;
  cash?: CashRow[];
  arAging?: ARAgingRow | ARAgingRow[] | null;
  apAging?: APAgingRow | APAgingRow[] | null;
  customerSales?: CustomerSalesRow[];
  productSales?: ProductSalesRow[];
  inventory?: InventoryRow[];
  arOpenInvoices?: AROpenInvoiceRow[];
  arPayments?: ARPaymentRow[];
  apOpenBills?: APOpenBillRow[];
  apPayments?: APPaymentRow[];
};

export type QbDesktopSyncResult = {
  success: boolean;
  recordsCreated: number;
  errors: string[];
};

function asString(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" || typeof value === "bigint")
    return String(value);
  return null;
}

function toNumber(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string") {
    const parsed = Number(value.replace(/,/g, "").trim());
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function normalizeDate(value: unknown): Date {
  if (typeof value === "string") {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) {
      date.setHours(0, 0, 0, 0);
      return date;
    }
  }
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return now;
}

function normalizeOptionalDate(value: unknown): Date | null {
  if (!value) return null;
  const date =
    value instanceof Date ? new Date(value) : new Date(String(value));
  if (Number.isNaN(date.getTime())) return null;
  date.setHours(0, 0, 0, 0);
  return date;
}

function bucketOpenAmount(
  amount: number,
  snapshotDate: Date,
  dueDate: Date | null,
  fallbackDate: Date | null,
) {
  const buckets = {
    current: 0,
    days1to30: 0,
    days31to60: 0,
    days61to90: 0,
    days90plus: 0,
  };
  const basisDate = dueDate || fallbackDate;
  if (!basisDate) {
    buckets.days90plus = amount;
    return buckets;
  }
  const ageDays = Math.floor(
    (snapshotDate.getTime() - basisDate.getTime()) / (24 * 60 * 60 * 1000),
  );
  if (ageDays < 0) buckets.current = amount;
  else if (ageDays <= 30) buckets.days1to30 = amount;
  else if (ageDays <= 60) buckets.days31to60 = amount;
  else if (ageDays <= 90) buckets.days61to90 = amount;
  else buckets.days90plus = amount;
  return buckets;
}

function toArray<T>(value: T | T[] | null | undefined): T[] {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

async function pruneCompanyOperationalData(companyId: string): Promise<void> {
  const cutoff = new Date();
  cutoff.setFullYear(cutoff.getFullYear() - 3);

  await Promise.all([
    prisma.cashSnapshot.deleteMany({
      where: { companyId, snapshotDate: { lt: cutoff } },
    }),
    prisma.aRAgingSnapshot.deleteMany({
      where: { companyId, snapshotDate: { lt: cutoff } },
    }),
    prisma.aPAgingSnapshot.deleteMany({
      where: { companyId, snapshotDate: { lt: cutoff } },
    }),
    prisma.customerSalesSnapshot.deleteMany({
      where: { companyId, snapshotDate: { lt: cutoff } },
    }),
    prisma.productSalesSnapshot.deleteMany({
      where: { companyId, snapshotDate: { lt: cutoff } },
    }),
    prisma.inventorySnapshot.deleteMany({
      where: { companyId, snapshotDate: { lt: cutoff } },
    }),
  ]);
}

async function saveCash(
  companyId: string,
  snapshotDate: Date,
  frequency: Frequency,
  rows: CashRow[],
): Promise<number> {
  await prisma.cashSnapshot.deleteMany({
    where: { companyId, snapshotDate, frequency },
  });
  const data = rows
    .map((row, index) => {
      const accountName =
        asString(row.accountName) || `Cash Account ${index + 1}`;
      return {
        companyId,
        snapshotDate,
        frequency,
        accountId: asString(row.accountId),
        accountName,
        accountNumber: asString(row.accountNumber),
        cashBalance: toNumber(row.cashBalance),
        changeAmount: null as number | null,
        changePercent: null as number | null,
      };
    })
    .filter((row) => row.accountName);

  if (data.length === 0) return 0;
  await prisma.cashSnapshot.createMany({ data });
  return data.length;
}

async function saveARAging(
  companyId: string,
  snapshotDate: Date,
  frequency: Frequency,
  rows: ARAgingRow[],
  options: { clearWhenEmpty?: boolean } = {},
): Promise<number> {
  const total = rows.reduce(
    (acc, row) => ({
      totalAR: acc.totalAR + toNumber(row.totalAR),
      current: acc.current + toNumber(row.current),
      days1to30: acc.days1to30 + toNumber(row.days1to30),
      days31to60: acc.days31to60 + toNumber(row.days31to60),
      days61to90: acc.days61to90 + toNumber(row.days61to90),
      days90plus: acc.days90plus + toNumber(row.days90plus),
    }),
    {
      totalAR: 0,
      current: 0,
      days1to30: 0,
      days31to60: 0,
      days61to90: 0,
      days90plus: 0,
    },
  );

  if (
    total.totalAR === 0 &&
    total.current === 0 &&
    total.days1to30 === 0 &&
    total.days31to60 === 0 &&
    total.days61to90 === 0 &&
    total.days90plus === 0
  ) {
    if (options.clearWhenEmpty) {
      await prisma.aRAgingSnapshot.deleteMany({
        where: { companyId, snapshotDate, frequency },
      });
    }
    return 0;
  }

  await prisma.aRAgingSnapshot.upsert({
    where: {
      companyId_snapshotDate_frequency: { companyId, snapshotDate, frequency },
    },
    update: total,
    create: { companyId, snapshotDate, frequency, ...total },
  });
  return 1;
}

async function saveAPAging(
  companyId: string,
  snapshotDate: Date,
  frequency: Frequency,
  rows: APAgingRow[],
  options: { clearWhenEmpty?: boolean } = {},
): Promise<number> {
  const total = rows.reduce(
    (acc, row) => ({
      totalAP: acc.totalAP + toNumber(row.totalAP),
      current: acc.current + toNumber(row.current),
      days1to30: acc.days1to30 + toNumber(row.days1to30),
      days31to60: acc.days31to60 + toNumber(row.days31to60),
      days61to90: acc.days61to90 + toNumber(row.days61to90),
      days90plus: acc.days90plus + toNumber(row.days90plus),
    }),
    {
      totalAP: 0,
      current: 0,
      days1to30: 0,
      days31to60: 0,
      days61to90: 0,
      days90plus: 0,
    },
  );

  if (
    total.totalAP === 0 &&
    total.current === 0 &&
    total.days1to30 === 0 &&
    total.days31to60 === 0 &&
    total.days61to90 === 0 &&
    total.days90plus === 0
  ) {
    if (options.clearWhenEmpty) {
      await prisma.aPAgingSnapshot.deleteMany({
        where: { companyId, snapshotDate, frequency },
      });
    }
    return 0;
  }

  await prisma.aPAgingSnapshot.upsert({
    where: {
      companyId_snapshotDate_frequency: { companyId, snapshotDate, frequency },
    },
    update: total,
    create: { companyId, snapshotDate, frequency, ...total },
  });
  return 1;
}

async function saveCustomerSales(
  companyId: string,
  snapshotDate: Date,
  frequency: Frequency,
  rows: CustomerSalesRow[],
): Promise<number> {
  await prisma.customerSalesSnapshot.deleteMany({
    where: { companyId, snapshotDate, frequency },
  });
  const data = rows
    .map((row) => {
      const revenue = toNumber(row.revenue);
      const invoiceCount = Math.max(0, Math.round(toNumber(row.invoiceCount)));
      const avgInvoiceSize = toNumber(row.avgInvoiceSize);
      return {
        companyId,
        snapshotDate,
        frequency,
        customerId: asString(row.customerId),
        customerName: asString(row.customerName) || "Unknown Customer",
        revenue,
        invoiceCount,
        avgInvoiceSize:
          avgInvoiceSize > 0
            ? avgInvoiceSize
            : invoiceCount > 0
              ? revenue / invoiceCount
              : null,
      };
    })
    .filter((row) => row.customerName);

  if (data.length === 0) return 0;
  await prisma.customerSalesSnapshot.createMany({ data });
  return data.length;
}

async function saveProductSales(
  companyId: string,
  snapshotDate: Date,
  frequency: Frequency,
  rows: ProductSalesRow[],
): Promise<number> {
  await prisma.productSalesSnapshot.deleteMany({
    where: { companyId, snapshotDate, frequency },
  });
  const data = rows
    .map((row) => {
      const revenue = toNumber(row.revenue);
      const cogs = toNumber(row.cogs);
      const grossMargin = toNumber(row.grossMargin) || revenue - cogs;
      const grossMarginPct = toNumber(row.grossMarginPct);
      return {
        companyId,
        snapshotDate,
        frequency,
        itemId: asString(row.itemId),
        itemName: asString(row.itemName) || "Unknown Item",
        sku: asString(row.sku),
        quantitySold: toNumber(row.quantitySold),
        revenue,
        cogs,
        grossMargin,
        grossMarginPct:
          grossMarginPct !== 0
            ? grossMarginPct
            : revenue > 0
              ? (grossMargin / revenue) * 100
              : null,
      };
    })
    .filter((row) => row.itemName);

  if (data.length === 0) return 0;
  await prisma.productSalesSnapshot.createMany({ data });
  return data.length;
}

/**
 * Materialize QBD invoice lines for the customer-product raw-data experience.
 * The saved invoice ledger can contain repeated pulls of the same invoice, so
 * dedupe before replacing the QBD-owned daily rows for this company.
 */
export async function saveQuickBooksDesktopCustomerOrderLineSnapshots(
  companyId: string,
  payload: QbDesktopOperationalPayload,
): Promise<number> {
  const invoices = dedupeQbdRecords(payload.__qbdInvoices || [], "invoice");
  const rows: Array<Record<string, unknown>> = [];

  for (const [invoiceIndex, invoice] of invoices.entries()) {
    const snapshotDate = normalizeOptionalDate(invoice.TxnDate);
    if (!snapshotDate) continue;

    const customer = qbdRef(invoice, "CustomerRef");
    const customerName = customer.name || "Unknown Customer";
    const customerId = customer.id || null;
    const orderId = qbdRecordKey(invoice, "invoice", invoiceIndex);
    const sourceTransaction = `qbd|invoice|${orderId}`;
    const invoiceLines = Array.isArray(invoice.InvoiceLineRet)
      ? invoice.InvoiceLineRet
      : [];

    for (const [lineIndex, line] of invoiceLines.entries()) {
      const lineRecord =
        line && typeof line === "object" && !Array.isArray(line)
          ? (line as Record<string, unknown>)
          : {};
      const item = qbdRef(lineRecord, "ItemRef");
      const itemName =
        item.name ||
        asString(lineRecord.FullName) ||
        asString(lineRecord.Desc) ||
        null;
      const itemId = item.id || null;
      // QBD invoice lines without an item are discounts, subtotals, or
      // descriptions; they are not client SKU records.
      if (!itemId && !itemName) continue;

      const quantity = toNumber(lineRecord.Quantity);
      const amount = toNumber(lineRecord.Amount);
      rows.push({
        companyId,
        snapshotDate,
        frequency: "daily",
        customerId,
        customerName,
        orderId,
        lineId: `${orderId}:${lineIndex + 1}`,
        orderDate: snapshotDate,
        itemId,
        itemName: itemName || "Unknown Item",
        sku: item.name || null,
        customerPn: null,
        lineStat: "F",
        qtyOrdered: quantity,
        qtyShipped: quantity,
        qtyInvoiced: quantity,
        unitPrice: quantity !== 0 ? amount / quantity : 0,
        contractValue: amount,
        invoicedAmount: amount,
        remainingAmount: 0,
        unbilledAccrual: 0,
        sourcePlatform: "QUICKBOOKS_DESKTOP",
        sourceProgram: "InvoiceQuery",
        sourceTransaction,
        cono: null,
        divi: null,
      });
    }
  }

  if (rows.length === 0) return 0;

  await prisma.$transaction(async (tx) => {
    await tx.customerOrderLineSnapshot.deleteMany({
      where: {
        companyId,
        frequency: "daily",
        sourcePlatform: "QUICKBOOKS_DESKTOP",
      },
    });
    for (let offset = 0; offset < rows.length; offset += 1000) {
      await tx.customerOrderLineSnapshot.createMany({
        data: rows.slice(offset, offset + 1000) as any,
      });
    }
  }, { maxWait: 10000, timeout: 120000 });

  return rows.length;
}

async function saveInventory(
  companyId: string,
  snapshotDate: Date,
  frequency: Frequency,
  rows: InventoryRow[],
): Promise<number> {
  await prisma.inventorySnapshot.deleteMany({
    where: { companyId, snapshotDate, frequency },
  });
  const data = rows
    .map((row) => {
      const qtyOnHand = toNumber(row.qtyOnHand);
      const avgCost = toNumber(row.avgCost);
      const assetValue = toNumber(row.assetValue) || qtyOnHand * avgCost;
      return {
        companyId,
        snapshotDate,
        frequency,
        itemId: asString(row.itemId),
        itemName: asString(row.itemName) || "Unknown Item",
        sku: asString(row.sku),
        qtyOnHand,
        assetValue,
        avgCost: avgCost || null,
      };
    })
    .filter((row) => row.itemName);

  if (data.length === 0) return 0;
  await prisma.inventorySnapshot.createMany({ data });
  return data.length;
}

async function saveAROpenInvoices(
  companyId: string,
  snapshotDate: Date,
  frequency: Frequency,
  rows: AROpenInvoiceRow[],
): Promise<number> {
  await prisma.aROpenInvoiceSnapshot.deleteMany({
    where: {
      companyId,
      snapshotDate,
      frequency,
      sourcePlatform: "QUICKBOOKS_DESKTOP",
    },
  });
  const data = rows
    .map((row, index) => {
      const invoiceDate = normalizeOptionalDate(row.invoiceDate);
      const dueDate = normalizeOptionalDate(row.dueDate);
      const amountDueHome = toNumber(row.amountDueHome);
      const buckets = bucketOpenAmount(
        amountDueHome,
        snapshotDate,
        dueDate,
        invoiceDate,
      );
      return {
        companyId,
        snapshotDate,
        frequency,
        customerId: asString(row.customerId),
        customerName: asString(row.customerName) || "Unknown Customer",
        invoiceNo: asString(row.invoiceNo) || `QBD-INVOICE-${index + 1}`,
        invoiceDate,
        dueDate,
        status: asString(row.status) || "OPEN",
        currencyCode: asString(row.currencyCode) || "USD",
        amountCurrency:
          toNumber(row.amountCurrency) ||
          toNumber(row.amountHome) ||
          amountDueHome,
        amountHome:
          toNumber(row.amountHome) ||
          toNumber(row.amountCurrency) ||
          amountDueHome,
        amountDueHome,
        ...buckets,
        sourcePlatform: "QUICKBOOKS_DESKTOP",
        sourceProgram: "InvoiceQuery",
        sourceTransaction: asString(row.sourceTransaction),
      };
    })
    .filter((row) => row.amountDueHome > 0);

  if (data.length === 0) return 0;
  await prisma.aROpenInvoiceSnapshot.createMany({ data, skipDuplicates: true });
  return data.length;
}

async function saveAPOpenBills(
  companyId: string,
  snapshotDate: Date,
  frequency: Frequency,
  rows: APOpenBillRow[],
): Promise<number> {
  await prisma.aPOpenBillSnapshot.deleteMany({
    where: {
      companyId,
      snapshotDate,
      frequency,
      sourcePlatform: "QUICKBOOKS_DESKTOP",
    },
  });
  const data = rows
    .map((row, index) => {
      const billDate = normalizeOptionalDate(row.billDate);
      const dueDate = normalizeOptionalDate(row.dueDate);
      const amountDueHome = toNumber(row.amountDueHome);
      const buckets = bucketOpenAmount(
        amountDueHome,
        snapshotDate,
        dueDate,
        billDate,
      );
      return {
        companyId,
        snapshotDate,
        frequency,
        vendorId: asString(row.vendorId),
        vendorName: asString(row.vendorName) || "Unknown Vendor",
        billNo: asString(row.billNo) || `QBD-BILL-${index + 1}`,
        billDate,
        dueDate,
        status: asString(row.status) || "OPEN",
        currencyCode: asString(row.currencyCode) || "USD",
        amountCurrency:
          toNumber(row.amountCurrency) ||
          toNumber(row.amountHome) ||
          amountDueHome,
        amountHome:
          toNumber(row.amountHome) ||
          toNumber(row.amountCurrency) ||
          amountDueHome,
        amountDueHome,
        ...buckets,
        sourcePlatform: "QUICKBOOKS_DESKTOP",
        sourceProgram: "BillQuery",
        sourceTransaction: asString(row.sourceTransaction),
      };
    })
    .filter((row) => row.amountDueHome > 0);

  if (data.length === 0) return 0;
  await prisma.aPOpenBillSnapshot.createMany({ data, skipDuplicates: true });
  return data.length;
}

type PaymentFactDelegate = {
  deleteMany: (args: { where: Record<string, unknown> }) => Promise<unknown>;
};

// A QBD pull is sparse across its date span (a modified-date pull returns only
// changed payments), so replace by transaction instead of wiping the span.
async function deleteReplacedPaymentFacts(
  delegate: PaymentFactDelegate,
  companyId: string,
  data: Array<{ paymentDate: Date; sourceTransaction: string | null }>,
): Promise<void> {
  const base = { companyId, sourcePlatform: "QUICKBOOKS_DESKTOP" };
  const transactions = Array.from(
    new Set(
      data
        .map((row) => String(row.sourceTransaction || "").replace(/:\d+$/, ""))
        .filter(Boolean),
    ),
  );
  for (let index = 0; index < transactions.length; index += 200) {
    const chunk = transactions.slice(index, index + 200);
    await delegate.deleteMany({
      where: {
        ...base,
        OR: chunk.flatMap((transaction) => [
          { sourceTransaction: transaction },
          { sourceTransaction: { startsWith: `${transaction}:` } },
        ]),
      },
    });
  }
}

async function saveARPayments(
  companyId: string,
  rows: ARPaymentRow[],
): Promise<number> {
  const data = rows
    .map((row) => {
      const paymentDate = normalizeOptionalDate(row.paymentDate);
      return paymentDate
        ? {
            companyId,
            paymentDate,
            customerId: asString(row.customerId),
            customerName: asString(row.customerName) || "Unknown Customer",
            invoiceNo: asString(row.invoiceNo),
            currencyCode: asString(row.currencyCode) || "USD",
            paidAmountCurrency:
              toNumber(row.paidAmountCurrency) || toNumber(row.paidAmountHome),
            paidAmountHome:
              toNumber(row.paidAmountHome) || toNumber(row.paidAmountCurrency),
            sourcePlatform: "QUICKBOOKS_DESKTOP",
            sourceProgram: "ReceivePaymentQuery",
            sourceTransaction: asString(row.sourceTransaction),
          }
        : null;
    })
    .filter((row): row is NonNullable<typeof row> =>
      Boolean(row && row.paidAmountHome !== 0),
    );

  if (data.length === 0) return 0;
  await deleteReplacedPaymentFacts(prisma.aRPaymentFact as unknown as PaymentFactDelegate, companyId, data);
  await prisma.aRPaymentFact.createMany({ data });
  return data.length;
}

async function saveAPPayments(
  companyId: string,
  rows: APPaymentRow[],
): Promise<number> {
  const data = rows
    .map((row, index) => {
      const paymentDate = normalizeOptionalDate(row.paymentDate);
      const paidAmountHome =
        toNumber(row.paidAmountHome) || toNumber(row.paidAmountCurrency);
      const vendorName = asString(row.vendorName) || "Unknown Vendor";
      const billNo = asString(row.billNo);
      const sourceTransaction = asString(row.sourceTransaction);
      return paymentDate
        ? {
            companyId,
            paymentDate,
            vendorId: asString(row.vendorId),
            vendorName,
            billNo,
            currencyCode: asString(row.currencyCode) || "USD",
            paidAmountCurrency:
              toNumber(row.paidAmountCurrency) || paidAmountHome,
            paidAmountHome,
            sourcePlatform: "QUICKBOOKS_DESKTOP",
            sourceItemId:
              asString(row.sourceItemId) ||
              `qbd|${sourceTransaction || index}|${paymentDate.toISOString()}|${vendorName}|${billNo || ""}|${paidAmountHome}`,
            sourceProgram: "BillPaymentQuery",
            sourceTransaction,
          }
        : null;
    })
    .filter((row): row is NonNullable<typeof row> =>
      Boolean(row && row.paidAmountHome !== 0),
    );

  if (data.length === 0) return 0;
  await deleteReplacedPaymentFacts(prisma.aPPaymentFact as unknown as PaymentFactDelegate, companyId, data);
  await prisma.aPPaymentFact.createMany({ data, skipDuplicates: true });
  return data.length;
}

function qbdRef(
  record: Record<string, unknown>,
  refName: string,
): { id: string | null; name: string | null } {
  const ref = record[refName];
  if (!ref || typeof ref !== "object" || Array.isArray(ref))
    return { id: null, name: null };
  const src = ref as Record<string, unknown>;
  return { id: asString(src.ListID), name: asString(src.FullName) };
}

function qbdFirstString(
  record: Record<string, unknown>,
  ...fields: string[]
): string | null {
  for (const field of fields) {
    const value = asString(record[field]);
    if (value) return value;
  }
  return null;
}

function qbdRecordKey(
  record: Record<string, unknown>,
  fallbackPrefix: string,
  index: number,
): string {
  return (
    qbdFirstString(record, "TxnID", "RefNumber", "EditSequence") ||
    `${fallbackPrefix}:${index}`
  );
}

function qbdRecordNumber(
  record: Record<string, unknown>,
  fallbackPrefix: string,
  index: number,
): string {
  return (
    qbdFirstString(record, "RefNumber", "TxnID") ||
    `${fallbackPrefix}-${index + 1}`
  );
}

function qbdRecordAmount(
  record: Record<string, unknown>,
  ...fields: string[]
): number {
  for (const field of fields) {
    const value = toNumber(record[field]);
    if (value !== 0) return Math.abs(value);
  }
  return 0;
}

function dedupeQbdRecords(
  records: Array<Record<string, unknown>>,
  fallbackPrefix: string,
): Array<Record<string, unknown>> {
  const byKey = new Map<string, Record<string, unknown>>();
  records.forEach((record, index) => {
    const key = qbdRecordKey(record, fallbackPrefix, index);
    const current = byKey.get(key);
    const currentModified = asString(current?.TimeModified) || "";
    const nextModified = asString(record.TimeModified) || "";
    if (!current || nextModified >= currentModified) byKey.set(key, record);
  });
  return Array.from(byKey.values());
}

function businessDayKeys(startDate: Date, endDate: Date): string[] {
  const keys: string[] = [];
  const cursor = new Date(startDate);
  cursor.setHours(0, 0, 0, 0);
  const end = new Date(endDate);
  end.setHours(0, 0, 0, 0);
  while (cursor <= end) {
    const day = cursor.getDay();
    if (day !== 0 && day !== 6) keys.push(cursor.toISOString().slice(0, 10));
    cursor.setDate(cursor.getDate() + 1);
  }
  return keys;
}

function addAppliedAmount(
  index: Map<
    string,
    Array<{ paymentDate: Date; amount: number; sourceId: string }>
  >,
  keys: Array<string | null>,
  paymentDate: Date | null,
  amount: number,
  sourceId: string,
): void {
  if (!paymentDate || amount <= 0) return;
  for (const key of keys) {
    if (!key) continue;
    const rows = index.get(key) || [];
    rows.push({ paymentDate, amount, sourceId });
    index.set(key, rows);
  }
}

function buildAppliedPaymentIndex(
  records: Array<Record<string, unknown>>,
  appliedType: "invoice" | "bill",
) {
  const index = new Map<
    string,
    Array<{ paymentDate: Date; amount: number; sourceId: string }>
  >();
  records.forEach((payment, paymentIndex) => {
    const paymentDate = normalizeOptionalDate(payment.TxnDate);
    const paymentSourceId =
      asString(payment.TxnID) ||
      asString(payment.RefNumber) ||
      `payment:${paymentIndex}`;
    const appliedRows = Array.isArray(payment.AppliedToTxnRet)
      ? payment.AppliedToTxnRet
      : [];
    appliedRows.forEach((applied, appliedIndex) => {
      const appliedRecord =
        applied && typeof applied === "object" && !Array.isArray(applied)
          ? (applied as Record<string, unknown>)
          : {};
      const txnType = String(appliedRecord.TxnType || "").toLowerCase();
      if (txnType && !txnType.includes(appliedType)) return;
      const amount = qbdRecordAmount(appliedRecord, "AppliedAmount", "Amount");
      addAppliedAmount(
        index,
        [asString(appliedRecord.TxnID), asString(appliedRecord.RefNumber)],
        paymentDate,
        amount,
        `${paymentSourceId}:${appliedIndex}`,
      );
    });
  });
  for (const rows of index.values()) {
    rows.sort((a, b) => a.paymentDate.getTime() - b.paymentDate.getTime());
  }
  return index;
}

function paidThroughDate(
  index: Map<
    string,
    Array<{ paymentDate: Date; amount: number; sourceId: string }>
  >,
  keys: Array<string | null>,
  asOfDate: Date,
): number {
  const seen = new Set<string>();
  let total = 0;
  for (const key of keys) {
    if (!key) continue;
    const rows = index.get(key) || [];
    for (const row of rows) {
      const signature = `${row.sourceId}|${row.paymentDate.toISOString()}|${row.amount}`;
      if (seen.has(signature)) continue;
      if (row.paymentDate <= asOfDate) {
        total += row.amount;
        seen.add(signature);
      }
    }
  }
  return total;
}

function totalAppliedAmount(
  index: Map<
    string,
    Array<{ paymentDate: Date; amount: number; sourceId: string }>
  >,
  keys: Array<string | null>,
): number {
  const seen = new Set<string>();
  let total = 0;
  for (const key of keys) {
    if (!key) continue;
    const rows = index.get(key) || [];
    for (const row of rows) {
      const signature = `${row.sourceId}|${row.paymentDate.toISOString()}|${row.amount}`;
      if (seen.has(signature)) continue;
      total += row.amount;
      seen.add(signature);
    }
  }
  return total;
}

function hasAppliedPayments(
  index: Map<
    string,
    Array<{ paymentDate: Date; amount: number; sourceId: string }>
  >,
  keys: Array<string | null>,
): boolean {
  return keys.some((key) => Boolean(key && (index.get(key)?.length || 0) > 0));
}

export async function saveQuickBooksDesktopDetailOpenSnapshots(
  companyId: string,
  frequency: Frequency,
  payload: QbDesktopOperationalPayload,
): Promise<number> {
  const range = payload.__qbdSourceDateRange || {};
  const startDate = normalizeOptionalDate(range.startDate);
  const endDate = normalizeOptionalDate(range.endDate || payload.asOfDate);
  if (!startDate || !endDate || startDate > endDate) return 0;

  const invoices = dedupeQbdRecords(
    Array.isArray(payload.__qbdInvoices) ? payload.__qbdInvoices : [],
    "invoice",
  );
  const bills = dedupeQbdRecords(
    Array.isArray(payload.__qbdBills) ? payload.__qbdBills : [],
    "bill",
  );
  const arPaymentIndex = buildAppliedPaymentIndex(
    Array.isArray(payload.__qbdReceivePayments)
      ? payload.__qbdReceivePayments
      : [],
    "invoice",
  );
  const apPaymentIndex = buildAppliedPaymentIndex(
    Array.isArray(payload.__qbdBillPayments) ? payload.__qbdBillPayments : [],
    "bill",
  );
  if (invoices.length === 0 && bills.length === 0) return 0;

  let recordsCreated = 0;
  for (const dateKey of businessDayKeys(startDate, endDate)) {
    const snapshotDate = normalizeDate(dateKey);
    const arRows: AROpenInvoiceRow[] = [];
    const apRows: APOpenBillRow[] = [];

    invoices.forEach((invoice, index) => {
      const invoiceDate = normalizeOptionalDate(invoice.TxnDate);
      if (!invoiceDate || invoiceDate > snapshotDate) return;
      const invoiceNo = qbdRecordNumber(invoice, "QBD-INVOICE", index);
      const txnId = asString(invoice.TxnID);
      const matchKeys = [txnId, invoiceNo];
      const invoiceIsPaid = String(invoice.IsPaid || "").toLowerCase() === "true";
      // Credits, discounts, and journal entries can close an invoice without a
      // ReceivePayment, so trust IsPaid as of when QBD returned the record.
      const invoiceFetchedAt = normalizeOptionalDate(invoice.__qbdFetchedAt);
      if (invoiceIsPaid && (!invoiceFetchedAt || invoiceFetchedAt <= snapshotDate)) return;
      if (invoiceIsPaid && !hasAppliedPayments(arPaymentIndex, matchKeys)) return;
      const currentBalance = qbdRecordAmount(invoice, "BalanceRemaining");
      const appliedTotal = totalAppliedAmount(arPaymentIndex, matchKeys);
      const reportedTotal = qbdRecordAmount(
        invoice,
        "TotalAmount",
        "Subtotal",
        "Amount",
      );
      const totalAmount =
        reportedTotal > 0 ? reportedTotal : currentBalance + appliedTotal;
      if (totalAmount <= 0) return;
      const paidAmount = paidThroughDate(
        arPaymentIndex,
        matchKeys,
        snapshotDate,
      );
      const remaining = Math.max(0, totalAmount - paidAmount);
      if (remaining <= 0) return;
      const customer = qbdRef(invoice, "CustomerRef");
      arRows.push({
        customerId: customer.id || customer.name || null,
        customerName: customer.name || "Unknown Customer",
        invoiceNo,
        invoiceDate,
        dueDate: normalizeOptionalDate(invoice.DueDate),
        status: "OPEN",
        currencyCode: asString((invoice.CurrencyRef as any)?.FullName) || "USD",
        amountCurrency: totalAmount,
        amountHome: totalAmount,
        amountDueHome: remaining,
        sourceTransaction: txnId || qbdRecordKey(invoice, "invoice", index),
      });
    });

    bills.forEach((bill, index) => {
      const billDate = normalizeOptionalDate(bill.TxnDate);
      if (!billDate || billDate > snapshotDate) return;
      const billNo = qbdRecordNumber(bill, "QBD-BILL", index);
      const txnId = asString(bill.TxnID);
      const matchKeys = [txnId, billNo];
      const billIsPaid = String(bill.IsPaid || "").toLowerCase() === "true";
      // IsPaid is only known as of when QBD returned the record.
      const billFetchedAt = normalizeOptionalDate(bill.__qbdFetchedAt);
      if (billIsPaid && (!billFetchedAt || billFetchedAt <= snapshotDate)) return;
      if (billIsPaid && !hasAppliedPayments(apPaymentIndex, matchKeys)) return;
      const currentBalance = qbdRecordAmount(bill, "OpenAmount");
      const appliedTotal = totalAppliedAmount(apPaymentIndex, matchKeys);
      // QBD BillRet.AmountDue is the bill total, not the unpaid balance.
      const reportedTotal = qbdRecordAmount(
        bill,
        "AmountDue",
        "TotalAmount",
        "Amount",
      );
      const totalAmount =
        reportedTotal > 0 ? reportedTotal : currentBalance + appliedTotal;
      if (totalAmount <= 0) return;
      const paidAmount = paidThroughDate(
        apPaymentIndex,
        matchKeys,
        snapshotDate,
      );
      const remaining = Math.max(0, totalAmount - paidAmount);
      if (remaining <= 0) return;
      const vendor = qbdRef(bill, "VendorRef");
      apRows.push({
        vendorId: vendor.id || vendor.name || null,
        vendorName: vendor.name || "Unknown Vendor",
        billNo,
        billDate,
        dueDate: normalizeOptionalDate(bill.DueDate),
        status: "OPEN",
        currencyCode: asString((bill.CurrencyRef as any)?.FullName) || "USD",
        amountCurrency: totalAmount,
        amountHome: totalAmount,
        amountDueHome: remaining,
        sourceTransaction: txnId || qbdRecordKey(bill, "bill", index),
      });
    });

    recordsCreated += await saveAROpenInvoices(
      companyId,
      snapshotDate,
      frequency,
      arRows,
    );
    recordsCreated += await saveAPOpenBills(
      companyId,
      snapshotDate,
      frequency,
      apRows,
    );
  }

  return recordsCreated;
}

export async function loadStoredQbdRecords(
  companyId: string,
  requestName: string,
  endDate: string,
): Promise<Array<Record<string, unknown>>> {
  const rows = await prisma.$queryRaw<Array<{ record: unknown }>>`
    SELECT record || jsonb_build_object('__qbdFetchedAt', "createdAt") AS record
    FROM "QuickBooksDesktopBackfillPage"
    CROSS JOIN LATERAL jsonb_array_elements("payload"::jsonb) AS record
    WHERE "companyId" = ${companyId}
      AND "requestName" = ${requestName}
      AND NULLIF(record->>'TxnDate', '')::date <= ${endDate}::date
    ORDER BY "createdAt" ASC, "pageNumber" ASC
  `;
  return rows
    .map((row) => (row.record && typeof row.record === "object" && !Array.isArray(row.record) ? row.record : {}))
    .filter((row) => Object.keys(row).length > 0) as Array<Record<string, unknown>>;
}

/**
 * Every saved QBD invoice, bill, and payment through `endDate`. Open AR/AP
 * snapshots must be built from this full ledger: a single pull only returns
 * transactions dated or modified inside its window.
 */
export async function loadStoredQuickBooksDesktopLedgerPayload(
  companyId: string,
  startDate: string,
  endDate: string,
): Promise<QbDesktopOperationalPayload> {
  const [invoices, bills, receivePayments, billPaymentChecks, billPaymentCreditCards] = await Promise.all([
    loadStoredQbdRecords(companyId, "InvoiceQuery", endDate),
    loadStoredQbdRecords(companyId, "BillQuery", endDate),
    loadStoredQbdRecords(companyId, "ReceivePaymentQuery", endDate),
    loadStoredQbdRecords(companyId, "BillPaymentCheckQuery", endDate),
    loadStoredQbdRecords(companyId, "BillPaymentCreditCardQuery", endDate),
  ]);
  return {
    asOfDate: endDate,
    __qbdSourceDateRange: { startDate, endDate },
    __qbdInvoices: invoices,
    __qbdBills: bills,
    __qbdReceivePayments: receivePayments,
    __qbdBillPayments: [...billPaymentChecks, ...billPaymentCreditCards],
  };
}

const toDateKey = (value: unknown): string =>
  String(value || "").match(/^\d{4}-\d{2}-\d{2}/)?.[0] || "";

async function withStoredQbdLedger(
  companyId: string,
  payload: QbDesktopOperationalPayload,
): Promise<QbDesktopOperationalPayload> {
  const range = payload.__qbdSourceDateRange || {};
  const startDate = toDateKey(range.startDate);
  const endDate = toDateKey(range.endDate || payload.asOfDate);
  if (!startDate || !endDate) return payload;
  const stored = await loadStoredQuickBooksDesktopLedgerPayload(companyId, startDate, endDate);
  // Stored records go last so their __qbdFetchedAt version wins the dedupe.
  return {
    ...payload,
    __qbdInvoices: [...(payload.__qbdInvoices || []), ...(stored.__qbdInvoices || [])],
    __qbdBills: [...(payload.__qbdBills || []), ...(stored.__qbdBills || [])],
    __qbdReceivePayments: [...(payload.__qbdReceivePayments || []), ...(stored.__qbdReceivePayments || [])],
    __qbdBillPayments: [...(payload.__qbdBillPayments || []), ...(stored.__qbdBillPayments || [])],
  };
}

// Covers the forecast's 365-day invoice-to-payment matching window.
const QBD_STORED_PAYMENT_DAYS = 400;

const mergeBySourceTransaction = <T extends { sourceTransaction?: string | null }>(primary: T[], extra: T[]): T[] => {
  const seen = new Set(primary.map((row) => String(row.sourceTransaction || "")));
  return [...primary, ...extra.filter((row) => !seen.has(String(row.sourceTransaction || "")))];
};

/**
 * Rebuild recent payment facts from every saved QBD payment so a sparse pull
 * cannot leave gaps in collection history.
 */
function withStoredQbdPayments(
  payload: QbDesktopOperationalPayload,
  ledger: QbDesktopOperationalPayload,
): Pick<QbDesktopOperationalPayload, "arPayments" | "apPayments"> {
  const endDate = toDateKey(ledger.__qbdSourceDateRange?.endDate);
  if (!endDate) return payload;
  const startDate = new Date(Date.parse(`${endDate}T00:00:00.000Z`) - QBD_STORED_PAYMENT_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const recent = (records: Array<Record<string, unknown>> | undefined, prefix: string) =>
    dedupeQbdRecords(records || [], prefix).filter((record) => toDateKey(record.TxnDate) >= startDate);
  const rebuilt = buildQuickBooksDesktopOperationalPayload({
    ticket: "qbd-stored-ledger",
    requests: [],
    responses: {
      ReceivePaymentQuery: { receivedAt: "", records: recent(ledger.__qbdReceivePayments, "receive-payment"), recordCount: 0 },
      BillPaymentCheckQuery: { receivedAt: "", records: recent(ledger.__qbdBillPayments, "bill-payment"), recordCount: 0 },
    },
    dateRange: { mode: "MANUAL", startDate, endDate },
  });
  return {
    arPayments: mergeBySourceTransaction(rebuilt.arPayments || [], payload.arPayments || []),
    apPayments: mergeBySourceTransaction(rebuilt.apPayments || [], payload.apPayments || []),
  };
}

export async function syncQuickBooksDesktopOperationalPayload(
  companyId: string,
  frequency: Frequency,
  payload: QbDesktopOperationalPayload,
): Promise<QbDesktopSyncResult> {
  const errors: string[] = [];
  let recordsCreated = 0;
  const snapshotDate = normalizeDate(payload.asOfDate);
  let storedLedger: Promise<QbDesktopOperationalPayload> | null = null;
  const loadStoredLedger = () => (storedLedger ??= withStoredQbdLedger(companyId, payload));

  try {
    recordsCreated += await saveCash(
      companyId,
      snapshotDate,
      frequency,
      Array.isArray(payload.cash) ? payload.cash : [],
    );
  } catch (error) {
    errors.push(
      `cash: ${error instanceof Error ? error.message : "failed to persist"}`,
    );
  }
  try {
    recordsCreated += await saveARAging(
      companyId,
      snapshotDate,
      frequency,
      toArray(payload.arAging),
    );
  } catch (error) {
    errors.push(
      `arAging: ${error instanceof Error ? error.message : "failed to persist"}`,
    );
  }
  try {
    recordsCreated += await saveAPAging(
      companyId,
      snapshotDate,
      frequency,
      toArray(payload.apAging),
    );
  } catch (error) {
    errors.push(
      `apAging: ${error instanceof Error ? error.message : "failed to persist"}`,
    );
  }
  try {
    recordsCreated += await saveCustomerSales(
      companyId,
      snapshotDate,
      frequency,
      Array.isArray(payload.customerSales) ? payload.customerSales : [],
    );
  } catch (error) {
    errors.push(
      `customerSales: ${error instanceof Error ? error.message : "failed to persist"}`,
    );
  }
  try {
    recordsCreated += await saveProductSales(
      companyId,
      snapshotDate,
      frequency,
      Array.isArray(payload.productSales) ? payload.productSales : [],
    );
  } catch (error) {
    errors.push(
      `productSales: ${error instanceof Error ? error.message : "failed to persist"}`,
    );
  }
  try {
    if (payload.__qbdInvoices?.length) {
      recordsCreated += await saveQuickBooksDesktopCustomerOrderLineSnapshots(
        companyId,
        await loadStoredLedger(),
      );
    }
  } catch (error) {
    errors.push(
      `customerOrderLines: ${error instanceof Error ? error.message : "failed to persist"}`,
    );
  }
  try {
    if (!(await isFoodReadyInventorySource(companyId))) {
      recordsCreated += await saveInventory(
        companyId,
        snapshotDate,
        frequency,
        Array.isArray(payload.inventory) ? payload.inventory : [],
      );
    }
  } catch (error) {
    errors.push(
      `inventory: ${error instanceof Error ? error.message : "failed to persist"}`,
    );
  }
  try {
    if (
      payload.__qbdSourceDateRange &&
      (payload.__qbdInvoices?.length || payload.__qbdBills?.length)
    ) {
      recordsCreated += await saveQuickBooksDesktopDetailOpenSnapshots(
        companyId,
        frequency,
        await loadStoredLedger(),
      );
    } else {
      recordsCreated += await saveAROpenInvoices(
        companyId,
        snapshotDate,
        frequency,
        Array.isArray(payload.arOpenInvoices) ? payload.arOpenInvoices : [],
      );
    }
  } catch (error) {
    errors.push(
      `arOpenInvoices: ${error instanceof Error ? error.message : "failed to persist"}`,
    );
  }
  try {
    if (
      !payload.__qbdSourceDateRange ||
      (!payload.__qbdInvoices?.length && !payload.__qbdBills?.length)
    ) {
      recordsCreated += await saveAPOpenBills(
        companyId,
        snapshotDate,
        frequency,
        Array.isArray(payload.apOpenBills) ? payload.apOpenBills : [],
      );
    }
  } catch (error) {
    errors.push(
      `apOpenBills: ${error instanceof Error ? error.message : "failed to persist"}`,
    );
  }
  let paymentPayload: Pick<QbDesktopOperationalPayload, "arPayments" | "apPayments"> = payload;
  try {
    if (payload.__qbdSourceDateRange) {
      paymentPayload = withStoredQbdPayments(payload, await loadStoredLedger());
    }
  } catch (error) {
    errors.push(
      `storedPayments: ${error instanceof Error ? error.message : "failed to load"}`,
    );
  }
  try {
    recordsCreated += await saveARPayments(
      companyId,
      Array.isArray(paymentPayload.arPayments) ? paymentPayload.arPayments : [],
    );
  } catch (error) {
    errors.push(
      `arPayments: ${error instanceof Error ? error.message : "failed to persist"}`,
    );
  }
  try {
    recordsCreated += await saveAPPayments(
      companyId,
      Array.isArray(paymentPayload.apPayments) ? paymentPayload.apPayments : [],
    );
  } catch (error) {
    errors.push(
      `apPayments: ${error instanceof Error ? error.message : "failed to persist"}`,
    );
  }

  await pruneCompanyOperationalData(companyId);

  await prisma.apiSyncLog.create({
    data: {
      companyId,
      platform: "QUICKBOOKS",
      syncType: "operational_qb_desktop_payload",
      status: errors.length === 0 ? "success" : "error",
      recordsImported: recordsCreated,
      errorCount: errors.length,
      errorDetails: {
        errors,
        asOfDate: payload.asOfDate || null,
      },
    },
  });

  return {
    success: errors.length === 0,
    recordsCreated,
    errors,
  };
}
