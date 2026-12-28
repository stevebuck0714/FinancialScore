'use client';

import React, { useEffect, useState } from 'react';
import {
  browserSupportsWebAuthn,
  startAuthentication,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import RememberDeviceFields from './RememberDeviceFields';

interface MFAVerificationModalProps {
  userId: string;
  userEmail: string;
  trustDurationDays?: number;
  onSuccess: () => void;
  onCancel: () => void;
}

export default function MFAVerificationModal({ userId, userEmail, onSuccess, onCancel, trustDurationDays }: MFAVerificationModalProps) {
  const BACKUP_CODE_LENGTH = 8;
  const [verificationCode, setVerificationCode] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showBackupCodeInput, setShowBackupCodeInput] = useState(false);
  const [rememberDevice, setRememberDevice] = useState(false);
  const trustDurationMax = Number.isFinite(trustDurationDays) ? Math.floor(trustDurationDays as number) : 180;
  const [selectedTrustDurationDays, setSelectedTrustDurationDays] = useState(trustDurationMax);

  useEffect(() => {
    setSelectedTrustDurationDays(trustDurationMax);
  }, [trustDurationMax]);

  const [mode, setMode] = useState<'loading' | 'passkey' | 'code'>(
    () => (browserSupportsWebAuthn() ? 'loading' : 'code')
  );
  const [passkeyAvailable, setPasskeyAvailable] = useState(false);
  const [hasAuthenticator, setHasAuthenticator] = useState(true);
  const [passkeyOptions, setPasskeyOptions] = useState<PublicKeyCredentialRequestOptionsJSON | null>(null);

  // Fetched ahead of the click: Safari only opens the passkey prompt directly from a user gesture.
  const loadPasskeyOptions = async (): Promise<void> => {
    try {
      const response = await fetch('/api/auth/passkey/authenticate/options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ userId })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to load sign-in options');
      setHasAuthenticator(Boolean(data.hasAuthenticator));
      setPasskeyAvailable(Boolean(data.passkeyAvailable));
      setPasskeyOptions(data.options || null);
      setMode((current) => current === 'loading' ? (data.passkeyAvailable ? 'passkey' : 'code') : current);
      if (!data.passkeyAvailable && !data.hasAuthenticator) setShowBackupCodeInput(true);
    } catch {
      setMode((current) => current === 'loading' ? 'code' : current);
    }
  };

  useEffect(() => {
    if (mode === 'loading') loadPasskeyOptions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const verifyPasskey = async () => {
    if (!passkeyOptions) return;
    setIsSubmitting(true);
    setError('');

    try {
      let authenticationResponse;
      try {
        authenticationResponse = await startAuthentication({ optionsJSON: passkeyOptions });
      } catch {
        throw new Error('Passkey sign-in was cancelled or timed out. Try again, or use another method below.');
      }

      const response = await fetch('/api/auth/passkey/authenticate/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          userId,
          response: authenticationResponse,
          rememberDevice,
          ...(rememberDevice ? { trustDurationDays: selectedTrustDurationDays } : {})
        })
      });
      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || 'Passkey could not be verified. Please try again.');
      }

      onSuccess();
    } catch (err: any) {
      setError(err.message || 'Passkey sign-in failed. Please try again.');
      setPasskeyOptions(null);
      loadPasskeyOptions();
    } finally {
      setIsSubmitting(false);
    }
  };

  const switchToCode = (useBackupCode: boolean) => {
    setMode('code');
    setShowBackupCodeInput(useBackupCode);
    setVerificationCode('');
    setError('');
  };

  const linkButtonStyle: React.CSSProperties = {
    background: 'none',
    border: 'none',
    color: '#667eea',
    fontSize: '13px',
    cursor: 'pointer',
    textDecoration: 'underline',
    padding: '0'
  };

  const verifyMFACode = async () => {
    if (showBackupCodeInput) {
      if (!verificationCode || verificationCode.length !== BACKUP_CODE_LENGTH) {
        setError(`Please enter your ${BACKUP_CODE_LENGTH}-character backup code`);
        return;
      }
    } else if (!verificationCode || verificationCode.length !== 6) {
      setError('Please enter a 6-digit code');
      return;
    }

    setIsSubmitting(true);
    setError('');

    try {
      const payload: {
        userId: string;
        token: string;
        isBackupCode: boolean;
        rememberDevice: boolean;
        trustDurationDays?: number;
      } = {
        userId,
        token: verificationCode,
        isBackupCode: showBackupCodeInput,
        rememberDevice: rememberDevice
      };

      if (rememberDevice) {
        payload.trustDurationDays = selectedTrustDurationDays;
      }

      const response = await fetch('/api/auth/mfa/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload)
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || 'Invalid verification code');
      }

      // Success - trigger login completion
      onSuccess();
    } catch (err: any) {
      setError(err.message || 'Verification failed. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleKeyPress = (e: React.KeyboardEvent) => {
    const isReadyToSubmit = showBackupCodeInput
      ? verificationCode.length === BACKUP_CODE_LENGTH
      : verificationCode.length === 6;
    if (e.key === 'Enter' && isReadyToSubmit && !isSubmitting) {
      verifyMFACode();
    }
  };

  return (
    <div style={{
      position: 'fixed',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      background: 'rgba(0, 0, 0, 0.6)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 9999,
      padding: '20px',
      overflow: 'auto'
    }}>
      <div style={{
        background: 'white',
        borderRadius: '16px',
        maxWidth: '450px',
        width: '100%',
        boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
        padding: '32px',
        maxHeight: 'calc(90vh / var(--app-scale, 1))',
        overflowY: 'auto',
        margin: 'auto'
      }}>
        {mode === 'loading' && (
          <p style={{ color: '#64748b', fontSize: '14px', textAlign: 'center', margin: '24px 0' }}>
            Loading sign-in options...
          </p>
        )}

        {mode === 'passkey' && (
          <>
            <h2 style={{ fontSize: '24px', fontWeight: '700', color: '#1e293b', marginBottom: '8px', textAlign: 'center' }}>
              🔐 Two-Factor Authentication
            </h2>
            <p style={{ color: '#64748b', fontSize: '14px', marginBottom: '24px', textAlign: 'center' }}>
              Confirm it's you with your passkey (Face ID, Touch ID, Windows Hello, or your device PIN)
            </p>

            {error && (
              <div style={{
                padding: '12px',
                background: '#fee2e2',
                color: '#991b1b',
                borderRadius: '8px',
                fontSize: '13px',
                marginBottom: '16px',
                border: '1px solid #fecaca'
              }}>
                {error}
              </div>
            )}

            <RememberDeviceFields
              rememberDevice={rememberDevice}
              onRememberDeviceChange={setRememberDevice}
              trustDurationDays={selectedTrustDurationDays}
              onTrustDurationDaysChange={setSelectedTrustDurationDays}
              trustDurationMax={trustDurationMax}
            />

            <button
              onClick={verifyPasskey}
              disabled={!passkeyOptions || isSubmitting}
              style={{
                width: '100%',
                padding: '12px',
                background: passkeyOptions && !isSubmitting ? '#667eea' : '#cbd5e1',
                color: 'white',
                border: 'none',
                borderRadius: '8px',
                fontSize: '15px',
                fontWeight: '600',
                cursor: passkeyOptions && !isSubmitting ? 'pointer' : 'not-allowed',
                transition: 'all 0.2s',
                marginBottom: '12px'
              }}
              onMouseEnter={(e) => passkeyOptions && !isSubmitting && (e.currentTarget.style.background = '#5568d3')}
              onMouseLeave={(e) => passkeyOptions && !isSubmitting && (e.currentTarget.style.background = '#667eea')}
            >
              {isSubmitting ? 'Waiting for your device...' : passkeyOptions ? 'Use Passkey' : 'Preparing...'}
            </button>

            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '12px'
            }}>
              {hasAuthenticator ? (
                <button onClick={() => switchToCode(false)} disabled={isSubmitting} style={linkButtonStyle}>
                  Use authenticator app instead
                </button>
              ) : <span />}
              <button onClick={() => switchToCode(true)} disabled={isSubmitting} style={linkButtonStyle}>
                Use backup code instead
              </button>
            </div>

            <button
              onClick={onCancel}
              disabled={isSubmitting}
              style={{
                width: '100%',
                padding: '12px',
                background: 'white',
                color: '#64748b',
                border: '2px solid #e2e8f0',
                borderRadius: '8px',
                fontSize: '15px',
                fontWeight: '600',
                cursor: isSubmitting ? 'not-allowed' : 'pointer'
              }}
            >
              Cancel
            </button>
          </>
        )}

        {mode === 'code' && (
        <>
        <h2 style={{ 
          fontSize: '24px', 
          fontWeight: '700', 
          color: '#1e293b', 
          marginBottom: '8px', 
          textAlign: 'center' 
        }}>
          🔐 Two-Factor Authentication
        </h2>
        <p style={{ 
          color: '#64748b', 
          fontSize: '14px', 
          marginBottom: '24px', 
          textAlign: 'center' 
        }}>
          {showBackupCodeInput 
            ? 'Enter one of your backup codes' 
            : 'Enter the 6-digit code from your authenticator app'}
        </p>

        <div style={{ marginBottom: '24px' }}>
          <label style={{ 
            display: 'block', 
            fontSize: '14px', 
            fontWeight: '600', 
            color: '#475569', 
            marginBottom: '8px' 
          }}>
            {showBackupCodeInput ? 'Backup Code' : 'Verification Code'}
          </label>
          <input
            type="text"
            value={verificationCode}
            onChange={(e) => {
              const value = showBackupCodeInput 
                ? e.target.value.replace(/[^a-zA-Z0-9]/g, '').slice(0, BACKUP_CODE_LENGTH).toUpperCase()
                : e.target.value.replace(/\D/g, '').slice(0, 6);
              setVerificationCode(value);
              setError('');
            }}
            onKeyPress={handleKeyPress}
            placeholder={showBackupCodeInput ? 'XXXXXXXX' : '000000'}
            maxLength={showBackupCodeInput ? BACKUP_CODE_LENGTH : 6}
            style={{
              width: '100%',
              padding: '14px',
              fontSize: showBackupCodeInput ? '18px' : '24px',
              textAlign: 'center',
              letterSpacing: showBackupCodeInput ? '4px' : '8px',
              border: '2px solid #e2e8f0',
              borderRadius: '8px',
              outline: 'none',
              fontFamily: 'monospace',
              boxSizing: 'border-box'
            }}
            onFocus={(e) => e.target.style.borderColor = '#667eea'}
            onBlur={(e) => e.target.style.borderColor = '#e2e8f0'}
            autoFocus
          />
        </div>

        {error && (
          <div style={{ 
            padding: '12px', 
            background: '#fee2e2', 
            color: '#991b1b', 
            borderRadius: '8px', 
            fontSize: '13px',
            marginBottom: '16px',
            border: '1px solid #fecaca'
          }}>
            {error}
          </div>
        )}

        <RememberDeviceFields
          rememberDevice={rememberDevice}
          onRememberDeviceChange={setRememberDevice}
          trustDurationDays={selectedTrustDurationDays}
          onTrustDurationDaysChange={setSelectedTrustDurationDays}
          trustDurationMax={trustDurationMax}
        />

        <button
          onClick={verifyMFACode}
          disabled={
            (showBackupCodeInput ? verificationCode.length !== BACKUP_CODE_LENGTH : verificationCode.length !== 6) 
            || isSubmitting
          }
          style={{
            width: '100%',
            padding: '12px',
            background: (
              (showBackupCodeInput ? verificationCode.length === BACKUP_CODE_LENGTH : verificationCode.length === 6) 
              && !isSubmitting
            ) ? '#667eea' : '#cbd5e1',
            color: 'white',
            border: 'none',
            borderRadius: '8px',
            fontSize: '15px',
            fontWeight: '600',
            cursor: (
              (showBackupCodeInput ? verificationCode.length === BACKUP_CODE_LENGTH : verificationCode.length === 6) 
              && !isSubmitting
            ) ? 'pointer' : 'not-allowed',
            transition: 'all 0.2s',
            marginBottom: '12px'
          }}
          onMouseEnter={(e) => {
            if ((showBackupCodeInput ? verificationCode.length === BACKUP_CODE_LENGTH : verificationCode.length === 6) && !isSubmitting) {
              e.currentTarget.style.background = '#5568d3';
            }
          }}
          onMouseLeave={(e) => {
            if ((showBackupCodeInput ? verificationCode.length === BACKUP_CODE_LENGTH : verificationCode.length === 6) && !isSubmitting) {
              e.currentTarget.style.background = '#667eea';
            }
          }}
        >
          {isSubmitting ? 'Verifying...' : 'Verify & Sign In'}
        </button>

        <div style={{ 
          display: 'flex', 
          justifyContent: 'space-between', 
          alignItems: 'center',
          marginBottom: '12px'
        }}>
          {hasAuthenticator ? (
            <button
              onClick={() => {
                setShowBackupCodeInput(!showBackupCodeInput);
                setVerificationCode('');
                setError('');
              }}
              style={linkButtonStyle}
            >
              {showBackupCodeInput ? '← Use authenticator app' : 'Use backup code instead'}
            </button>
          ) : <span />}
          {passkeyAvailable && (
            <button
              onClick={() => {
                setMode('passkey');
                setVerificationCode('');
                setError('');
              }}
              style={linkButtonStyle}
            >
              Use passkey instead
            </button>
          )}
        </div>

        <button
          onClick={onCancel}
          disabled={isSubmitting}
          style={{
            width: '100%',
            padding: '12px',
            background: 'white',
            color: '#64748b',
            border: '2px solid #e2e8f0',
            borderRadius: '8px',
            fontSize: '15px',
            fontWeight: '600',
            cursor: isSubmitting ? 'not-allowed' : 'pointer'
          }}
        >
          Cancel
        </button>

        {hasAuthenticator && (
        <div style={{ 
          marginTop: '20px', 
          padding: '12px', 
          background: '#f8fafc', 
          borderRadius: '8px',
          fontSize: '12px',
          color: '#64748b',
          textAlign: 'center',
          border: '1px solid #e2e8f0'
        }}>
          <p style={{ margin: 0 }}>
            💡 <strong>Tip:</strong> Open your authenticator app (Google Authenticator, Authy, etc.) to get your code
          </p>
        </div>
        )}
        </>
        )}
      </div>
    </div>
  );
}
