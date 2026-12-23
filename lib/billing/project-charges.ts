export const PROJECT_CHARGE_STATUSES = ['UNPAID', 'PROCESSING', 'PAID', 'VOID'] as const;
export type ProjectChargeStatus = (typeof PROJECT_CHARGE_STATUSES)[number];

export const PROJECT_CHARGE_STATUS_LABELS: Record<ProjectChargeStatus, string> = {
  UNPAID: 'Unpaid',
  PROCESSING: 'Processing',
  PAID: 'Paid',
  VOID: 'Void',
};

export type ProjectChargeInput = { projectName: string; description: string | null; amount: number; dueDate: string | null };

const MAX_AMOUNT = 1_000_000;

/** Returns the cleaned input, or an error message. */
export function parseProjectChargeInput(raw: unknown): ProjectChargeInput | string {
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const projectName = String(body.projectName ?? '').trim();
  if (!projectName) return 'Project name is required.';
  if (projectName.length > 200) return 'Project name is limited to 200 characters.';
  const description = String(body.description ?? '').trim() || null;
  if (description && description.length > 2000) return 'Description is limited to 2,000 characters.';
  const amount = Math.round(Number(body.amount) * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0) return 'Amount must be greater than $0.';
  if (amount > MAX_AMOUNT) return `Amount cannot exceed $${MAX_AMOUNT.toLocaleString('en-US')}.`;
  const dueDate = String(body.dueDate ?? '').trim() || null;
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return 'Due date must be a calendar date.';
  return { projectName, description, amount, dueDate };
}

export function authErrorStatus(message: string) {
  return message.includes('Unauthorized') ? 401 : message.includes('Forbidden') ? 403 : 500;
}
