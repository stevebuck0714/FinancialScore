'use client';

import React, { useState, useEffect } from 'react';
import { Plus, Edit, Trash2, DollarSign, Calendar, Building, CheckCircle, AlertCircle } from 'lucide-react';
import { Loan, LoanType, LoanStatus } from '../data/models';

interface LoansTabProps {
  selectedCompanyId: string;
  companyName: string;
}

interface LoanFormData {
  loanName: string;
  loanIdNumber: string;
  lenderName: string;
  loanAmount: string;
  interestRate: string;
  termMonths: string;
  startDate: string;
  endDate: string;
  loanType: LoanType;
  status: LoanStatus;
  notes: string;
}

const initialFormData: LoanFormData = {
  loanName: '',
  loanIdNumber: '',
  lenderName: '',
  loanAmount: '',
  interestRate: '',
  termMonths: '',
  startDate: '',
  endDate: '',
  loanType: LoanType.TERM,
  status: LoanStatus.ACTIVE,
  notes: '',
};

export default function LoansTab({ selectedCompanyId, companyName }: LoansTabProps) {
  const [loans, setLoans] = useState<Loan[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingLoan, setEditingLoan] = useState<Loan | null>(null);
  const [formData, setFormData] = useState<LoanFormData>(initialFormData);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load loans for the selected company
  const loadLoans = async () => {
    try {
      setLoading(true);
      setError(null);
      const response = await fetch(`/api/loans?companyId=${selectedCompanyId}`);

      if (!response.ok) {
        // If 503 (Service Unavailable), it means loan table doesn't exist yet
        if (response.status === 503) {
          const errorData = await response.json();
          setError(`Loan management not available: ${errorData.details}`);
          setLoans([]);
          return;
        }
        throw new Error('Failed to load loans');
      }

      const data = await response.json();
      setLoans(data.loans || []);
    } catch (err: any) {
      console.error('Error loading loans:', err);
      setError(err.message || 'Failed to load loans');
      setLoans([]); // Set empty array on error
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (selectedCompanyId) {
      loadLoans();
    }
  }, [selectedCompanyId]);

  // Handle form submission
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);

    try {
      const submitData = {
        ...formData,
        companyId: selectedCompanyId,
        loanAmount: parseFloat(formData.loanAmount),
        interestRate: formData.interestRate ? parseFloat(formData.interestRate) : undefined,
        termMonths: formData.termMonths ? parseInt(formData.termMonths) : undefined,
        startDate: formData.startDate,
        endDate: formData.endDate || undefined,
      };

      let response;
      if (editingLoan) {
        // Update existing loan
        response = await fetch(`/api/loans/${editingLoan.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(submitData),
        });
      } else {
        // Create new loan
        response = await fetch('/api/loans', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(submitData),
        });
      }

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Failed to save loan');
      }

      const result = await response.json();
      await loadLoans(); // Reload loans

      // Reset form
      setFormData(initialFormData);
      setShowForm(false);
      setEditingLoan(null);
    } catch (err: any) {
      console.error('Error saving loan:', err);
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  // Handle edit
  const handleEdit = (loan: Loan) => {
    setEditingLoan(loan);
    setFormData({
      loanName: loan.loanName,
      loanIdNumber: loan.loanIdNumber,
      lenderName: loan.lenderName,
      loanAmount: loan.loanAmount.toString(),
      interestRate: loan.interestRate?.toString() || '',
      termMonths: loan.termMonths?.toString() || '',
      startDate: loan.startDate.toISOString().split('T')[0],
      endDate: loan.endDate ? loan.endDate.toISOString().split('T')[0] : '',
      loanType: loan.loanType,
      status: loan.status,
      notes: loan.notes || '',
    });
    setShowForm(true);
  };

  // Handle delete
  const handleDelete = async (loan: Loan) => {
    if (!confirm(`Are you sure you want to delete "${loan.loanName}"? This action cannot be undone.`)) {
      return;
    }

    try {
      const response = await fetch(`/api/loans/${loan.id}`, {
        method: 'DELETE',
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Failed to delete loan');
      }

      await loadLoans(); // Reload loans
    } catch (err: any) {
      console.error('Error deleting loan:', err);
      setError(err.message);
    }
  };

  // Handle cancel form
  const handleCancel = () => {
    setFormData(initialFormData);
    setShowForm(false);
    setEditingLoan(null);
    setError(null);
  };

  const getStatusColor = (status: LoanStatus) => {
    switch (status) {
      case LoanStatus.ACTIVE: return '#10B981';
      case LoanStatus.PAID_OFF: return '#6B7280';
      case LoanStatus.DEFAULTED: return '#EF4444';
      case LoanStatus.MATURING: return '#F59E0B';
      default: return '#6B7280';
    }
  };

  const getStatusIcon = (status: LoanStatus) => {
    switch (status) {
      case LoanStatus.ACTIVE: return <CheckCircle size={16} color="#10B981" />;
      case LoanStatus.PAID_OFF: return <CheckCircle size={16} color="#6B7280" />;
      case LoanStatus.DEFAULTED: return <AlertCircle size={16} color="#EF4444" />;
      case LoanStatus.MATURING: return <AlertCircle size={16} color="#F59E0B" />;
      default: return <AlertCircle size={16} color="#6B7280" />;
    }
  };

  if (loading) {
    return (
      <div style={{ padding: '24px', textAlign: 'center' }}>
        <div>Loading loans...</div>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: '1200px', margin: '0 auto', padding: '16px' }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px' }}>
        <div>
          <h2 style={{ fontSize: '24px', fontWeight: 'bold', color: '#1e293b', margin: '0 0 4px 0' }}>
            Loan Management
          </h2>
          <p style={{ fontSize: '14px', color: '#64748b' }}>
            Manage loans and covenant requirements for {companyName}
          </p>
        </div>

        <button
          onClick={() => setShowForm(true)}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            padding: '10px 16px',
            background: '#667eea',
            color: 'white',
            border: 'none',
            borderRadius: '6px',
            fontSize: '14px',
            fontWeight: '500',
            cursor: 'pointer'
          }}
        >
          <Plus size={16} />
          Add New Loan
        </button>
      </div>

      {/* Error Display */}
      {error && (
        <div style={{
          padding: '12px',
          background: '#FEE2E2',
          border: '1px solid #FECACA',
          borderRadius: '6px',
          color: '#DC2626',
          marginBottom: '16px'
        }}>
          {error}
        </div>
      )}

      {/* Loan Form Modal */}
      {showForm && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0,0,0,0.5)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000
        }}>
          <div style={{
            background: 'white',
            borderRadius: '12px',
            padding: '24px',
            width: '90%',
            maxWidth: '600px',
            maxHeight: 'calc(90vh / var(--app-scale, 1))',
            overflow: 'auto'
          }}>
            <h3 style={{ fontSize: '20px', fontWeight: 'bold', color: '#1e293b', marginBottom: '20px' }}>
              {editingLoan ? 'Edit Loan' : 'Add New Loan'}
            </h3>

            <form onSubmit={handleSubmit}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '20px' }}>
                {/* Loan Name */}
                <div style={{ gridColumn: '1 / -1' }}>
                  <label style={{ display: 'block', fontSize: '14px', fontWeight: '500', color: '#374151', marginBottom: '4px' }}>
                    Loan Name *
                  </label>
                  <input
                    type="text"
                    value={formData.loanName}
                    onChange={(e) => setFormData(prev => ({ ...prev, loanName: e.target.value }))}
                    placeholder="e.g., Term Loan A"
                    required
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      border: '1px solid #d1d5db',
                      borderRadius: '4px',
                      fontSize: '14px'
                    }}
                  />
                </div>

                {/* Loan ID Number */}
                <div>
                  <label style={{ display: 'block', fontSize: '14px', fontWeight: '500', color: '#374151', marginBottom: '4px' }}>
                    Loan ID Number *
                  </label>
                  <input
                    type="text"
                    value={formData.loanIdNumber}
                    onChange={(e) => setFormData(prev => ({ ...prev, loanIdNumber: e.target.value }))}
                    placeholder="e.g., TL-2024-001"
                    required
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      border: '1px solid #d1d5db',
                      borderRadius: '4px',
                      fontSize: '14px'
                    }}
                  />
                </div>

                {/* Lender Name */}
                <div>
                  <label style={{ display: 'block', fontSize: '14px', fontWeight: '500', color: '#374151', marginBottom: '4px' }}>
                    Lender Name *
                  </label>
                  <input
                    type="text"
                    value={formData.lenderName}
                    onChange={(e) => setFormData(prev => ({ ...prev, lenderName: e.target.value }))}
                    placeholder="e.g., First National Bank"
                    required
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      border: '1px solid #d1d5db',
                      borderRadius: '4px',
                      fontSize: '14px'
                    }}
                  />
                </div>

                {/* Loan Amount */}
                <div>
                  <label style={{ display: 'block', fontSize: '14px', fontWeight: '500', color: '#374151', marginBottom: '4px' }}>
                    Loan Amount *
                  </label>
                  <div style={{ position: 'relative' }}>
                    <DollarSign size={16} style={{ position: 'absolute', left: '10px', top: '10px', color: '#9ca3af' }} />
                    <input
                      type="number"
                      value={formData.loanAmount}
                      onChange={(e) => setFormData(prev => ({ ...prev, loanAmount: e.target.value }))}
                      placeholder="1000000"
                      required
                      min="0"
                      step="0.01"
                      style={{
                        width: '100%',
                        padding: '8px 12px 8px 36px',
                        border: '1px solid #d1d5db',
                        borderRadius: '4px',
                        fontSize: '14px'
                      }}
                    />
                  </div>
                </div>

                {/* Interest Rate */}
                <div>
                  <label style={{ display: 'block', fontSize: '14px', fontWeight: '500', color: '#374151', marginBottom: '4px' }}>
                    Interest Rate (%)
                  </label>
                  <input
                    type="number"
                    value={formData.interestRate}
                    onChange={(e) => setFormData(prev => ({ ...prev, interestRate: e.target.value }))}
                    placeholder="6.5"
                    min="0"
                    max="50"
                    step="0.01"
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      border: '1px solid #d1d5db',
                      borderRadius: '4px',
                      fontSize: '14px'
                    }}
                  />
                </div>

                {/* Term Months */}
                <div>
                  <label style={{ display: 'block', fontSize: '14px', fontWeight: '500', color: '#374151', marginBottom: '4px' }}>
                    Term (Months)
                  </label>
                  <input
                    type="number"
                    value={formData.termMonths}
                    onChange={(e) => setFormData(prev => ({ ...prev, termMonths: e.target.value }))}
                    placeholder="60"
                    min="1"
                    max="480"
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      border: '1px solid #d1d5db',
                      borderRadius: '4px',
                      fontSize: '14px'
                    }}
                  />
                </div>

                {/* Start Date */}
                <div>
                  <label style={{ display: 'block', fontSize: '14px', fontWeight: '500', color: '#374151', marginBottom: '4px' }}>
                    Start Date *
                  </label>
                  <input
                    type="date"
                    value={formData.startDate}
                    onChange={(e) => setFormData(prev => ({ ...prev, startDate: e.target.value }))}
                    required
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      border: '1px solid #d1d5db',
                      borderRadius: '4px',
                      fontSize: '14px'
                    }}
                  />
                </div>

                {/* End Date */}
                <div>
                  <label style={{ display: 'block', fontSize: '14px', fontWeight: '500', color: '#374151', marginBottom: '4px' }}>
                    End Date
                  </label>
                  <input
                    type="date"
                    value={formData.endDate}
                    onChange={(e) => setFormData(prev => ({ ...prev, endDate: e.target.value }))}
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      border: '1px solid #d1d5db',
                      borderRadius: '4px',
                      fontSize: '14px'
                    }}
                  />
                </div>

                {/* Loan Type */}
                <div>
                  <label style={{ display: 'block', fontSize: '14px', fontWeight: '500', color: '#374151', marginBottom: '4px' }}>
                    Loan Type
                  </label>
                  <select
                    value={formData.loanType}
                    onChange={(e) => setFormData(prev => ({ ...prev, loanType: e.target.value as LoanType }))}
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      border: '1px solid #d1d5db',
                      borderRadius: '4px',
                      fontSize: '14px'
                    }}
                  >
                    <option value={LoanType.TERM}>Term Loan</option>
                    <option value={LoanType.REVOLVER}>Revolving Credit</option>
                    <option value={LoanType.BRIDGE}>Bridge Loan</option>
                    <option value={LoanType.OTHER}>Other</option>
                  </select>
                </div>

                {/* Status */}
                <div>
                  <label style={{ display: 'block', fontSize: '14px', fontWeight: '500', color: '#374151', marginBottom: '4px' }}>
                    Status
                  </label>
                  <select
                    value={formData.status}
                    onChange={(e) => setFormData(prev => ({ ...prev, status: e.target.value as LoanStatus }))}
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      border: '1px solid #d1d5db',
                      borderRadius: '4px',
                      fontSize: '14px'
                    }}
                  >
                    <option value={LoanStatus.ACTIVE}>Active</option>
                    <option value={LoanStatus.MATURING}>Maturing</option>
                    <option value={LoanStatus.PAID_OFF}>Paid Off</option>
                    <option value={LoanStatus.DEFAULTED}>Defaulted</option>
                  </select>
                </div>

                {/* Notes */}
                <div style={{ gridColumn: '1 / -1' }}>
                  <label style={{ display: 'block', fontSize: '14px', fontWeight: '500', color: '#374151', marginBottom: '4px' }}>
                    Notes
                  </label>
                  <textarea
                    value={formData.notes}
                    onChange={(e) => setFormData(prev => ({ ...prev, notes: e.target.value }))}
                    placeholder="Additional notes about the loan..."
                    rows={3}
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      border: '1px solid #d1d5db',
                      borderRadius: '4px',
                      fontSize: '14px',
                      resize: 'vertical'
                    }}
                  />
                </div>
              </div>

              {/* Form Actions */}
              <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  onClick={handleCancel}
                  disabled={saving}
                  style={{
                    padding: '8px 16px',
                    background: '#6b7280',
                    color: 'white',
                    border: 'none',
                    borderRadius: '6px',
                    fontSize: '14px',
                    cursor: 'pointer'
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  style={{
                    padding: '8px 16px',
                    background: saving ? '#9ca3af' : '#059669',
                    color: 'white',
                    border: 'none',
                    borderRadius: '6px',
                    fontSize: '14px',
                    fontWeight: '500',
                    cursor: saving ? 'not-allowed' : 'pointer'
                  }}
                >
                  {saving ? 'Saving...' : (editingLoan ? 'Update Loan' : 'Create Loan')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Loans List */}
      <div style={{ display: 'grid', gap: '16px' }}>
        {loans.length === 0 ? (
          <div style={{
            textAlign: 'center',
            padding: '48px',
            background: '#f9fafb',
            border: '1px solid #e5e7eb',
            borderRadius: '8px',
            color: '#64748b'
          }}>
            <Building size={48} style={{ margin: '0 auto 16px', opacity: 0.5 }} />
            <h3 style={{ fontSize: '18px', fontWeight: '600', marginBottom: '8px' }}>
              {error && error.includes('not available') ? 'Loan Management Not Available' : 'No Loans Yet'}
            </h3>
            <p style={{ marginBottom: '16px' }}>
              {error && error.includes('not available')
                ? 'The loan database table needs to be created. Please run database migrations to enable loan management functionality.'
                : 'Add your first loan to start managing covenant requirements.'
              }
            </p>
            {!error && (
              <button
                onClick={() => setShowForm(true)}
                style={{
                  padding: '10px 20px',
                  background: '#667eea',
                  color: 'white',
                  border: 'none',
                  borderRadius: '6px',
                  fontSize: '14px',
                  fontWeight: '500',
                  cursor: 'pointer'
                }}
              >
                Add Your First Loan
              </button>
            )}
          </div>
        ) : (
          loans.map((loan) => (
            <div key={loan.id} style={{
              background: 'white',
              borderRadius: '8px',
              padding: '20px',
              boxShadow: '0 1px 4px rgba(0,0,0,0.04)',
              border: '1px solid #e5e7eb'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div style={{ flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '12px' }}>
                    <h3 style={{ fontSize: '18px', fontWeight: '600', color: '#1e293b', margin: 0 }}>
                      {loan.loanName}
                    </h3>
                    {getStatusIcon(loan.status)}
                    <span style={{
                      padding: '4px 8px',
                      borderRadius: '12px',
                      fontSize: '12px',
                      fontWeight: '500',
                      background: getStatusColor(loan.status) + '20',
                      color: getStatusColor(loan.status),
                      textTransform: 'capitalize'
                    }}>
                      {loan.status.replace('_', ' ')}
                    </span>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '16px', marginBottom: '16px' }}>
                    <div>
                      <div style={{ fontSize: '12px', color: '#64748b', marginBottom: '4px' }}>Loan ID</div>
                      <div style={{ fontSize: '14px', fontWeight: '500', color: '#1e293b' }}>{loan.loanIdNumber}</div>
                    </div>
                    <div>
                      <div style={{ fontSize: '12px', color: '#64748b', marginBottom: '4px' }}>Lender</div>
                      <div style={{ fontSize: '14px', fontWeight: '500', color: '#1e293b' }}>{loan.lenderName}</div>
                    </div>
                    <div>
                      <div style={{ fontSize: '12px', color: '#64748b', marginBottom: '4px' }}>Amount</div>
                      <div style={{ fontSize: '14px', fontWeight: '500', color: '#1e293b' }}>
                        ${loan.loanAmount.toLocaleString()}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: '12px', color: '#64748b', marginBottom: '4px' }}>Interest Rate</div>
                      <div style={{ fontSize: '14px', fontWeight: '500', color: '#1e293b' }}>
                        {loan.interestRate ? `${loan.interestRate}%` : 'N/A'}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: '12px', color: '#64748b', marginBottom: '4px' }}>Term</div>
                      <div style={{ fontSize: '14px', fontWeight: '500', color: '#1e293b' }}>
                        {loan.termMonths ? `${loan.termMonths} months` : 'N/A'}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: '12px', color: '#64748b', marginBottom: '4px' }}>Start Date</div>
                      <div style={{ fontSize: '14px', fontWeight: '500', color: '#1e293b' }}>
                        {new Date(loan.startDate).toLocaleDateString()}
                      </div>
                    </div>
                  </div>

                  {loan.notes && (
                    <div style={{ marginTop: '12px' }}>
                      <div style={{ fontSize: '12px', color: '#64748b', marginBottom: '4px' }}>Notes</div>
                      <div style={{ fontSize: '14px', color: '#374151' }}>{loan.notes}</div>
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', gap: '8px', marginLeft: '16px' }}>
                  <button
                    onClick={() => handleEdit(loan)}
                    style={{
                      padding: '8px',
                      background: '#f3f4f6',
                      border: '1px solid #d1d5db',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      color: '#374151'
                    }}
                    title="Edit Loan"
                  >
                    <Edit size={16} />
                  </button>
                  <button
                    onClick={() => handleDelete(loan)}
                    style={{
                      padding: '8px',
                      background: '#fee2e2',
                      border: '1px solid #fecaca',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      color: '#dc2626'
                    }}
                    title="Delete Loan"
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
