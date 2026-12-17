'use client';

import React from 'react';

interface RememberDeviceFieldsProps {
  rememberDevice: boolean;
  onRememberDeviceChange: (value: boolean) => void;
  trustDurationDays: number;
  onTrustDurationDaysChange: (value: number) => void;
  trustDurationMax: number;
}

export default function RememberDeviceFields({
  rememberDevice,
  onRememberDeviceChange,
  trustDurationDays,
  onTrustDurationDaysChange,
  trustDurationMax,
}: RememberDeviceFieldsProps) {
  const trustDurationOptions = [7, 14, 30, 60, 90, 120, 180].filter((days) => days <= trustDurationMax);
  if (trustDurationOptions.length === 0) {
    trustDurationOptions.push(trustDurationMax);
  } else if (!trustDurationOptions.includes(trustDurationMax)) {
    trustDurationOptions.push(trustDurationMax);
    trustDurationOptions.sort((a, b) => a - b);
  }

  return (
    <div style={{
      marginBottom: '16px',
      padding: '12px',
      background: '#f8fafc',
      borderRadius: '8px',
      border: '1px solid #e2e8f0'
    }}>
      <label style={{
        display: 'flex',
        alignItems: 'center',
        cursor: 'pointer',
        fontSize: '14px',
        color: '#475569'
      }}>
        <input
          type="checkbox"
          checked={rememberDevice}
          onChange={(e) => onRememberDeviceChange(e.target.checked)}
          style={{
            marginRight: '8px',
            width: '16px',
            height: '16px',
            cursor: 'pointer'
          }}
        />
        <span>
          <strong>Remember this device for {trustDurationDays} days</strong>
          <br />
          <span style={{ fontSize: '12px', color: '#64748b' }}>
            Don't check this on shared or public computers
          </span>
        </span>
      </label>
      <div style={{
        marginTop: '10px',
        opacity: rememberDevice ? 1 : 0.6
      }}>
        <label style={{
          display: 'block',
          fontSize: '12px',
          fontWeight: '600',
          color: '#475569',
          marginBottom: '6px'
        }}>
          Trust Duration Days
        </label>
        <select
          value={trustDurationDays}
          onChange={(e) => onTrustDurationDaysChange(parseInt(e.target.value, 10))}
          disabled={!rememberDevice}
          style={{
            width: '100%',
            padding: '8px 10px',
            borderRadius: '6px',
            border: '1px solid #cbd5e1',
            fontSize: '13px',
            backgroundColor: rememberDevice ? 'white' : '#f1f5f9',
            cursor: rememberDevice ? 'pointer' : 'not-allowed'
          }}
        >
          {trustDurationOptions.map((days) => (
            <option key={days} value={days}>
              {days} days
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
