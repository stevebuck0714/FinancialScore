'use client';

import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';

function RegisterBusinessWelcomeContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialAffiliateCodeFromUrl = String(searchParams.get('affiliate') || '').trim().toUpperCase();
  const [isNavigating, setIsNavigating] = useState(false);
  const [formData, setFormData] = useState({
    userName: '',
    companyName: '',
    email: '',
    password: ''
  });
  const [error, setError] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  
  const [affiliateCode, setAffiliateCode] = useState(initialAffiliateCodeFromUrl);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setFormData(prev => ({ ...prev, [name]: value }));
    setError('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!formData.userName || !formData.companyName || !formData.email || !formData.password) {
      setError('All fields are required');
      return;
    }

    // Password validation is now handled by the backend
    // The backend will return detailed error messages for password requirements

    setIsNavigating(true);
    setError('');

    try {
      const registrationData: any = {
        name: formData.userName,
        companyName: formData.companyName,
        email: formData.email,
        password: formData.password,
        fullName: formData.userName,
        type: 'business'
      };

      // Include affiliate code if provided
      if (affiliateCode && affiliateCode.trim()) {
        registrationData.affiliateCode = affiliateCode.toUpperCase().trim();
      }

      const response = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(registrationData)
      });

      const data = await response.json();

      if (!response.ok) {
        if (data.error && data.error.includes('Password does not meet requirements')) {
          setError('Password does not meet requirements:\n• At least 8 characters\n• One uppercase letter (A-Z)\n• One lowercase letter (a-z)\n• One number (0-9)\n• One special character (!@#$%^&*)');
        } else {
          setError(data.error || 'Registration failed');
        }
        setIsNavigating(false);
        return;
      }

      const isDemoSignup = Boolean(data?.user?.isDemoSignup);
      // Registration successful - proceed to login flow.
      setError('');
      setIsNavigating(false);

      if (isDemoSignup) {
        alert('✅ Demo registration successful!\n\nSigning you in now.');
      } else {
        alert('✅ Registration successful!\n\nYou will now be prompted to set up Multi-Factor Authentication (MFA) for account security.');
      }
      
      // Store credentials for auto-login after MFA setup
      sessionStorage.setItem('pendingMFAEnrollment', JSON.stringify({
        email: formData.email,
        password: formData.password,
        userId: data.user.id,
        timestamp: Date.now()
      }));
      
      // Redirect to main page which will trigger MFA enrollment
      router.push('/');
    } catch (err) {
      console.error('Registration error:', err);
      setError('An error occurred. Please try again.');
      setIsNavigating(false);
    }
  };

  const handleBackToLogin = () => {
    router.push('/');
  };

  return (
    <div style={{
      minHeight: 'calc(100vh / var(--app-scale, 1))',
      background: '#e8edf3',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '28px'
    }}>
      <div style={{
        maxWidth: '1200px',
        width: '100%',
        background: 'white',
        borderRadius: '0',
        border: '1px solid #dbe3ee',
        boxShadow: '0 10px 28px rgba(15, 23, 42, 0.10)',
        overflow: 'hidden'
      }}>
        {/* Header */}
        <div style={{
          background: '#ffffff',
          padding: '32px 40px',
          textAlign: 'center',
          color: '#1F70C1',
          borderBottom: '1px solid #e2e8f0'
        }}>
            <h1 style={{ fontSize: '32px', fontWeight: '700', margin: 0 }}>
              Welcome to Corelytics
            </h1>
        </div>

        {/* Content */}
        <div style={{ padding: '24px 40px 40px 40px' }}>
          <div style={{ marginBottom: '32px' }}>
            <h2 style={{ 
              fontSize: '24px', 
              fontWeight: '600', 
              color: '#0f172a', 
              marginBottom: '16px',
              textAlign: 'center'
            }}>
              Register Your Business
            </h2>
          </div>

          {/* Registration Form */}
          <div style={{
            background: '#ffffff',
            border: '1px solid #dbe3ee',
            borderRadius: '0',
            padding: '32px',
            marginBottom: '32px'
          }}>
            <form onSubmit={handleSubmit}>
              {error && (
                <div style={{
                  background: '#fee2e2',
                  border: '1px solid #fca5a5',
                  color: '#991b1b',
                  padding: '12px',
                  borderRadius: '0',
                  marginBottom: '20px',
                  fontSize: '14px'
                }}>
                  {error}
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
                {/* User Name Field */}
                <div>
                  <label style={{
                    display: 'block',
                    fontSize: '14px',
                    fontWeight: '600',
                    color: '#1e293b',
                    marginBottom: '8px'
                  }}>
                    Your Name *
                  </label>
                  <input
                    type="text"
                    name="userName"
                    value={formData.userName}
                    onChange={handleInputChange}
                    placeholder="Enter your full name"
                    disabled={isNavigating}
                    autoComplete="name"
                    style={{
                      width: '100%',
                      padding: '12px',
                      border: '1px solid #cbd5e1',
                      borderRadius: '0',
                      fontSize: '14px',
                      boxSizing: 'border-box'
                    }}
                  />
                </div>

                {/* Company Name Field */}
                <div>
                  <label style={{
                    display: 'block',
                    fontSize: '14px',
                    fontWeight: '600',
                    color: '#1e293b',
                    marginBottom: '8px'
                  }}>
                    Business Name *
                  </label>
                  <input
                    type="text"
                    name="companyName"
                    value={formData.companyName}
                    onChange={handleInputChange}
                    placeholder="Enter your business name"
                    disabled={isNavigating}
                    autoComplete="organization"
                    style={{
                      width: '100%',
                      padding: '12px',
                      border: '1px solid #cbd5e1',
                      borderRadius: '0',
                      fontSize: '14px',
                      boxSizing: 'border-box'
                    }}
                  />
                </div>

                {/* Email Field */}
                <div>
                  <label style={{
                    display: 'block',
                    fontSize: '14px',
                    fontWeight: '600',
                    color: '#1e293b',
                    marginBottom: '8px'
                  }}>
                    Email Address *
                  </label>
                  <input
                    type="email"
                    name="email"
                    value={formData.email}
                    onChange={handleInputChange}
                    placeholder="Enter your email"
                    disabled={isNavigating}
                    autoComplete="off"
                    style={{
                      width: '100%',
                      padding: '12px',
                      border: '1px solid #cbd5e1',
                      borderRadius: '0',
                      fontSize: '14px',
                      boxSizing: 'border-box'
                    }}
                  />
                </div>

                {/* Password Field */}
                <div>
                  <label style={{
                    display: 'block',
                    fontSize: '14px',
                    fontWeight: '600',
                    color: '#1e293b',
                    marginBottom: '8px'
                  }}>
                    Password *
                  </label>
                  <div style={{ position: 'relative' }}>
                    <input
                      type={showPassword ? 'text' : 'password'}
                      name="password"
                      value={formData.password}
                      onChange={handleInputChange}
                      placeholder="Create a secure password"
                      disabled={isNavigating}
                      autoComplete="new-password"
                      style={{
                        width: '100%',
                        padding: '12px',
                        paddingRight: '45px',
                        border: '1px solid #cbd5e1',
                        borderRadius: '0',
                        fontSize: '14px',
                        boxSizing: 'border-box'
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      style={{
                        position: 'absolute',
                        right: '12px',
                        top: '50%',
                        transform: 'translateY(-50%)',
                        background: 'none',
                        border: 'none',
                        cursor: 'pointer',
                        fontSize: '18px'
                      }}
                    >
                      {showPassword ? '👁️' : '👁️‍🗨️'}
                    </button>
                  </div>
                  <div style={{
                    fontSize: '12px',
                    color: '#64748b',
                    marginTop: '6px',
                    lineHeight: '1.5'
                  }}>
                    Must be 8+ characters with uppercase, lowercase, number, and special character (!@#$%^&*)
                  </div>
                </div>

              </div>

              {/* Affiliate + Submit Row */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginTop: '20px', alignItems: 'end' }}>
                <div>
                  <label style={{
                    display: 'block',
                    fontSize: '14px',
                    fontWeight: '600',
                    color: '#1e293b',
                    marginBottom: '8px'
                  }}>
                    Affiliate Code (Optional)
                  </label>
                  <input
                    type="text"
                    value={affiliateCode}
                    onChange={(e) => {
                      setAffiliateCode(e.target.value.toUpperCase());
                    }}
                    placeholder="Enter affiliate code if you have one"
                    disabled={isNavigating}
                    style={{
                      width: '100%',
                      padding: '12px',
                      border: '1px solid #cbd5e1',
                      borderRadius: '0',
                      fontSize: '14px',
                      boxSizing: 'border-box',
                      textTransform: 'uppercase'
                    }}
                  />
                </div>
                <button
                  type="submit"
                  disabled={isNavigating}
                  style={{
                    width: '100%',
                    padding: '12px',
                    background: isNavigating ? '#94a3b8' : '#1d4ed8',
                    color: 'white',
                    border: '1px solid #1e40af',
                    borderRadius: '0',
                    fontSize: '14px',
                    fontWeight: '600',
                    cursor: isNavigating ? 'not-allowed' : 'pointer',
                    minHeight: '44px'
                  }}
                >
                  {isNavigating ? 'Creating Account...' : 'Create Account and Access Corelytics'}
                </button>
              </div>
            </form>
          </div>

          {/* Features Grid */}
          <div style={{ 
            display: 'grid', 
            gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', 
            gap: '20px',
            marginBottom: '32px'
          }}>
            {/* Feature 1 */}
            <div style={{
              padding: '24px',
              background: '#f8fafc',
              borderRadius: '12px',
              border: '1px solid #e2e8f0'
            }}>
              <div style={{ 
                fontSize: '32px', 
                marginBottom: '12px',
                textAlign: 'center'
              }}>
                📊
              </div>
              <h3 style={{ 
                fontSize: '16px', 
                fontWeight: '600', 
                color: '#1e293b',
                marginBottom: '8px',
                textAlign: 'center'
              }}>
                Financial Analysis
              </h3>
              <p style={{ 
                fontSize: '14px', 
                color: '#64748b',
                lineHeight: '1.5',
                margin: 0,
                textAlign: 'center'
              }}>
                Comprehensive P&L and Balance Sheet analysis with trend tracking
              </p>
            </div>

            {/* Feature 2 */}
            <div style={{
              padding: '24px',
              background: '#f8fafc',
              borderRadius: '12px',
              border: '1px solid #e2e8f0'
            }}>
              <div style={{ 
                fontSize: '32px', 
                marginBottom: '12px',
                textAlign: 'center'
              }}>
                🎯
              </div>
              <h3 style={{ 
                fontSize: '16px', 
                fontWeight: '600', 
                color: '#1e293b',
                marginBottom: '8px',
                textAlign: 'center'
              }}>
                Health Score
              </h3>
              <p style={{ 
                fontSize: '14px', 
                color: '#64748b',
                lineHeight: '1.5',
                margin: 0,
                textAlign: 'center'
              }}>
                Get a clear financial health score with actionable insights
              </p>
            </div>

            {/* Feature 3 */}
            <div style={{
              padding: '24px',
              background: '#f8fafc',
              borderRadius: '12px',
              border: '1px solid #e2e8f0'
            }}>
              <div style={{ 
                fontSize: '32px', 
                marginBottom: '12px',
                textAlign: 'center'
              }}>
                🔗
              </div>
              <h3 style={{ 
                fontSize: '16px', 
                fontWeight: '600', 
                color: '#1e293b',
                marginBottom: '8px',
                textAlign: 'center'
              }}>
                Accounting System Integration
              </h3>
              <p style={{ 
                fontSize: '14px', 
                color: '#64748b',
                lineHeight: '1.5',
                margin: 0,
                textAlign: 'center'
              }}>
                Seamlessly sync your financial data from QuickBooks, Sage, Microsoft Dynamics 365, or NetSuite
              </p>
            </div>

            {/* Feature 4 */}
            <div style={{
              padding: '24px',
              background: '#f8fafc',
              borderRadius: '12px',
              border: '1px solid #e2e8f0'
            }}>
              <div style={{ 
                fontSize: '32px', 
                marginBottom: '12px',
                textAlign: 'center'
              }}>
                📈
              </div>
              <h3 style={{ 
                fontSize: '16px', 
                fontWeight: '600', 
                color: '#1e293b',
                marginBottom: '8px',
                textAlign: 'center'
              }}>
                Benchmarking
              </h3>
              <p style={{ 
                fontSize: '14px', 
                color: '#64748b',
                lineHeight: '1.5',
                margin: 0,
                textAlign: 'center'
              }}>
                Compare your metrics against industry benchmarks
              </p>
            </div>

            {/* Feature 5 */}
            <div style={{
              padding: '24px',
              background: '#f8fafc',
              borderRadius: '12px',
              border: '1px solid #e2e8f0'
            }}>
              <div style={{ 
                fontSize: '32px', 
                marginBottom: '12px',
                textAlign: 'center'
              }}>
                📋
              </div>
              <h3 style={{ 
                fontSize: '16px', 
                fontWeight: '600', 
                color: '#1e293b',
                marginBottom: '8px',
                textAlign: 'center'
              }}>
                MD&A Reports
              </h3>
              <p style={{ 
                fontSize: '14px', 
                color: '#64748b',
                lineHeight: '1.5',
                margin: 0,
                textAlign: 'center'
              }}>
                Management Discussion & Analysis with AI-powered insights
              </p>
            </div>

            {/* Feature 6 */}
            <div style={{
              padding: '24px',
              background: '#f8fafc',
              borderRadius: '12px',
              border: '1px solid #e2e8f0'
            }}>
              <div style={{ 
                fontSize: '32px', 
                marginBottom: '12px',
                textAlign: 'center'
              }}>
                💼
              </div>
              <h3 style={{ 
                fontSize: '16px', 
                fontWeight: '600', 
                color: '#1e293b',
                marginBottom: '8px',
                textAlign: 'center'
              }}>
                Professional Reports
              </h3>
              <p style={{ 
                fontSize: '14px', 
                color: '#64748b',
                lineHeight: '1.5',
                margin: 0,
                textAlign: 'center'
              }}>
                Generate print-ready reports and custom packages
              </p>
            </div>

            {/* Feature 7 */}
            <div style={{
              padding: '24px',
              background: '#f8fafc',
              borderRadius: '12px',
              border: '1px solid #e2e8f0'
            }}>
              <div style={{
                fontSize: '32px',
                marginBottom: '12px',
                textAlign: 'center'
              }}>
                ⚙️
              </div>
              <h3 style={{
                fontSize: '16px',
                fontWeight: '600',
                color: '#1e293b',
                marginBottom: '8px',
                textAlign: 'center'
              }}>
                Operational Analysis
              </h3>
              <p style={{
                fontSize: '14px',
                color: '#64748b',
                lineHeight: '1.5',
                margin: 0,
                textAlign: 'center'
              }}>
                Monitor operational performance, trends, and daily activity to improve execution.
              </p>
            </div>

            {/* Feature 8 */}
            <div style={{
              padding: '24px',
              background: '#f8fafc',
              borderRadius: '12px',
              border: '1px solid #e2e8f0'
            }}>
              <div style={{
                fontSize: '32px',
                marginBottom: '12px',
                textAlign: 'center'
              }}>
                💰
              </div>
              <h3 style={{
                fontSize: '16px',
                fontWeight: '600',
                color: '#1e293b',
                marginBottom: '8px',
                textAlign: 'center'
              }}>
                Valuations
              </h3>
              <p style={{
                fontSize: '14px',
                color: '#64748b',
                lineHeight: '1.5',
                margin: 0,
                textAlign: 'center'
              }}>
                Build valuation ranges using scenario-driven methods and practical transaction views.
              </p>
            </div>
          </div>

          {/* Back Button */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <button 
              onClick={handleBackToLogin}
              style={{
                width: '100%',
                padding: '12px',
                background: 'transparent',
                color: '#64748b',
                border: '1px solid #e2e8f0',
                borderRadius: '0',
                fontSize: '14px',
                fontWeight: '500',
                cursor: 'pointer',
                transition: 'all 0.2s'
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = '#f8fafc';
                e.currentTarget.style.borderColor = '#cbd5e1';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = 'transparent';
                e.currentTarget.style.borderColor = '#e2e8f0';
              }}
            >
              ← Back to Login
            </button>
          </div>
        </div>

        {/* Footer */}
        <div style={{
          padding: '20px',
          background: '#f8fafc',
          textAlign: 'center',
          borderTop: '1px solid #e2e8f0'
        }}>
          <p style={{ 
            fontSize: '13px', 
            color: '#94a3b8',
            margin: 0
          }}>
            Already have an account? <a href="/" style={{ color: '#1d4ed8', textDecoration: 'none', fontWeight: '600' }}>Sign In</a>
          </p>
        </div>
      </div>
    </div>
  );
}

export default function RegisterBusinessWelcome() {
  return (
    <Suspense fallback={null}>
      <RegisterBusinessWelcomeContent />
    </Suspense>
  );
}
