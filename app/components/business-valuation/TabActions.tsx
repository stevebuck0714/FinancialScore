'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export const TabActionsSlot = createContext<HTMLElement | null>(null);

/** Renders a tab's Save controls in the bar pinned under the tab strip, so they stay in view while the tab scrolls. */
export default function TabActions({ children }: { children: ReactNode }) {
  const slot = useContext(TabActionsSlot);
  return slot ? createPortal(children, slot) : null;
}
