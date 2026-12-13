'use client';

import { useEffect, useRef, useState } from 'react';
import { CORELYTICS_LOGO_CROP as LOGO_CROP, CORELYTICS_LOGO_SRC as LOGO_SRC } from '@/lib/valuation/report-branding';

const LOGO_WIDTH = 300;
const LOGO_HEIGHT = Math.round((LOGO_WIDTH * LOGO_CROP.height) / LOGO_CROP.width);
const LOGO_PIXEL_RATIO = 3;
const UPLOADED_LOGO_MAX_HEIGHT = 100;

// A canvas rather than <img>: the Word exporter only rasterizes canvas and SVG elements.
export function CorelyticsLogo() {
  return <ReportLogo />;
}

/**
 * The report's branding mark: an uploaded consultant logo when `src` is set, the consultant's
 * name as text when only `name` is set, and the Corelytics wordmark otherwise.
 */
export function ReportLogo({ src, name }: { src?: string | null; name?: string | null }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const uploaded = String(src || '').trim();
  const imageSrc = uploaded || LOGO_SRC;
  const [loaded, setLoaded] = useState<{ src: string; ok: boolean } | null>(null);
  const status = loaded?.src !== imageSrc ? 'loading' : loaded.ok ? 'ready' : 'failed';

  useEffect(() => {
    const image = new Image();
    // Uploaded logos come from Blob storage; without CORS the canvas could not be exported to Word.
    if (uploaded) image.crossOrigin = 'anonymous';
    image.onload = () => {
      const canvas = canvasRef.current;
      const context = canvas?.getContext('2d');
      if (!canvas || !context) return;
      if (uploaded) {
        const scale = Math.min(LOGO_WIDTH / image.naturalWidth, UPLOADED_LOGO_MAX_HEIGHT / image.naturalHeight);
        const width = Math.max(1, Math.round(image.naturalWidth * scale));
        const height = Math.max(1, Math.round(image.naturalHeight * scale));
        canvas.width = width * LOGO_PIXEL_RATIO;
        canvas.height = height * LOGO_PIXEL_RATIO;
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
      } else {
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, LOGO_CROP.x, LOGO_CROP.y, LOGO_CROP.width, LOGO_CROP.height, 0, 0, canvas.width, canvas.height);
      }
      setLoaded({ src: imageSrc, ok: true });
    };
    image.onerror = () => setLoaded({ src: imageSrc, ok: false });
    image.src = imageSrc;
  }, [uploaded, imageSrc]);

  const firmName = String(name || '').trim();
  if ((!uploaded && firmName) || (uploaded && status === 'failed')) {
    return (
      <div style={{ margin: '8px 0 28px', fontSize: '32px', fontWeight: 800, color: '#1F70C1', letterSpacing: '-0.02em' }}>
        {firmName || 'Corelytics'}
      </div>
    );
  }
  return (
    <div style={{ margin: '8px 0 28px' }} {...(status === 'loading' ? { 'data-report-loading': '' } : {})}>
      <canvas
        ref={canvasRef}
        data-word-natural-size=""
        role="img"
        aria-label={firmName || 'Corelytics'}
        width={LOGO_WIDTH * LOGO_PIXEL_RATIO}
        height={LOGO_HEIGHT * LOGO_PIXEL_RATIO}
        style={{ display: 'block', width: `${LOGO_WIDTH}px`, height: `${LOGO_HEIGHT}px` }}
      />
    </div>
  );
}
