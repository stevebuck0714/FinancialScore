// API Client Service for Frontend-Backend Communication

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

type JsonRecord = Record<string, unknown>;

async function fetchApi(url: string, options?: RequestInit) {
  try {
    const response = await fetch(url, {
      ...options,
      credentials: 'include', // Include cookies for NextAuth session
      headers: {
        'Content-Type': 'application/json',
        ...options?.headers,
      },
    });

    const contentType = response.headers.get('content-type') || '';
    const data: JsonRecord =
      contentType.includes('application/json')
        ? await response.json()
        : {};

    if (!response.ok) {
      const detailText = data?.details ? ` (${data.details})` : '';
      throw new ApiError(response.status, `${data.error || 'Request failed'}${detailText}`);
    }

    return data;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    throw new ApiError(500, 'Network error');
  }
}

// ============= Authentication =============

export const authApi = {
  async login(email: string, password: string) {
    return fetchApi('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },

  async selectCompany(companyId: string) {
    return fetchApi('/api/auth/select-company', {
      method: 'POST',
      body: JSON.stringify({ companyId }),
    });
  },

  async register(data: {
    name: string;
    email: string;
    password: string;
    fullName?: string;
    address?: string;
    phone?: string;
    type?: string;
    companyName?: string;
    companyAddress1?: string;
    companyAddress2?: string;
    companyCity?: string;
    companyState?: string;
    companyZip?: string;
    companyWebsite?: string;
  }) {
    return fetchApi('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
};

// ============= Companies =============

export const companiesApi = {
  async getAll(consultantId: string) {
    return fetchApi(`/api/companies?consultantId=${consultantId}`);
  },

  async create(data: {
    name: string;
    consultantId?: string | null;
    location?: string;
    industrySector?: number;
    affiliateCode?: string;
    tier1SupportOwner?: 'CORELYTICS' | 'CONSULTANT';
    tier1SupportConsultantId?: string | null;
    tier1SupportContactEmail?: string | null;
  }) {
    return fetchApi('/api/companies', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async update(id: string, data: {
    name?: string;
    addressStreet?: string;
    addressCity?: string;
    addressState?: string;
    addressZip?: string;
    addressCountry?: string;
    industrySector?: number;
    industrySectorCategory?: string | null;
    accountingSystem?: string | null;
    companySizeCategory?: string | null;
    baseCurrency?: string;
    reportingCurrency?: string | null;
    locale?: string;
    tier1SupportOwner?: 'CORELYTICS' | 'CONSULTANT';
    tier1SupportConsultantId?: string | null;
    tier1SupportContactEmail?: string | null;
    hasRealOperationalData?: boolean;
    forceOperationalMockData?: boolean;
  }) {
    return fetchApi('/api/companies', {
      method: 'PATCH',
      body: JSON.stringify({ id, ...data }),
    });
  },

  async updatePricing(
    id: string,
    monthly: number,
    quarterly: number,
    annual: number,
    setupFee?: number,
    affiliateCode?: string | null,
    referral?: {
      referralPartnerId?: string | null;
      referralPartnerConsultantId?: string | null;
      referralSetupFeePercentage?: number;
      referralRecurringFeePercentage?: number;
      commercialBillingMethod?: string;
      commercialPaymentStatus?: string;
      commercialInvoiceNumber?: string | null;
      commercialInvoiceUrl?: string | null;
      commercialInvoiceDate?: string | null;
      commercialPaymentDate?: string | null;
      commercialNextDueDate?: string | null;
      commercialTermsNotes?: string | null;
    }
  ) {
    return fetchApi('/api/companies', {
      method: 'PUT',
      body: JSON.stringify({ 
        id, 
        subscriptionMonthly: monthly,
        subscriptionQuarterly: quarterly,
        subscriptionAnnual: annual,
        ...(setupFee !== undefined ? { subscriptionSetupFee: setupFee } : {}),
        ...(affiliateCode !== undefined ? { affiliateCode } : {}),
        ...(referral || {})
      }),
    });
  },

  async delete(id: string) {
    return fetchApi(`/api/companies?id=${id}`, {
      method: 'DELETE',
    });
  },
};

// ============= Users =============

export const usersApi = {
  async getByCompany(companyId: string, userType?: 'COMPANY' | 'ASSESSMENT') {
    let url = `/api/users?companyId=${companyId}`;
    if (userType) url += `&userType=${userType}`;
    return fetchApi(url);
  },

  async create(data: {
    name: string;
    title?: string;
    phone?: string;
    email: string;
    password?: string;
    companyId: string;
    userType: 'COMPANY' | 'ASSESSMENT';
  }) {
    return fetchApi('/api/users', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async delete(id: string, companyId?: string) {
    const params = new URLSearchParams({ id });
    if (companyId) params.set('companyId', companyId);
    return fetchApi(`/api/users?${params.toString()}`, {
      method: 'DELETE',
    });
  },
};

// ============= Consultants =============

export const consultantsApi = {
  async getAll() {
    return fetchApi('/api/consultants');
  },

  async create(data: {
    fullName: string;
    email: string;
    password: string;
    address?: string;
    phone?: string;
    type?: string;
    consultantCategory?: string | null;
    companyName?: string;
    companyAddress1?: string;
    companyAddress2?: string;
    companyCity?: string;
    companyState?: string;
    companyZip?: string;
    companyWebsite?: string;
  }) {
    return fetchApi('/api/consultants', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async update(id: string, data: {
    fullName?: string;
    email?: string;
    address?: string;
    phone?: string;
    type?: string;
    consultantCategory?: string | null;
    companyName?: string;
    companyAddress1?: string;
    companyAddress2?: string;
    companyCity?: string;
    companyState?: string;
    companyZip?: string;
    companyWebsite?: string;
    revenueSharePercentage?: number;
    referralPartnerId?: string | null;
    referralSetupFeePercentage?: number | null;
    referralRecurringFeePercentage?: number | null;
  }) {
    return fetchApi('/api/consultants', {
      method: 'PUT',
      body: JSON.stringify({ id, ...data }),
    });
  },

  async delete(id: string) {
    return fetchApi(`/api/consultants?id=${id}`, {
      method: 'DELETE',
    });
  },
};

// ============= Financial Data =============

export const financialsApi = {
  async getByCompany(
    companyId: string,
    options?: { includeRawData?: boolean; includeAllRecords?: boolean }
  ) {
    const params = new URLSearchParams({ companyId });
    if (options?.includeRawData) params.set('includeRawData', 'true');
    if (options?.includeAllRecords) params.set('includeAllRecords', 'true');
    return fetchApi(`/api/financials?${params.toString()}`);
  },

  async upload(data: {
    companyId: string;
    uploadedByUserId: string;
    fileName: string;
    rawData: unknown;
    columnMapping: unknown;
    monthlyData: unknown[];
  }) {
    return fetchApi('/api/financials', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async delete(id: string) {
    return fetchApi(`/api/financials?id=${id}`, {
      method: 'DELETE',
    });
  },
};

// ============= Assessments =============

export const assessmentsApi = {
  async getByCompany(companyId: string) {
    return fetchApi(`/api/assessments?companyId=${companyId}`);
  },

  async getByUser(userId: string) {
    return fetchApi(`/api/assessments?userId=${userId}`);
  },

  async create(data: {
    userId: string;
    companyId: string;
    responses: unknown;
    notes: unknown;
    overallScore: number;
  }) {
    return fetchApi('/api/assessments', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async delete(id: string) {
    return fetchApi(`/api/assessments?id=${id}`, {
      method: 'DELETE',
    });
  },
};

// ============= Company Profiles =============

export const profilesApi = {
  async get(companyId: string) {
    return fetchApi(`/api/profiles?companyId=${companyId}`);
  },

  async save(companyId: string, profileData: JsonRecord) {
    return fetchApi('/api/profiles', {
      method: 'POST',
      body: JSON.stringify({ companyId, ...profileData }),
    });
  },

  async delete(companyId: string) {
    return fetchApi(`/api/profiles?companyId=${companyId}`, {
      method: 'DELETE',
    });
  },
};

// ============= Industry Benchmarks =============

export const benchmarksApi = {
  async get(industryId: string, assetSize?: string) {
    const params = new URLSearchParams({ industryId });
    if (assetSize) {
      params.append('assetSize', assetSize);
    }
    return fetchApi(`/api/benchmarks?${params.toString()}`);
  },
};

