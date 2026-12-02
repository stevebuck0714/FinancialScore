import crypto from 'crypto';
import { formatDateYYYYMMDDLocal } from './billing/dateMath';

// USAePay API Configuration
const USAEPAY_API_KEY = process.env.USAEPAY_API_KEY || '';
const USAEPAY_PIN = process.env.USAEPAY_PIN || '';
const USAEPAY_SOURCE_KEY = process.env.USAEPAY_SOURCE_KEY || '';
const USAEPAY_SANDBOX = process.env.USAEPAY_SANDBOX === 'true';

// USAePay API Endpoints
const USAEPAY_API_URL = USAEPAY_SANDBOX 
  ? `https://sandbox.usaepay.com/api/v2`
  : `https://usaepay.com/api/v2`;

export interface PaymentDetails {
  amount: number;
  cardNumber: string;
  expirationMonth: string;
  expirationYear: string;
  cvv: string;
  cardholderName: string;
  billingAddress: {
    street: string;
    city: string;
    state: string;
    zip: string;
  };
  description?: string;
  invoice?: string;
  customerId?: string;
  companyName?: string; // Company name for customer profile
  saveCustomer?: boolean; // Set to true to save customer and payment method
}

export interface PaymentResponse {
  success: boolean;
  transactionId?: string;
  authCode?: string;
  message?: string;
  error?: string;
  amount?: number;
  cardType?: string;
  last4?: string;
  custkey?: string; // USAePay customer ID (returned when save_customer is true)
}

/**
 * Process a credit card payment through USAePay
 */
export async function processPayment(paymentDetails: PaymentDetails): Promise<PaymentResponse> {
  try {
    // Validate environment variables
    if (!USAEPAY_SOURCE_KEY || !USAEPAY_PIN) {
      console.error('USAePay credentials not configured');
      return {
        success: false,
        error: 'Payment processing is not configured. Please contact support.',
      };
    }

    // Format expiration date (MMYY format)
    const expiration = `${paymentDetails.expirationMonth.padStart(2, '0')}${paymentDetails.expirationYear.slice(-2)}`;

    // Build the transaction request (matching USAePay API format)
    const transactionData: Record<string, unknown> = {
      command: 'cc:sale',
      amount: paymentDetails.amount.toFixed(2),
      creditcard: {
        cardholder: paymentDetails.cardholderName,
        number: paymentDetails.cardNumber.replace(/\s/g, ''),
        expiration: expiration,
        cvc: paymentDetails.cvv,
        avs_street: paymentDetails.billingAddress.street,
        avs_zip: paymentDetails.billingAddress.zip,
      },
      invoice: paymentDetails.invoice || `INV-${Date.now()}`,
    };

    // Add customer save flags if requested
    if (paymentDetails.saveCustomer) {
      transactionData.save_customer = true;
      transactionData.save_customer_paymethod = true;
      
      // Split cardholder name for customer profile
      const nameParts = paymentDetails.cardholderName.trim().split(/\s+/);
      const firstName = nameParts[0] || '';
      const lastName = nameParts.slice(1).join(' ') || '';
      
      // Add billing address with customer details for profile
      transactionData.billing_address = {
        first_name: firstName,
        last_name: lastName,
        street: paymentDetails.billingAddress.street,
        city: paymentDetails.billingAddress.city,
        state: paymentDetails.billingAddress.state,
        postalcode: paymentDetails.billingAddress.zip,
        ...(paymentDetails.companyName && { company: paymentDetails.companyName }),
      };
      
      // Add customer ID for reference
      if (paymentDetails.customerId) {
        transactionData.customerid = paymentDetails.customerId;
      }
    }

    // Make API request to USAePay
    // USAePay v2 REST API uses source key authentication with seed-based hashing
    const seed = Math.random().toString(36).substring(2, 15);
    const prehash = `${USAEPAY_SOURCE_KEY}${seed}${USAEPAY_PIN || ''}`;
    const hash = crypto.createHash('sha256').update(prehash).digest('hex');
    const apiHash = `s2/${seed}/${hash}`;
    const authString = `${USAEPAY_SOURCE_KEY}:${apiHash}`;
    const base64Auth = Buffer.from(authString).toString('base64');
    
    // Do not log transactionData: it contains PAN, CVC, and billing address data.
    console.info('[USAePay] transaction request', {
      sandbox: USAEPAY_SANDBOX,
      command: transactionData.command,
      amount: transactionData.amount,
      saveCustomer: Boolean(paymentDetails.saveCustomer),
      hasCvc: Boolean(paymentDetails.cvv),
      hasBillingAddress: Boolean(paymentDetails.billingAddress.street || paymentDetails.billingAddress.zip),
    });
    
    const response = await fetch(`${USAEPAY_API_URL}/transactions`, {
      method: 'POST',
      headers: {
        'User-Agent': 'uelib v6.8',
        'Content-Type': 'application/json',
        'Authorization': `Basic ${base64Auth}`,
      },
      body: JSON.stringify(transactionData),
    });

    // Get response text first to handle empty responses
    const responseText = await response.text();

    // Try to parse JSON
    let result;
    try {
      result = responseText ? JSON.parse(responseText) : {};
    } catch (parseError) {
      console.error('Failed to parse USAePay response:', parseError);
      return {
        success: false,
        error: 'Invalid response from payment processor',
        message: `Status: ${response.status} - ${response.statusText}`,
      };
    }

    // Gateway responses can contain payment and customer details. Log only
    // allowlisted transaction outcome metadata.
    console.info('[USAePay] transaction response', {
      status: response.status,
      ok: response.ok,
      result: result.result,
      resultCode: result.result_code,
      hasTransactionId: Boolean(result.key || result.refnum),
    });

    // Check if transaction was successful
    if (response.ok && (result.result === 'Approved' || result.result_code === 'A')) {
      return {
        success: true,
        transactionId: result.key || result.refnum,
        authCode: result.authcode,
        message: result.result || 'Payment processed successfully',
        amount: paymentDetails.amount,
        cardType: result.creditcard?.type || result.cardtype,
        last4: result.creditcard?.number ? result.creditcard.number.replace(/x/g, '').slice(-4) : undefined,
        custkey: result.customer?.custkey || result.custkey, // Customer ID if saved
      };
    } else if (response.ok && (!result || Object.keys(result).length === 0)) {
      // Empty response - likely gateway configuration issue
      return {
        success: false,
        error: 'Gateway configuration error',
        message: 'The payment gateway returned an empty response. Please verify your USAePay account is configured with a payment processor (First Data/Fiserv) and the API key is active.',
      };
    } else {
      // Transaction failed
      return {
        success: false,
        error: result.error || result.result || 'Payment was declined',
        message: result.error_description || result.result || 'Please check your payment information',
      };
    }
  } catch (error) {
    console.error('[USAePay] transaction request failed');
    return {
      success: false,
      error: 'Payment processing error',
      message: error instanceof Error ? error.message : 'An unexpected error occurred',
    };
  }
}

/**
 * Validate card number using Luhn algorithm
 */
export function validateCardNumber(cardNumber: string): boolean {
  const digits = cardNumber.replace(/\s/g, '');
  
  if (!/^\d+$/.test(digits) || digits.length < 13 || digits.length > 19) {
    return false;
  }

  let sum = 0;
  let isEven = false;

  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = parseInt(digits[i], 10);

    if (isEven) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }

    sum += digit;
    isEven = !isEven;
  }

  return sum % 10 === 0;
}

/**
 * Get card type from card number
 */
export function getCardType(cardNumber: string): string {
  const digits = cardNumber.replace(/\s/g, '');
  
  if (/^4/.test(digits)) return 'Visa';
  if (/^5[1-5]/.test(digits)) return 'Mastercard';
  if (/^3[47]/.test(digits)) return 'American Express';
  if (/^6(?:011|5)/.test(digits)) return 'Discover';
  
  return 'Unknown';
}

/**
 * Format card number with spaces
 */
export function formatCardNumber(cardNumber: string): string {
  const digits = cardNumber.replace(/\s/g, '');
  const groups = digits.match(/.{1,4}/g);
  return groups ? groups.join(' ') : digits;
}

/**
 * Validate expiration date
 */
export function validateExpirationDate(month: string, year: string): boolean {
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;

  const expMonth = parseInt(month, 10);
  const expYear = parseInt(year, 10);

  if (expMonth < 1 || expMonth > 12) {
    return false;
  }

  // Handle 2-digit or 4-digit year
  const fullYear = expYear < 100 ? 2000 + expYear : expYear;

  if (fullYear < currentYear) {
    return false;
  }

  if (fullYear === currentYear && expMonth < currentMonth) {
    return false;
  }

  return true;
}

/**
 * Create authentication hash for USAePay API
 */
function createAuthHash(): string {
  const seed = Math.random().toString(36).substring(2, 15);
  const prehash = `${USAEPAY_SOURCE_KEY}${seed}${USAEPAY_PIN || ''}`;
  const hash = crypto.createHash('sha256').update(prehash).digest('hex');
  return `s2/${seed}/${hash}`;
}

/**
 * Make authenticated request to USAePay API
 */
async function usaepayRequest(endpoint: string, method: string = 'GET', data?: unknown) {
  try {
    if (!USAEPAY_SOURCE_KEY || !USAEPAY_PIN) {
      throw new Error('USAePay credentials not configured');
    }

    const apiHash = createAuthHash();
    const authString = `${USAEPAY_SOURCE_KEY}:${apiHash}`;
    const base64Auth = Buffer.from(authString).toString('base64');

    const options: RequestInit = {
      method,
      headers: {
        'User-Agent': 'uelib v6.8',
        'Content-Type': 'application/json',
        'Authorization': `Basic ${base64Auth}`,
      },
    };

    if (data && (method === 'POST' || method === 'PUT')) {
      options.body = JSON.stringify(data);
    }

    // Never serialize gateway request bodies to logs: customer-vault requests
    // contain PAN, CVC, and billing address data.
    const resource = endpoint.startsWith('/customers')
      ? 'customer'
      : endpoint.startsWith('/recurring')
        ? 'recurring'
        : 'other';
    console.info('[USAePay] API request', {
      method,
      resource,
      hasBody: Boolean(data),
    });

    const response = await fetch(`${USAEPAY_API_URL}${endpoint}`, options);
    const responseText = await response.text();

    let result;
    try {
      result = responseText ? JSON.parse(responseText) : {};
    } catch (parseError) {
      console.error('Failed to parse USAePay response:', parseError);
      throw new Error('Invalid response from payment processor');
    }

    // Do not log result itself. It can include customer/payment-method data.
    console.info('[USAePay] API response', {
      method,
      resource,
      status: response.status,
      ok: response.ok,
      result: result.result,
      resultCode: result.result_code,
    });

    if (!response.ok) {
      const errorMsg = result.error || result.message || `API Error: ${response.status}`;
      console.error(`[USAePay] API request failed with status ${response.status}`);
      throw new Error(errorMsg);
    }

    return result;
  } catch (error) {
    console.error('[USAePay] API request failed');
    throw error;
  }
}

// ============= CUSTOMER VAULT =============

/**
 * Retrieve customer details including payment methods
 */
export async function getCustomerPaymentMethod(custkey: string): Promise<{ success: boolean; paymentMethodKey?: string; error?: string }> {
  try {
    console.info('[USAePay] retrieving customer payment method');
    
    // Request payment_methods and billing_schedules to be included in response
    const result = await usaepayRequest(`/customers/${custkey}?expand=payment_methods,billing_schedules`, 'GET');
    
    console.info('[USAePay] customer payment methods retrieved', {
      paymentMethodCount: result.payment_methods?.length || 0,
      billingScheduleCount: result.billing_schedules?.length || 0,
    });
    
    // Extract payment method key from the first payment method
    const paymentMethodKey = result.payment_methods?.[0]?.key || result.payment_methods?.[0]?.methodid;
    
    if (!paymentMethodKey) {
      console.error('❌ No payment method found for customer');
      return {
        success: false,
        error: 'No payment method found for customer',
      };
    }
    
    console.info('[USAePay] customer payment method found');
    
    return {
      success: true,
      paymentMethodKey,
    };
  } catch (error) {
    console.error('[USAePay] could not retrieve customer payment method');
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to retrieve payment method',
    };
  }
}

export interface CustomerVaultData {
  companyId: string;
  companyName?: string;
  cardNumber: string;
  expirationMonth: string;
  expirationYear: string;
  cvv: string;
  cardholderName: string;
  billingAddress: {
    street: string;
    city: string;
    state: string;
    zip: string;
  };
  email?: string;
  phone?: string;
}

export interface CustomerVaultResponse {
  success: boolean;
  customerId?: string;
  cardLast4?: string;
  cardType?: string;
  error?: string;
}

/**
 * Add customer to vault (securely store payment method)
 */
export async function addCustomerToVault(customerData: CustomerVaultData): Promise<CustomerVaultResponse> {
  try {
    const expiration = `${customerData.expirationMonth.padStart(2, '0')}${customerData.expirationYear.slice(-2)}`;

    // Split cardholder name into first and last name
    // First word = first name, everything else = last name
    const nameParts = customerData.cardholderName.trim().split(/\s+/);
    const firstName = nameParts[0] || '';
    const lastName = nameParts.slice(1).join(' ') || '';

    const vaultData = {
      command: 'cc:save',
      creditcard: {
        cardholder: customerData.cardholderName,
        number: customerData.cardNumber.replace(/\s/g, ''),
        expiration: expiration,
        cvc: customerData.cvv,
        avs_street: customerData.billingAddress.street,
        avs_zip: customerData.billingAddress.zip,
      },
      customer_id: customerData.companyId,
      first_name: firstName,
      last_name: lastName,
      ...(customerData.companyName && { company: customerData.companyName }),
      // Customer billing address (top-level fields for customer profile)
      street: customerData.billingAddress.street,
      city: customerData.billingAddress.city,
      state: customerData.billingAddress.state,
      zip: customerData.billingAddress.zip,
      ...(customerData.email && { email: customerData.email }),
      ...(customerData.phone && { phone: customerData.phone }),
    };

    const result = await usaepayRequest('/customers', 'POST', vaultData);

    return {
      success: true,
      customerId: result.key || result.customer_number,
      cardLast4: result.cc_number ? result.cc_number.slice(-4) : undefined,
      cardType: result.cardtype,
    };
  } catch (error) {
    console.error('Customer Vault Error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to save payment method',
    };
  }
}

/**
 * Update customer payment method in vault
 */
export async function updateCustomerVault(
  customerId: string,
  customerData: Partial<CustomerVaultData>
): Promise<CustomerVaultResponse> {
  try {
    const updateData: Record<string, unknown> = {};

    if (customerData.cardNumber) {
      const expiration = `${customerData.expirationMonth?.padStart(2, '0')}${customerData.expirationYear?.slice(-2)}`;
      updateData.creditcard = {
        cardholder: customerData.cardholderName,
        number: customerData.cardNumber.replace(/\s/g, ''),
        expiration: expiration,
        cvc: customerData.cvv,
      };
    }

    if (customerData.billingAddress) {
      updateData.billing_address = {
        street: customerData.billingAddress.street,
        city: customerData.billingAddress.city,
        state: customerData.billingAddress.state,
        zip: customerData.billingAddress.zip,
      };
    }

    const result = await usaepayRequest(`/customers/${customerId}`, 'PUT', updateData);

    return {
      success: true,
      customerId: result.key || customerId,
      cardLast4: result.cc_number ? result.cc_number.slice(-4) : undefined,
      cardType: result.cardtype,
    };
  } catch (error) {
    console.error('Update Customer Vault Error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update payment method',
    };
  }
}

/**
 * Delete customer from vault
 */
export async function deleteCustomerFromVault(customerId: string): Promise<{ success: boolean; error?: string }> {
  try {
    await usaepayRequest(`/customers/${customerId}`, 'DELETE');
    return { success: true };
  } catch (error) {
    console.error('Delete Customer Error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete customer',
    };
  }
}

// ============= RECURRING BILLING =============

export interface RecurringBillingData {
  customerId: string; // USAePay customer key (custkey)
  paymentMethodId: string; // USAePay payment method key
  amount: number;
  schedule: 'monthly' | 'quarterly' | 'annual';
  description: string;
  startDate?: Date;
}

export interface RecurringBillingResponse {
  success: boolean;
  billingId?: string;
  nextBillingDate?: Date;
  error?: string;
}

/**
 * Create recurring billing schedule
 */
export async function createRecurringBilling(billingData: RecurringBillingData): Promise<RecurringBillingResponse> {
  try {
    // Map schedule to USAePay frequency
    const scheduleMap = {
      monthly: 'monthly',
      quarterly: 'quarterly',
      annual: 'annually',
    };

    // Format dates as YYYY-MM-DD (LOCAL calendar date).
    // Using toISOString() can shift the date due to timezone offsets.
    const nextDate = billingData.startDate || new Date();
    const nextDateFormatted = formatDateYYYYMMDDLocal(nextDate);

    // start_date is required by USAePay; keep aligned to next_date.
    const startDate = billingData.startDate || new Date();
    const startDateFormatted = formatDateYYYYMMDDLocal(startDate);

    // Map schedule to skip_count (frequency interval)
    const skipCountMap = {
      monthly: '1',    // Every month
      quarterly: '3',  // Every 3 months
      annual: '12',    // Every 12 months
    };

    // Build recurring billing schedule (using USAePay API v2 format)
    // According to official USAePay docs, request body must be an ARRAY
    const scheduleObject = {
      paymethod_key: billingData.paymentMethodId,
      amount: billingData.amount.toFixed(2),
      frequency: scheduleMap[billingData.schedule],
      enabled: true,
      next_date: nextDateFormatted,
      start_date: startDateFormatted, // Required
      numleft: '-1', // -1 = unlimited (string required, not number)
      skip_count: skipCountMap[billingData.schedule], // Required: frequency interval
      description: billingData.description,
      send_receipt: false,
      currency_code: '0', // USD
      // Required: billing schedule rules
      rules: [
        {
          day_offset: '0',
          month_offset: '0',
          subject: 'Day'
        }
      ]
    };
    
    // API expects an ARRAY of billing schedules
    const recurringData = [scheduleObject];

    console.info('[USAePay] creating recurring billing schedule', {
      amount: scheduleObject.amount,
      frequency: scheduleObject.frequency,
      nextDate: scheduleObject.next_date,
    });

    // Try legacy /recurring endpoint as fallback (if billing_schedules endpoint fails)
    // Legacy endpoint may use different format (object instead of array)
    const legacyRecurringData = {
      custkey: billingData.customerId,
      paymethod: billingData.paymentMethodId,
      amount: billingData.amount.toFixed(2),
      schedule: scheduleMap[billingData.schedule],
      enabled: true,
      next: nextDateFormatted,
      start_date: startDateFormatted,
      numleft: '-1', // -1 = unlimited
      skip_count: skipCountMap[billingData.schedule],
      description: billingData.description,
      send_receipt: false,
      rules: [
        {
          day_offset: '0',
          month_offset: '0',
          subject: 'Day'
        }
      ]
    };
    
    console.info('[USAePay] recurring billing legacy fallback prepared', {
      amount: legacyRecurringData.amount,
      schedule: legacyRecurringData.schedule,
      nextDate: legacyRecurringData.next,
    });
    
    let result;
    try {
      // Try customer-specific endpoint first: /customers/:custkey:/billing_schedules
      result = await usaepayRequest(`/customers/${billingData.customerId}/billing_schedules`, 'POST', recurringData);
    } catch {
      console.warn('[USAePay] falling back to legacy recurring endpoint');
      // Fall back to legacy /recurring endpoint
      result = await usaepayRequest('/recurring', 'POST', legacyRecurringData);
    }

    // Response is an array, get the first schedule
    const schedule = Array.isArray(result) ? result[0] : result;
    console.info('[USAePay] recurring billing schedule created', {
      hasBillingId: Boolean(schedule.key || schedule.schedulekey),
      nextDate: schedule.next_date || schedule.next || null,
    });

    return {
      success: true,
      billingId: schedule.key || schedule.schedulekey,
      nextBillingDate: schedule.next_date || schedule.next ? new Date(schedule.next_date || schedule.next) : undefined,
    };
  } catch (error) {
    console.error('[USAePay] could not create recurring billing schedule');
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create recurring billing',
    };
  }
}

/**
 * Update recurring billing schedule
 */
export async function updateRecurringBilling(
  billingId: string,
  updates: Partial<RecurringBillingData>
): Promise<RecurringBillingResponse> {
  try {
    const updateData: Record<string, unknown> = {};

    if (updates.amount !== undefined) {
      updateData.amount = updates.amount.toFixed(2);
    }

    if (updates.schedule) {
      const scheduleMap = {
        monthly: 'monthly',
        quarterly: 'quarterly',
        annual: 'annually',
      };
      updateData.frequency = scheduleMap[updates.schedule]; // Use 'frequency' not 'schedule'
    }

    if (updates.description) {
      updateData.description = updates.description;
    }

    // If customerId is provided in updates, use customer-specific endpoint
    if (updates.customerId) {
      const result = await usaepayRequest(`/customers/${updates.customerId}/billing_schedules/${billingId}`, 'PUT', updateData);
      return {
        success: true,
        billingId: result.key || billingId,
        nextBillingDate: result.next_date ? new Date(result.next_date) : undefined,
      };
    }

    // Fall back to old endpoint for backwards compatibility
    const result = await usaepayRequest(`/recurring/${billingId}`, 'PUT', updateData);

    return {
      success: true,
      billingId: result.key || billingId,
      nextBillingDate: result.next_date || result.next ? new Date(result.next_date || result.next) : undefined,
    };
  } catch (error) {
    console.error('Update Recurring Billing Error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update recurring billing',
    };
  }
}

/**
 * Cancel recurring billing schedule
 * @param billingId - The billing schedule ID
 * @param customerId - Optional customer ID for using customer-specific endpoint
 */
export async function cancelRecurringBilling(billingId: string, customerId?: string): Promise<{ success: boolean; error?: string }> {
  try {
    // USAePay disables recurring billing by setting enabled=false
    if (customerId) {
      // Use customer-specific endpoint
      await usaepayRequest(`/customers/${customerId}/billing_schedules/${billingId}`, 'PUT', { enabled: false });
    } else {
      // Fall back to old endpoint for backwards compatibility
      await usaepayRequest(`/recurring/${billingId}`, 'PUT', { enabled: false });
    }
    return { success: true };
  } catch (error) {
    console.error('Cancel Recurring Billing Error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to cancel recurring billing',
    };
  }
}

/**
 * Get recurring billing status
 * @param billingId - The billing schedule ID
 * @param customerId - Optional customer ID for using customer-specific endpoint
 */
export async function getRecurringBillingStatus(billingId: string, customerId?: string) {
  try {
    let result;
    if (customerId) {
      // Use customer-specific endpoint
      result = await usaepayRequest(`/customers/${customerId}/billing_schedules/${billingId}`, 'GET');
    } else {
      // Fall back to old endpoint for backwards compatibility
      result = await usaepayRequest(`/recurring/${billingId}`, 'GET');
    }
    
    return {
      success: true,
      enabled: result.enabled,
      amount: result.amount,
      schedule: result.schedule || result.frequency,
      next: result.next_date || result.next ? new Date(result.next_date || result.next) : null,
      last: result.last_date || result.last ? new Date(result.last_date || result.last) : null,
    };
  } catch (error) {
    console.error('Get Recurring Billing Status Error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to get billing status',
    };
  }
}

/**
 * Check if USAePay is configured
 */
export function isUsaepayConfigured(): boolean {
  return !!(USAEPAY_SOURCE_KEY && USAEPAY_PIN);
}

/**
 * Get USAePay configuration status
 */
export function getUsaepayStatus() {
  return {
    configured: isUsaepayConfigured(),
    sandbox: USAEPAY_SANDBOX,
    message: isUsaepayConfigured() 
      ? `USAePay configured (${USAEPAY_SANDBOX ? 'Sandbox' : 'Production'} mode)`
      : 'USAePay credentials not configured in environment variables',
  };
}

/**
 * Verify USAePay webhook signature
 * USAePay sends a signature in the webhook for security verification
 */
export function verifyWebhookSignature(
  payload: unknown,
  signature?: string,
  webhookSecret?: string
): boolean {
  // If no signature provided, skip verification in development
  if (!signature && USAEPAY_SANDBOX) {
    console.warn('[USAePay] Webhook signature verification skipped (sandbox mode)');
    return true;
  }

  // If no webhook secret configured, log warning
  if (!webhookSecret) {
    console.warn('[USAePay] No webhook secret configured - add USAEPAY_WEBHOOK_SECRET to .env');
    return true; // Allow through but log warning
  }

  if (!signature) {
    return false;
  }

  try {
    // Create HMAC signature
    const payloadString = JSON.stringify(payload);
    const hmac = crypto.createHmac('sha256', webhookSecret);
    hmac.update(payloadString);
    const expectedSignature = hmac.digest('hex');

    return signature === expectedSignature;
  } catch (error) {
    console.error('[USAePay] Webhook signature verification error:', error);
    return false;
  }
}
