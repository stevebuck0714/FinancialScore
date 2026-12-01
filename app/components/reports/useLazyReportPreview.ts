'use client';

import { useEffect, useRef, useState } from 'react';

export type LazyReportPreview = {
  status: 'loading' | 'ready' | 'unavailable' | 'error';
  rows: any[];
  tableRows: any[];
  tableColumns: any[];
  dataAsOf: string | null;
};

const LOADING: LazyReportPreview = { status: 'loading', rows: [], tableRows: [], tableColumns: [], dataAsOf: null };

/** Loads a saved report's preview once its container scrolls near the viewport. */
export function useLazyReportPreview({
  companyId,
  config,
  previewMode,
  onDataAsOf,
}: {
  companyId: string;
  config: any;
  previewMode: 'thumbnail' | 'full';
  onDataAsOf?: (dataAsOf: string | null) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isVisible, setIsVisible] = useState(false);
  const [preview, setPreview] = useState<LazyReportPreview>(LOADING);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setIsVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: '200px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!isVisible) return;
    let cancelled = false;
    fetch('/api/custom-reports/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        companyId,
        reportConfig: config || {},
        ...(previewMode === 'thumbnail' ? { previewMode: 'thumbnail' } : {}),
      }),
    })
      .then((response) => response.json().then((data) => ({ ok: response.ok, data })))
      .then(({ ok, data }) => {
        if (cancelled) return;
        const dataAsOf = typeof data?.dataAsOf === 'string' ? data.dataAsOf : null;
        onDataAsOf?.(dataAsOf);
        if (!ok || data?.previewError) {
          setPreview({ ...LOADING, status: 'error', dataAsOf });
          return;
        }
        setPreview({
          status: data?.thumbnailUnavailable ? 'unavailable' : 'ready',
          rows: Array.isArray(data?.rows) ? data.rows : [],
          tableRows: Array.isArray(data?.tableRows) ? data.tableRows : [],
          tableColumns: Array.isArray(data?.tableColumns) ? data.tableColumns : [],
          dataAsOf,
        });
      })
      .catch(() => {
        if (!cancelled) setPreview({ ...LOADING, status: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, [isVisible, companyId, config, previewMode, onDataAsOf]);

  return { containerRef, preview };
}
