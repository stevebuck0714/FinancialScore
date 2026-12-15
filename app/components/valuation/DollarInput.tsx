'use client';

import React, { useState, type CSSProperties } from 'react';

/**
 * Dollar text box that keeps the typed text while focused, so partial entries
 * such as "-" or "(5,0" are not reformatted away before they parse.
 */
export default function DollarInput({
  value,
  format,
  parse,
  onValueChange,
  style,
  title,
}: {
  value: number;
  format: (value: number) => string;
  parse: (raw: string) => number;
  onValueChange: (value: number) => void;
  style?: CSSProperties;
  title?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="text"
      inputMode="text"
      title={title}
      value={draft ?? format(value)}
      onFocus={() => setDraft(format(value))}
      onChange={(e) => {
        setDraft(e.target.value);
        onValueChange(parse(e.target.value));
      }}
      onBlur={() => setDraft(null)}
      style={style}
    />
  );
}
