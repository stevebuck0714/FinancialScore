'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';

type MenuItem<T extends string> = { id: T; label: string };

/** A tab in a Valuation tab row that opens a menu of sub-pages; styled to match the row's plain tabs. */
export default function ValuationTabMenu<T extends string>({
  label,
  items,
  activeId,
  onSelect,
  buttonStyle,
}: {
  label: string;
  items: ReadonlyArray<MenuItem<T>>;
  activeId: T | null;
  onSelect: (id: T) => void;
  buttonStyle?: CSSProperties;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const activeItem = items.find((item) => item.id === activeId) || null;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} style={{ position: 'relative' }}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        style={{
          padding: '8px 12px',
          border: 'none',
          borderBottom: activeItem ? '3px solid #2751d0' : '3px solid transparent',
          fontSize: '12px',
          fontWeight: 600,
          cursor: 'pointer',
          background: 'none',
          color: activeItem ? '#2751d0' : '#64748b',
          ...buttonStyle,
        }}
      >
        {activeItem ? `${label}: ${activeItem.label}` : label} ▾
      </button>
      {open && (
        <div
          role="menu"
          style={{
            position: 'absolute',
            top: '100%',
            left: 0,
            zIndex: 30,
            minWidth: '200px',
            marginTop: '4px',
            background: 'white',
            border: '1px solid #e2e8f0',
            borderRadius: '8px',
            boxShadow: '0 8px 20px rgba(15, 23, 42, 0.12)',
            padding: '4px',
          }}
        >
          {items.map((item) => {
            const active = item.id === activeId;
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onSelect(item.id);
                }}
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '8px 10px',
                  border: 'none',
                  borderRadius: '6px',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  background: active ? '#eff6ff' : 'transparent',
                  color: active ? '#2751d0' : '#334155',
                }}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
