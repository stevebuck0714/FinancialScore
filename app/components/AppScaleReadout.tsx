'use client';

import { useEffect, useState } from 'react';

type Reading = {
  screen: string;
  pixelRatio: number;
  windowWidth: number;
  appScale: number;
};

function read(): Reading {
  const ratio = window.devicePixelRatio || 1;
  const appScale = Number(getComputedStyle(document.documentElement).getPropertyValue('--app-scale')) || 1;
  return {
    screen: `${Math.round(window.screen.width * ratio)} × ${Math.round(window.screen.height * ratio)}`,
    pixelRatio: ratio,
    windowWidth: window.innerWidth,
    appScale,
  };
}

// Temporary dev-only readout for tuning lib/ui/app-scale.ts on real monitors.
export default function AppScaleReadout() {
  const [reading, setReading] = useState<Reading | null>(null);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    const update = () => setReading(read());
    const timer = window.setInterval(update, 1000);
    window.addEventListener('resize', update);
    const first = window.setTimeout(update, 0);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
      window.removeEventListener('resize', update);
    };
  }, []);

  if (!reading || hidden) return null;
  return (
    <button
      type="button"
      onClick={() => setHidden(true)}
      title="Click to hide"
      style={{
        position: 'fixed',
        right: 12,
        bottom: 12,
        zIndex: 2147483647,
        zoom: 1 / reading.appScale,
        textAlign: 'left',
        font: '12px/1.5 Consolas, monospace',
        color: 'white',
        background: 'rgba(15, 23, 42, 0.85)',
        border: 'none',
        borderRadius: 8,
        padding: '8px 12px',
        cursor: 'pointer',
      }}
    >
      <div>Screen: {reading.screen}</div>
      <div>Windows scaling: {Math.round(reading.pixelRatio * 100)}%</div>
      <div>Window width: {reading.windowWidth}px</div>
      <div>App scale: {Math.round(reading.appScale * 100)}%</div>
    </button>
  );
}
