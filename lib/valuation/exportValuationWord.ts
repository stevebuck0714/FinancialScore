import type { IBorderOptions, IRunOptions, ITableCellBorders, Paragraph, ParagraphChild, Table, TableCell, TableRow } from 'docx';

export type WordPageOrientation = 'portrait' | 'landscape';

type Docx = typeof import('docx');
type Block = Paragraph | Table | any;

const PX_PER_INCH = 96;
const TWIPS_PER_PX = 15;
const PAGE_MARGIN_INCHES = 0.6;
const CHART_PIXEL_RATIO = 2.5;
const MAX_CHART_HEIGHT_INCHES = 3.8;
const MAX_BOX_HEIGHT_PX = 700;
/** Paragraph style of the invisible section entries that the valuation report's table of contents lists. */
const TOC_ENTRY_STYLE_ID = 'ReportSectionEntry';
const TOC_ENTRY_STYLE_NAME = 'Report Section Entry';
const DROPPED_TAGS = new Set(['STYLE', 'SCRIPT', 'NOSCRIPT', 'BUTTON', 'TEMPLATE', 'LINK', 'META']);
const BLOCK_DISPLAYS = new Set(['block', 'flex', 'grid', 'table', 'list-item', 'flow-root', 'table-row-group', 'table-row']);
const SVG_STYLE_PROPS = [
  'fill',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-dasharray',
  'opacity',
  'font-size',
  'font-weight',
  'font-family',
  'text-anchor',
  'dominant-baseline',
] as const;

type Ctx = {
  D: Docx;
  /** Width available to the current block, in document pixels. */
  maxWidthPx: number;
  pageContentWidthPx: number;
  align?: 'left' | 'center' | 'right';
  /** Card styling applied to every paragraph inside a bordered/shaded container. */
  box?: { fill: string | null; border: { width: number; color: string } | null };
  inCell?: boolean;
  /** Smallest Word font size in half-points; wide schedules lower it so their columns fit. */
  minHalfPoints?: number;
  /** Full QoE report: section header boxes are dropped and only explicit headings feed the table of contents. */
  fullReport?: boolean;
  /** Inside a `data-word-keep="1"` element: every paragraph keeps with the next so the block stays on one page. */
  keepTogether?: boolean;
};

type Segment =
  | { kind: 'text'; text: string; style: IRunOptions }
  | { kind: 'break' }
  | { kind: 'tab' }
  | { kind: 'image'; run: ParagraphChild };

function contentWidthPx(orientation: WordPageOrientation): number {
  const pageWidthInches = orientation === 'landscape' ? 11 : 8.5;
  return Math.floor((pageWidthInches - PAGE_MARGIN_INCHES * 2) * PX_PER_INCH);
}

function twips(px: number): number {
  return Math.max(0, Math.round(px * TWIPS_PER_PX));
}

function px(value: string): number {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

/** Converts a computed CSS color to RRGGBB, blending alpha onto white. Returns null for transparent. */
function toHex(color: string): string | null {
  const m = color.match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const [r, g, b, a = '1'] = m[1].split(/[\s,/]+/).filter(Boolean);
  const alpha = Number.parseFloat(a);
  if (!Number.isFinite(alpha) || alpha < 0.05) return null;
  const blend = (c: string) => Math.round(Number.parseFloat(c) * alpha + 255 * (1 - alpha));
  return [blend(r), blend(g), blend(b)].map((c) => Math.max(0, Math.min(255, c)).toString(16).padStart(2, '0')).join('');
}

function backgroundHex(style: CSSStyleDeclaration): string | null {
  const hex = toHex(style.backgroundColor);
  return hex && hex.toLowerCase() !== 'ffffff' ? hex : null;
}

type Side = 'Top' | 'Right' | 'Bottom' | 'Left';
const SIDES: Side[] = ['Top', 'Right', 'Bottom', 'Left'];

function borderFor(style: CSSStyleDeclaration, side: Side): { width: number; color: string } | null {
  const width = px(style.getPropertyValue(`border-${side.toLowerCase()}-width`));
  const kind = style.getPropertyValue(`border-${side.toLowerCase()}-style`);
  const color = toHex(style.getPropertyValue(`border-${side.toLowerCase()}-color`));
  if (width < 0.5 || kind === 'none' || kind === 'hidden' || !color) return null;
  return { width, color };
}

function isVisible(el: Element): boolean {
  if (DROPPED_TAGS.has(el.tagName.toUpperCase())) return false;
  if (el.classList.contains('valuation-rich-print-hide')) return false;
  const style = window.getComputedStyle(el);
  return style.display !== 'none' && style.visibility !== 'hidden';
}

function isChartElement(el: Element): boolean {
  if (!(el instanceof SVGSVGElement || el instanceof HTMLCanvasElement)) return false;
  const rect = el.getBoundingClientRect();
  return rect.width >= 80 && rect.height >= 40;
}

/** Images such as logos marked `data-word-natural-size` keep their on-screen size and follow the surrounding text alignment instead of filling the page width. */
function isNaturalSize(el: Element): boolean {
  return el.hasAttribute('data-word-natural-size');
}

function containsChart(el: Element): boolean {
  if (isChartElement(el)) return true;
  return Array.from(el.querySelectorAll('svg, canvas')).some((c) => !c.parentElement?.closest('svg') && isChartElement(c));
}

function isBlockish(el: Element): boolean {
  if (el instanceof HTMLTableElement || isChartElement(el)) return true;
  if (el instanceof SVGElement) return false;
  return BLOCK_DISPLAYS.has(window.getComputedStyle(el).display);
}

function visibleChildren(el: Element): Element[] {
  return Array.from(el.children).filter(isVisible);
}

function hasBlockChildren(el: Element): boolean {
  return visibleChildren(el).some((child) => isBlockish(child) || hasBlockChildren(child));
}

function hasDirectText(el: Element): boolean {
  return Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent || '').trim().length > 0);
}

function isPageBreakBefore(el: Element): boolean {
  if (el.classList.contains('valuation-section-print-page')) return true;
  return (
    el.classList.contains('valuation-print-category') &&
    !!el.previousElementSibling?.classList.contains('valuation-print-category')
  );
}

function hasPageBreakInside(el: Element): boolean {
  return Array.from(el.querySelectorAll('.valuation-section-print-page, .valuation-print-category')).some(isPageBreakBefore);
}

function isBox(el: Element, style: CSSStyleDeclaration): boolean {
  if (el instanceof HTMLTableElement || el instanceof HTMLTableCellElement) return false;
  const hasBackground = !!backgroundHex(style);
  const fullBorder = SIDES.every((side) => !!borderFor(style, side));
  if (!hasBackground && !fullBorder) return false;
  if (el.getBoundingClientRect().height > MAX_BOX_HEIGHT_PX) return false;
  return !hasPageBreakInside(el);
}

/** Groups laid-out children into visual rows using vertical overlap. */
function groupIntoRows(children: Element[]): Element[][] {
  const rows: { top: number; bottom: number; items: Element[] }[] = [];
  for (const child of children) {
    const rect = child.getBoundingClientRect();
    const row = rows.find((r) => rect.top < r.bottom - 2 && rect.bottom > r.top + 2);
    if (row) {
      row.items.push(child);
      row.top = Math.min(row.top, rect.top);
      row.bottom = Math.max(row.bottom, rect.bottom);
    } else {
      rows.push({ top: rect.top, bottom: rect.bottom, items: [child] });
    }
  }
  return rows
    .sort((a, b) => a.top - b.top)
    .map((r) => r.items.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left));
}

function noBorders(D: Docx) {
  const none = { style: D.BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  return { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none };
}

function cellBorders(D: Docx, styles: CSSStyleDeclaration[]): ITableCellBorders {
  const result: Record<string, IBorderOptions> = {};
  for (const side of SIDES) {
    const found = styles.map((s) => borderFor(s, side)).find(Boolean);
    result[side.toLowerCase()] = found
      ? { style: D.BorderStyle.SINGLE, size: Math.max(2, Math.round(found.width * 6)), color: found.color }
      : { style: D.BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  }
  return result;
}

function alignmentFor(D: Docx, style: CSSStyleDeclaration, override?: Ctx['align']) {
  const align = override || style.textAlign;
  if (align === 'center') return D.AlignmentType.CENTER;
  if (align === 'right' || align === 'end') return D.AlignmentType.RIGHT;
  if (align === 'justify') return D.AlignmentType.JUSTIFIED;
  return D.AlignmentType.LEFT;
}

/** Printed report text is at least 12pt. */
const MIN_REPORT_HALF_POINTS = 24;
/** Tables with more columns than this (monthly schedules) keep their on-screen size so amounts do not wrap. */
const WIDE_TABLE_COLUMNS = 8;
const WIDE_TABLE_MIN_HALF_POINTS = 12;

/** Half-points for a CSS font size; 14px text is set at 11pt rather than 10.5pt. */
function wordFontSize(cssPx: number, minHalfPoints = MIN_REPORT_HALF_POINTS): number {
  const halfPoints = Math.round(cssPx * 1.5);
  return Math.max(minHalfPoints, halfPoints === 21 ? 22 : halfPoints);
}

function runStyle(D: Docx, style: CSSStyleDeclaration, minHalfPoints?: number): IRunOptions {
  const weight = Number.parseInt(style.fontWeight, 10);
  const color = toHex(style.color);
  const isInlineBadge = style.display === 'inline-block' || style.display === 'inline-flex';
  const badgeFill = isInlineBadge ? backgroundHex(style) : null;
  return {
    bold: Number.isFinite(weight) ? weight >= 600 : style.fontWeight === 'bold',
    italics: style.fontStyle === 'italic',
    underline: style.textDecorationLine.includes('underline') ? {} : undefined,
    color: color || undefined,
    size: wordFontSize(px(style.fontSize), minHalfPoints),
    shading: badgeFill ? { type: D.ShadingType.CLEAR, fill: badgeFill, color: 'auto' } : undefined,
  };
}

function inlineSvgStyles(original: SVGSVGElement, clone: SVGSVGElement): void {
  const originals = [original, ...Array.from(original.querySelectorAll('*'))];
  const clones = [clone, ...Array.from(clone.querySelectorAll('*'))];
  originals.forEach((orig, i) => {
    const target = clones[i] as SVGElement | undefined;
    if (!target) return;
    const computed = window.getComputedStyle(orig);
    for (const prop of SVG_STYLE_PROPS) {
      const value = computed.getPropertyValue(prop);
      if (value) target.style.setProperty(prop, value);
    }
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to rasterize chart'));
    img.src = src;
  });
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Charts get the full available width so their labels stay legible, capped by a max height. */
function chartSize(rect: { width: number; height: number }, ctx: Ctx): { width: number; height: number } {
  const aspect = rect.height / Math.max(1, rect.width);
  let width = Math.min(ctx.maxWidthPx, ctx.pageContentWidthPx);
  let height = width * aspect;
  const maxHeight = MAX_CHART_HEIGHT_INCHES * PX_PER_INCH;
  if (height > maxHeight) {
    height = maxHeight;
    width = height / aspect;
  }
  return { width: Math.round(width), height: Math.round(height) };
}

async function chartRun(el: SVGSVGElement | HTMLCanvasElement, ctx: Ctx): Promise<ParagraphChild | null> {
  const rect = el.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return null;
  const scale = Math.min(1, ctx.maxWidthPx / rect.width);
  let size = isNaturalSize(el) ? { width: Math.round(rect.width * scale), height: Math.round(rect.height * scale) } : chartSize(rect, ctx);
  let dataUrl: string;
  if (el instanceof HTMLCanvasElement) {
    dataUrl = el.toDataURL('image/png');
  } else {
    const clone = el.cloneNode(true) as SVGSVGElement;
    inlineSvgStyles(el, clone);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    // Axis labels often overflow the viewBox (overflow: visible); widen it so the raster keeps them.
    const base = el.viewBox?.baseVal;
    const vb = base && base.width > 0 && base.height > 0
      ? { x: base.x, y: base.y, w: base.width, h: base.height }
      : { x: 0, y: 0, w: rect.width, h: rect.height };
    let view = vb;
    try {
      const bbox = el.getBBox();
      const x0 = Math.min(vb.x, bbox.x);
      const y0 = Math.min(vb.y, bbox.y);
      const x1 = Math.max(vb.x + vb.w, bbox.x + bbox.width);
      const y1 = Math.max(vb.y + vb.h, bbox.y + bbox.height);
      view = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    } catch {
      // getBBox throws for SVGs that are not rendered; keep the original view.
    }
    clone.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${view.h}`);
    size = chartSize({ width: rect.width * (view.w / vb.w), height: rect.height * (view.h / vb.h) }, ctx);
    clone.setAttribute('width', String(size.width * CHART_PIXEL_RATIO));
    clone.setAttribute('height', String(size.height * CHART_PIXEL_RATIO));
    clone.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    clone.style.width = '';
    clone.style.height = '';
    clone.style.maxWidth = 'none';
    clone.style.maxHeight = 'none';
    const markup = new XMLSerializer().serializeToString(clone);
    const img = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(size.width * CHART_PIXEL_RATIO);
    canvas.height = Math.round(size.height * CHART_PIXEL_RATIO);
    const c2d = canvas.getContext('2d');
    if (!c2d) return null;
    c2d.fillStyle = '#ffffff';
    c2d.fillRect(0, 0, canvas.width, canvas.height);
    c2d.drawImage(img, 0, 0, canvas.width, canvas.height);
    dataUrl = canvas.toDataURL('image/png');
  }
  return new ctx.D.ImageRun({ data: dataUrlToBytes(dataUrl), transformation: size });
}

async function collectSegments(node: Node, ctx: Ctx, out: Segment[]): Promise<void> {
  if (node.nodeType === Node.TEXT_NODE) {
    const parent = node.parentElement;
    if (!parent) return;
    const style = window.getComputedStyle(parent);
    const raw = node.textContent || '';
    const preserve = /^pre/.test(style.whiteSpace) || style.whiteSpace === 'break-spaces';
    // `data-word-pt` sets an exact Word point size, independent of the on-screen font size.
    const wordPt = Number(parent.closest('[data-word-pt]')?.getAttribute('data-word-pt'));
    const style0 = Number.isFinite(wordPt) && wordPt > 0 ? { ...runStyle(ctx.D, style, ctx.minHalfPoints), size: Math.round(wordPt * 2) } : runStyle(ctx.D, style, ctx.minHalfPoints);
    if (preserve) {
      raw.split('\n').forEach((line, i) => {
        if (i > 0) out.push({ kind: 'break' });
        if (line) out.push({ kind: 'text', text: line, style: style0 });
      });
    } else {
      const text = raw.replace(/\s+/g, ' ');
      if (text) out.push({ kind: 'text', text, style: style0 });
    }
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const el = node as Element;
  if (!isVisible(el)) return;
  if (el.tagName === 'BR') {
    out.push({ kind: 'break' });
    return;
  }
  if (el instanceof SVGSVGElement || el instanceof HTMLCanvasElement) {
    if (!isChartElement(el)) return;
    const run = await chartRun(el, ctx);
    if (run) out.push({ kind: 'image', run });
    return;
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    if (el instanceof HTMLInputElement && ['checkbox', 'radio', 'hidden'].includes(el.type)) return;
    const value = el instanceof HTMLSelectElement ? el.selectedOptions[0]?.textContent || el.value : el.value;
    if (value) out.push({ kind: 'text', text: value, style: runStyle(ctx.D, window.getComputedStyle(el), ctx.minHalfPoints) });
    return;
  }
  const style = window.getComputedStyle(el);
  const isInlineBlock = style.display === 'inline-block' || style.display === 'inline-flex';
  const hasBadge = isInlineBlock && !!backgroundHex(style);
  if (hasBadge) out.push({ kind: 'text', text: ' ', style: runStyle(ctx.D, style, ctx.minHalfPoints) });
  for (const child of Array.from(el.childNodes)) await collectSegments(child, ctx, out);
  if (hasBadge) out.push({ kind: 'text', text: ' ', style: runStyle(ctx.D, style, ctx.minHalfPoints) });
}

function isBlankText(seg: Segment): boolean {
  return seg.kind === 'break' || seg.kind === 'tab' || (seg.kind === 'text' && !seg.text.trim());
}

function trimSegments(segments: Segment[]): Segment[] {
  const trimmed = [...segments];
  while (trimmed.length && isBlankText(trimmed[0])) trimmed.shift();
  while (trimmed.length && isBlankText(trimmed[trimmed.length - 1])) trimmed.pop();
  return trimmed;
}

/** Large, all-bold, short text lines become Word headings so they use styles, keep-with-next, and the Navigation Pane. */
function headingLevel(segments: Segment[], ctx: Ctx): 1 | 2 | null {
  if (ctx.box || ctx.inCell || ctx.fullReport) return null;
  const texts = segments.filter((s): s is Extract<Segment, { kind: 'text' }> => s.kind === 'text' && !!s.text.trim());
  if (!texts.length || segments.some((s) => s.kind === 'image')) return null;
  const text = texts.map((s) => s.text).join('').trim();
  if (text.length > 100 || !/[A-Za-z]/.test(text) || /^[$€£(+\-\d]/.test(text)) return null;
  if (!texts.every((s) => s.style.bold)) return null;
  const size = Math.max(...texts.map((s) => Number(s.style.size) || 0));
  if (size >= 27) return 1;
  if (size >= 23) return 2;
  return null;
}

function segmentsToRuns(D: Docx, segments: Segment[], plain = false): ParagraphChild[] {
  const trimmed = trimSegments(segments);
  const runs: ParagraphChild[] = [];
  let previousEndsWithSpace = true;
  trimmed.forEach((seg, i) => {
    if (seg.kind === 'image') {
      runs.push(seg.run);
      previousEndsWithSpace = true;
      return;
    }
    if (seg.kind === 'break' || seg.kind === 'tab') {
      runs.push(seg.kind === 'break' ? new D.TextRun({ text: '', break: 1 }) : new D.TextRun({ children: [new D.Tab()] }));
      previousEndsWithSpace = true;
      return;
    }
    let text = seg.text;
    if (previousEndsWithSpace) text = text.replace(/^ +/, '');
    if (i === 0) text = text.trimStart();
    if (i === trimmed.length - 1) text = text.trimEnd();
    if (!text) return;
    previousEndsWithSpace = text.endsWith(' ');
    runs.push(new D.TextRun(plain ? { text, italics: seg.style.italics } : { ...seg.style, text }));
  });
  return runs;
}

function boxFormatting(ctx: Ctx) {
  const { D, box } = ctx;
  if (!box) return {};
  const side = box.border
    ? { style: D.BorderStyle.SINGLE, size: Math.max(4, Math.round(box.border.width * 6)), color: box.border.color, space: 4 }
    : box.fill
      ? { style: D.BorderStyle.SINGLE, size: 4, color: box.fill, space: 4 }
      : undefined;
  return {
    shading: box.fill ? { type: D.ShadingType.CLEAR, fill: box.fill, color: 'auto' } : undefined,
    border: side ? { top: side, bottom: side, left: side, right: side } : undefined,
    indent: { left: 80, right: 80 },
  };
}

function paragraphFromSegments(segments: Segment[], el: Element | null, ctx: Ctx, tabStopPx?: number): Paragraph | null {
  const { D } = ctx;
  const level = headingLevel(segments, ctx);
  const runs = segmentsToRuns(D, segments, level !== null);
  if (!runs.length) return null;
  const style = el ? window.getComputedStyle(el) : null;
  const alignment = style ? alignmentFor(D, style, ctx.align) : ctx.align === 'right' ? D.AlignmentType.RIGHT : undefined;
  if (level !== null) {
    return new D.Paragraph({
      children: runs,
      heading: level === 1 ? D.HeadingLevel.HEADING_1 : D.HeadingLevel.HEADING_2,
      alignment,
      keepNext: ctx.keepTogether || undefined,
    });
  }
  const bottomBorder = style && !SIDES.slice(0, 3).some((s) => borderFor(style, s)) ? borderFor(style, 'Bottom') : null;
  const isListItem = el?.tagName === 'LI' || style?.display === 'list-item';
  const boxed = boxFormatting(ctx);
  const titlesChart = !!el?.nextElementSibling && containsChart(el.nextElementSibling);
  // A table cell's padding is already its Word cell margin.
  const isTableCell = el?.tagName === 'TD' || el?.tagName === 'TH';
  return new D.Paragraph({
    children: runs,
    alignment,
    keepNext: titlesChart || ctx.keepTogether || undefined,
    spacing: {
      before: style && !isTableCell ? twips(Math.min(px(style.marginTop), 16)) : 0,
      after: isTableCell ? 0 : style ? twips(Math.max(4, Math.min(px(style.marginBottom) + px(style.paddingBottom), 16))) : 60,
    },
    bullet: isListItem ? { level: 0 } : undefined,
    tabStops: tabStopPx ? [{ type: D.TabStopType.RIGHT, position: twips(tabStopPx) }] : undefined,
    ...boxed,
    border:
      boxed.border ||
      (bottomBorder
        ? { bottom: { style: D.BorderStyle.SINGLE, size: Math.max(2, Math.round(bottomBorder.width * 6)), color: bottomBorder.color, space: 2 } }
        : undefined),
  });
}

function spacer(D: Docx, keepNext?: boolean): Paragraph {
  return new D.Paragraph({ keepNext: keepNext || undefined, spacing: { before: 0, after: 80 }, children: [new D.TextRun({ text: '', size: 8 })] });
}

function pageBreak(D: Docx): Paragraph {
  return new D.Paragraph({ children: [new D.PageBreak()] });
}

/** Word requires each table cell to end with a paragraph. */
function cellChildren(D: Docx, blocks: Block[]): Block[] {
  if (blocks.length === 0) return [new D.Paragraph({ children: [] })];
  if (blocks[blocks.length - 1] instanceof D.Table) return [...blocks, new D.Paragraph({ spacing: { after: 0 }, children: [] })];
  return blocks;
}

async function layoutTable(el: Element, rows: Element[][], style: CSSStyleDeclaration, ctx: Ctx): Promise<Block[]> {
  const { D } = ctx;
  const containerWidth = el.getBoundingClientRect().width || 1;
  const columnCount = Math.max(...rows.map((r) => r.length));
  const totalTwips = twips(ctx.maxWidthPx);
  const widestRow = rows.find((r) => r.length === columnCount) || rows[0];
  const rawWidths = widestRow.map((c) => Math.max(1, c.getBoundingClientRect().width));
  const rawTotal = rawWidths.reduce((a, b) => a + b, 0);
  const columnPcts = rawWidths.map((w) => (w / rawTotal) * 100);
  const alignLastRight = style.justifyContent === 'space-between';

  const tableRows: TableRow[] = [];
  for (const row of rows) {
    const cells: TableCell[] = [];
    for (let i = 0; i < row.length; i += 1) {
      const span = i === row.length - 1 && row.length < columnCount ? columnCount - row.length + 1 : 1;
      const cellPct = columnPcts.slice(i, i + span).reduce((a, b) => a + b, 0);
      const cellStyle = window.getComputedStyle(row[i]);
      const cellIsCard = isBox(row[i], cellStyle);
      const fill = cellIsCard ? backgroundHex(cellStyle) : null;
      const cellCtx: Ctx = {
        ...ctx,
        maxWidthPx: Math.max(60, (row[i].getBoundingClientRect().width / containerWidth) * ctx.maxWidthPx - 12),
        align: alignLastRight && row.length > 1 && i === row.length - 1 ? 'right' : undefined,
        inCell: true,
        box: undefined,
      };
      cells.push(
        new D.TableCell({
          children: cellChildren(D, cellIsCard ? await walkChildren(row[i], cellCtx) : await walkElement(row[i], cellCtx)),
          columnSpan: span > 1 ? span : undefined,
          width: { size: Math.round(cellPct), type: D.WidthType.PERCENTAGE },
          shading: fill ? { type: D.ShadingType.CLEAR, fill, color: 'auto' } : undefined,
          borders: cellIsCard ? cellBorders(D, [cellStyle]) : undefined,
          margins: { top: cellIsCard ? 60 : 0, bottom: cellIsCard ? 60 : 0, left: 80, right: 80 },
          verticalAlign: D.VerticalAlign.TOP,
        })
      );
    }
    const rowHeight = Math.max(...row.map((c) => c.getBoundingClientRect().height));
    tableRows.push(new D.TableRow({ children: cells, cantSplit: ctx.keepTogether || rowHeight < 3 * PX_PER_INCH || undefined }));
  }
  return [
    new D.Table({
      rows: tableRows,
      width: { size: 100, type: D.WidthType.PERCENTAGE },
      columnWidths: columnPcts.map((p) => Math.round((p / 100) * totalTwips)),
      borders: noBorders(D),
      layout: D.TableLayoutType.AUTOFIT,
    }),
    spacer(D, ctx.keepTogether),
  ];
}

/** A two-item flex row (label on the left, value on the right) becomes one line with a right tab stop. */
async function labelValueParagraph(el: Element, left: Element, right: Element, ctx: Ctx): Promise<Paragraph | null> {
  const segments: Segment[] = [];
  for (const child of Array.from(left.childNodes)) await collectSegments(child, ctx, segments);
  segments.push({ kind: 'tab' });
  for (const child of Array.from(right.childNodes)) await collectSegments(child, ctx, segments);
  const leftText = segments.some((s) => s.kind === 'text' && s.text.trim());
  if (!leftText) return null;
  return paragraphFromSegments(segments, el, { ...ctx, align: undefined }, ctx.maxWidthPx - (ctx.box ? 12 : 0));
}

async function htmlTable(table: HTMLTableElement, ctx: Ctx): Promise<Block[]> {
  const { D } = ctx;
  const htmlRows = Array.from(table.rows).filter(isVisible);
  if (!htmlRows.length) return [];
  const columnCount = Math.max(
    ...htmlRows.map((r) => Array.from(r.cells).filter(isVisible).reduce((sum, c) => sum + (c.colSpan || 1), 0))
  );
  const parentWidth = table.parentElement?.getBoundingClientRect().width || 0;
  const widthRatio = parentWidth > 0 ? Math.min(1, table.getBoundingClientRect().width / parentWidth) : 1;
  const totalTwips = twips(ctx.maxWidthPx * Math.max(0.5, widthRatio));
  const measureRow =
    htmlRows.find((r) => Array.from(r.cells).filter(isVisible).length === columnCount) || htmlRows[0];
  const rawWidths = Array.from(measureRow.cells)
    .filter(isVisible)
    .flatMap((c) => Array.from({ length: c.colSpan || 1 }, () => Math.max(1, c.getBoundingClientRect().width / (c.colSpan || 1))));
  while (rawWidths.length < columnCount) rawWidths.push(rawWidths[rawWidths.length - 1] || 1);
  const rawTotal = rawWidths.reduce((a, b) => a + b, 0);
  const columnWidths = rawWidths.map((w) => Math.round((w / rawTotal) * totalTwips));
  const pxPerTwip = ctx.maxWidthPx / twips(ctx.maxWidthPx);

  const rows: TableRow[] = [];
  for (const [rowIndex, tr] of htmlRows.entries()) {
    const rowCtx: Ctx = rowIndex === htmlRows.length - 1 ? { ...ctx, keepTogether: false } : ctx;
    const trStyle = window.getComputedStyle(tr);
    const section = tr.parentElement;
    const sectionStyle = section && section !== table ? window.getComputedStyle(section) : null;
    const isHeader = section?.tagName === 'THEAD';
    const cells: TableCell[] = [];
    let colIndex = 0;
    for (const td of Array.from(tr.cells).filter(isVisible)) {
      const tdStyle = window.getComputedStyle(td);
      const span = td.colSpan || 1;
      const widthTwips = columnWidths.slice(colIndex, colIndex + span).reduce((a, b) => a + b, 0);
      colIndex += span;
      const fill = backgroundHex(tdStyle) || backgroundHex(trStyle) || (sectionStyle ? backgroundHex(sectionStyle) : null);
      const cellCtx: Ctx = {
        ...rowCtx,
        maxWidthPx: Math.max(40, widthTwips * pxPerTwip - 12),
        align: undefined,
        inCell: true,
        box: undefined,
        minHalfPoints: columnCount > WIDE_TABLE_COLUMNS ? WIDE_TABLE_MIN_HALF_POINTS : rowCtx.minHalfPoints,
      };
      const pad = (side: string) => twips(Math.min(px(tdStyle.getPropertyValue(`padding-${side}`)), 8));
      cells.push(
        new D.TableCell({
          children: cellChildren(D, await walkElement(td, cellCtx)),
          columnSpan: span > 1 ? span : undefined,
          rowSpan: td.rowSpan > 1 ? td.rowSpan : undefined,
          width: { size: widthTwips, type: D.WidthType.DXA },
          shading: fill ? { type: D.ShadingType.CLEAR, fill, color: 'auto' } : undefined,
          borders: cellBorders(D, [tdStyle, trStyle]),
          margins: { top: pad('top'), bottom: pad('bottom'), left: pad('left'), right: pad('right') },
          verticalAlign: D.VerticalAlign.CENTER,
        })
      );
    }
    rows.push(new D.TableRow({ children: cells, tableHeader: isHeader, cantSplit: true }));
  }
  return [
    new D.Table({
      rows,
      width: { size: Math.round(Math.max(0.5, widthRatio) * 100), type: D.WidthType.PERCENTAGE },
      columnWidths,
      borders: noBorders(D),
      layout: D.TableLayoutType.AUTOFIT,
    }),
    spacer(D),
  ];
}

/** Converts an element's children, grouping runs of inline content into paragraphs. */
async function walkChildren(el: Element, ctx: Ctx): Promise<Block[]> {
  const blocks: Block[] = [];
  let pending: Segment[] = [];
  const flush = () => {
    const paragraph = paragraphFromSegments(pending, el, ctx);
    if (paragraph) blocks.push(paragraph);
    pending = [];
  };
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      const childEl = child as Element;
      if (!isVisible(childEl)) continue;
      if (isBlockish(childEl) || hasBlockChildren(childEl)) {
        flush();
        blocks.push(...(await walkElement(childEl, ctx)));
        continue;
      }
    }
    await collectSegments(child, ctx, pending);
  }
  flush();
  return blocks;
}

/** The "report title / section / Prepared for … Generated" box each section preview starts with. */
function isSectionReportHeader(el: Element): boolean {
  const last = el.lastElementChild;
  return el.children.length >= 2 && !!last && /^\s*Prepared for:/.test(last.textContent || '') && /Generated:/.test(last.textContent || '');
}

async function walkElement(el: Element, parentCtx: Ctx): Promise<Block[]> {
  const ctx: Ctx = el.getAttribute('data-word-keep') === '1' ? { ...parentCtx, keepTogether: true } : parentCtx;
  const { D } = ctx;
  if (!isVisible(el)) return [];
  if (ctx.fullReport && isSectionReportHeader(el)) return [];
  const explicitHeading = el.getAttribute('data-word-heading');
  if (ctx.fullReport && explicitHeading) {
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    return text ? [new D.Paragraph({ text, heading: explicitHeading === '1' ? D.HeadingLevel.HEADING_1 : D.HeadingLevel.HEADING_2 })] : [];
  }
  const out: Block[] = [];
  if (isPageBreakBefore(el)) out.push(pageBreak(D));

  if (isChartElement(el)) {
    const run = await chartRun(el as SVGSVGElement | HTMLCanvasElement, ctx);
    if (run) {
      out.push(
        new D.Paragraph({
          alignment: isNaturalSize(el) ? alignmentFor(D, getComputedStyle(el)) : D.AlignmentType.CENTER,
          spacing: { before: 60, after: 120 },
          ...boxFormatting(ctx),
          children: [run],
        })
      );
    }
    return out;
  }
  if (el instanceof SVGElement) return out;
  if (el instanceof HTMLTableElement) {
    out.push(...(await htmlTable(el, { ...ctx, box: undefined })));
    return out;
  }

  const style = window.getComputedStyle(el);
  const box = isBox(el, style);
  const innerCtx: Ctx = box
    ? {
        ...ctx,
        maxWidthPx: Math.max(60, ctx.maxWidthPx - 16),
        box: { fill: backgroundHex(style), border: SIDES.map((side) => borderFor(style, side)).find(Boolean) || null },
      }
    : ctx;
  let blocks: Block[];

  if (!hasBlockChildren(el)) {
    const segments: Segment[] = [];
    for (const child of Array.from(el.childNodes)) await collectSegments(child, innerCtx, segments);
    const paragraph = paragraphFromSegments(segments, el, innerCtx);
    blocks = paragraph ? [paragraph] : [];
  } else {
    const children = visibleChildren(el);
    const isRowLayout = /(^|-)(grid|flex)$/.test(style.display) && !style.flexDirection.startsWith('column');
    const rows = isRowLayout && children.length > 1 && !hasDirectText(el) ? groupIntoRows(children) : null;
    const isLabelValueRow =
      !!rows &&
      rows.length === 1 &&
      rows[0].length === 2 &&
      style.display.endsWith('flex') &&
      rows[0].every((child) => !hasBlockChildren(child) && !containsChart(child));
    if (rows && isLabelValueRow) {
      const paragraph = await labelValueParagraph(el, rows[0][0], rows[0][1], innerCtx);
      blocks = paragraph ? [paragraph] : [];
    } else if (rows && rows.some((r) => r.length > 1)) {
      blocks = children.some(containsChart) && el.getAttribute('data-word-columns') !== '1'
        ? (await Promise.all(children.map((child) => walkElement(child, innerCtx)))).flat()
        : await layoutTable(el, rows, style, { ...innerCtx, box: undefined });
    } else {
      blocks = await walkChildren(el, innerCtx);
    }
  }

  out.push(...blocks);
  if (box && blocks.length) out.push(spacer(D));
  return out;
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** One converted report section; each becomes its own Word section starting on a new page. */
export type WordSection = {
  blocks: Block[];
  orientation: WordPageOrientation;
  /** Leaves the branded page header off this section's pages. */
  hideHeader?: boolean;
  /** Printed before the page number in the branded footer, e.g. "B" for pages B1, B2, … */
  pageNumberPrefix?: string;
  /** Starts this section's page numbering again at 1. */
  restartPageNumbering?: boolean;
};

/** Word bookmark names allow letters, digits and underscores, starting with a letter. */
export function wordBookmarkName(id: string): string {
  return `s_${id.replace(/[^A-Za-z0-9_]/g, '_')}`.slice(0, 40);
}

/**
 * A report part's title, e.g. "Section A. Executive Overview", with an optional opening paragraph. The title is
 * bookmarked so a table of contents can cite its page.
 */
export async function createReportPartHeading(title: string, options: { bookmark?: string; intro?: string } = {}): Promise<Paragraph[]> {
  const D = await import('docx');
  const text = new D.TextRun({ text: title, size: 36, bold: true, color: '0F172A' });
  return [
    new D.Paragraph({
      heading: D.HeadingLevel.HEADING_1,
      keepNext: true,
      spacing: { before: 0, after: 200 },
      children: [options.bookmark ? new D.Bookmark({ id: options.bookmark, children: [text] }) : text],
    }),
    ...(options.intro ? [new D.Paragraph({ spacing: { after: 200 }, children: [new D.TextRun({ text: options.intro, size: 24, color: '1E293B' })] })] : []),
  ];
}

/** An empty paragraph that pushes the content after it down the page, e.g. on a cover page. */
export async function createVerticalSpace(twipsBefore: number): Promise<Paragraph> {
  const D = await import('docx');
  return new D.Paragraph({ spacing: { before: twipsBefore, after: 0 }, children: [] });
}

export type PrefixedContentsEntry = { text: string; bookmark: string; pagePrefix: string; level: 1 | 2 };

/**
 * A table of contents whose page numbers carry their part's prefix, e.g. "B3". Word's built-in table of contents
 * cannot add a prefix, so each entry is a link plus a page reference to its heading's bookmark; Word fills in the
 * numbers when fields update.
 */
export async function createPrefixedTableOfContents(entries: PrefixedContentsEntry[]): Promise<Paragraph[]> {
  const D = await import('docx');
  const rightTab = Math.round((8.5 - 2 * PAGE_MARGIN_INCHES) * 1440);
  return [
    new D.Paragraph({ keepNext: true, keepLines: true, spacing: { before: 240, after: 200 }, children: [new D.TextRun({ text: 'Table of Contents', bold: true, size: 30, color: '0F172A' })] }),
    ...entries.map(
      (entry) =>
        new D.Paragraph({
          tabStops: [{ type: D.TabStopType.RIGHT, position: rightTab, leader: D.LeaderType.DOT }],
          indent: entry.level === 2 ? { left: 360 } : undefined,
          spacing: { before: entry.level === 1 ? 160 : 40, after: 40 },
          children: [
            new D.InternalHyperlink({ anchor: entry.bookmark, children: [new D.TextRun({ text: entry.text, bold: entry.level === 1 })] }),
            new D.TextRun({ children: [new D.Tab(), entry.pagePrefix], bold: entry.level === 1 }),
            new D.PageReference(entry.bookmark),
          ],
        }),
    ),
  ];
}

export type QoeReportCover = {
  reportDate: string;
  preparedFor: string;
  subjectBusiness: string;
  proposedBorrower: string;
  engagementLetterDate: string;
  sbaLoanNumber: string;
  sellerDocumentsReceived: string;
  periodsUnderReview: string;
  transactionType: string;
  businessPurchasePrice: string;
  preparedUnder: string;
  modulesEngaged: string;
  engagementPartner: string;
  title?: string;
  footnote?: string;
  /** Leaves out the "Corelytics" wordmark above the title. */
  hideWordmark?: boolean;
  /** Cover details run on from the content before them instead of opening a new page with a large top gap. */
  inline?: boolean;
  /** Lists only section titles in the table of contents, not tables, figures and discussions. */
  tocSectionsOnly?: boolean;
};

function coverValue(value: string): string {
  return value.trim() || '—';
}

/** Cover and Word-native table of contents for a complete QoE report. */
export async function createQoeReportFrontMatter(cover: QoeReportCover): Promise<WordSection[]> {
  const D = await import('docx');
  const coverRow = (label: string, value: string) =>
    new D.TableRow({
      children: [
        new D.TableCell({
          width: { size: 34, type: D.WidthType.PERCENTAGE },
          shading: { fill: 'EAF2FB' },
          margins: { top: 100, bottom: 100, left: 120, right: 120 },
          children: [new D.Paragraph({ children: [new D.TextRun({ text: label, bold: true, size: 24, color: '1E3A5F' })] })],
        }),
        new D.TableCell({
          width: { size: 66, type: D.WidthType.PERCENTAGE },
          margins: { top: 100, bottom: 100, left: 120, right: 120 },
          children: [new D.Paragraph({ children: [new D.TextRun({ text: coverValue(value), size: 24, color: '1E293B' })] })],
        }),
      ],
    });
  const table = new D.Table({
    width: { size: 100, type: D.WidthType.PERCENTAGE },
    rows: [
      coverRow('Report date', cover.reportDate),
      coverRow('Engagement letter date', cover.engagementLetterDate),
      coverRow('SBA loan number', cover.sbaLoanNumber),
      coverRow('Complete seller documents received', cover.sellerDocumentsReceived),
      coverRow('Periods under review', cover.periodsUnderReview),
      coverRow('Transaction type', cover.transactionType),
      coverRow('Business purchase price', cover.businessPurchasePrice),
      coverRow('Prepared under', cover.preparedUnder),
      coverRow('Modules engaged', cover.modulesEngaged),
      coverRow('Engagement partner', cover.engagementPartner),
    ],
  });

  const tocBlocks = [
    new D.Paragraph({ keepNext: true, keepLines: true, spacing: { after: 260 }, children: [new D.TextRun({ text: 'Table of Contents', bold: true, size: 30, color: '0F172A' })] }),
    new D.TableOfContents('Quality of Earnings Report', {
      hyperlink: true,
      headingStyleRange: cover.tocSectionsOnly ? '1-1' : '1-2',
      rightTabStop: 9000,
    }),
  ];
  const titleSpacingBefore = cover.inline ? 480 : cover.hideWordmark ? 1800 : 0;
  const coverBlocks = [
    ...(cover.hideWordmark
      ? []
      : [new D.Paragraph({ alignment: D.AlignmentType.LEFT, spacing: { before: 1800, after: 160 }, children: [new D.TextRun({ text: 'Corelytics', bold: true, size: 53, color: '1F70C1' })] })]),
    new D.Paragraph({ alignment: D.AlignmentType.LEFT, keepNext: true, spacing: { before: titleSpacingBefore, after: 440 }, children: [new D.TextRun({ text: cover.title || 'Quality of Earnings Report with Cash Proof', bold: true, size: 28, color: '0F172A' })] }),
    new D.Paragraph({ keepNext: true, spacing: { after: 100 }, children: [new D.TextRun({ text: 'Prepared for: ', bold: true, size: 24 }), new D.TextRun({ text: coverValue(cover.preparedFor), size: 24 })] }),
    new D.Paragraph({ keepNext: true, spacing: { after: 100 }, children: [new D.TextRun({ text: 'Subject business: ', bold: true, size: 24 }), new D.TextRun({ text: coverValue(cover.subjectBusiness), size: 24 })] }),
    new D.Paragraph({ keepNext: true, spacing: { after: 340 }, children: [new D.TextRun({ text: 'Proposed borrower: ', bold: true, size: 24 }), new D.TextRun({ text: coverValue(cover.proposedBorrower), size: 24 })] }),
    table,
    new D.Paragraph({ spacing: { before: 280 }, children: [new D.TextRun({ text: cover.footnote || 'All amounts are in U.S. dollars. Schedules in this report are presented to the nearest thousand dollars.', italics: true, size: 24, color: '475569' })] }),
  ];

  return [
    { orientation: 'portrait', blocks: coverBlocks },
    { orientation: 'portrait', blocks: tocBlocks },
  ];
}

/** Cover and Word-native table of contents for a report other than the QoE report. */
export async function createReportFrontMatter(cover: {
  title: string;
  subject: string;
  draft: boolean;
  rows: Array<[string, string]>;
  footnote?: string;
}): Promise<WordSection[]> {
  const D = await import('docx');
  const coverRow = (label: string, value: string) =>
    new D.TableRow({
      children: [
        new D.TableCell({
          width: { size: 34, type: D.WidthType.PERCENTAGE },
          shading: { fill: 'EAF2FB' },
          margins: { top: 100, bottom: 100, left: 120, right: 120 },
          children: [new D.Paragraph({ children: [new D.TextRun({ text: label, bold: true, size: 24, color: '1E3A5F' })] })],
        }),
        new D.TableCell({
          width: { size: 66, type: D.WidthType.PERCENTAGE },
          margins: { top: 100, bottom: 100, left: 120, right: 120 },
          children: [new D.Paragraph({ children: [new D.TextRun({ text: coverValue(value), size: 24, color: '1E293B' })] })],
        }),
      ],
    });
  return [
    {
      orientation: 'portrait',
      blocks: [
        new D.Paragraph({ spacing: { before: 1800, after: 160 }, children: [new D.TextRun({ text: 'Corelytics', bold: true, size: 53, color: '1F70C1' })] }),
        new D.Paragraph({ spacing: { after: 120 }, children: [new D.TextRun({ text: cover.title, bold: true, size: 28, color: '0F172A' })] }),
        new D.Paragraph({ spacing: { after: cover.draft ? 120 : 440 }, children: [new D.TextRun({ text: coverValue(cover.subject), size: 24, color: '334155' })] }),
        ...(cover.draft
          ? [new D.Paragraph({ spacing: { after: 320 }, children: [new D.TextRun({ text: 'DRAFT — NOT FOR RELIANCE', bold: true, size: 24, color: 'B91C1C' })] })]
          : []),
        new D.Table({ width: { size: 100, type: D.WidthType.PERCENTAGE }, rows: cover.rows.map(([label, value]) => coverRow(label, value)) }),
        ...(cover.footnote
          ? [new D.Paragraph({ spacing: { before: 280 }, children: [new D.TextRun({ text: cover.footnote, italics: true, size: 24, color: '475569' })] })]
          : []),
      ],
    },
    {
      orientation: 'portrait',
      blocks: [
        new D.Paragraph({ keepNext: true, keepLines: true, spacing: { after: 260 }, children: [new D.TextRun({ text: 'Table of Contents', bold: true, size: 30, color: '0F172A' })] }),
        new D.TableOfContents(cover.title, { hyperlink: true, headingStyleRange: '1-2' }),
      ],
    },
  ];
}

export type ReportLogoImage = { data: Uint8Array; width: number; height: number };

/**
 * Loads a logo as PNG bytes scaled to fit within `maxWidth` × `maxHeight` pixels, optionally cropped
 * to `crop` in source pixels. Resolves null when the image cannot be loaded or read (for example, no CORS).
 */
export async function loadReportLogoImage(
  src: string,
  options: { maxWidth?: number; maxHeight?: number; crop?: { x: number; y: number; width: number; height: number } } = {},
): Promise<ReportLogoImage | null> {
  const { maxWidth = 300, maxHeight = 100, crop } = options;
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`Unable to load logo ${src}`));
      img.src = src;
    });
    const source = crop ?? { x: 0, y: 0, width: image.naturalWidth, height: image.naturalHeight };
    const scale = Math.min(maxWidth / source.width, maxHeight / source.height);
    const width = Math.max(1, Math.round(source.width * scale));
    const height = Math.max(1, Math.round(source.height * scale));
    const pixelRatio = 3;
    const canvas = document.createElement('canvas');
    canvas.width = width * pixelRatio;
    canvas.height = height * pixelRatio;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(image, source.x, source.y, source.width, source.height, 0, 0, canvas.width, canvas.height);
    return { data: dataUrlToBytes(canvas.toDataURL('image/png')), width, height };
  } catch {
    return null;
  }
}

/** Cover page for a valuation report, branded with the preparing firm's logo or name. */
export async function createValuationReportCover(cover: {
  brandName: string;
  logo: ReportLogoImage | null;
  title: string;
  subject: string;
  rows: Array<[string, string]>;
  footnote?: string;
}): Promise<WordSection> {
  const D = await import('docx');
  const coverRow = (label: string, value: string) =>
    new D.TableRow({
      children: [
        new D.TableCell({
          width: { size: 34, type: D.WidthType.PERCENTAGE },
          shading: { fill: 'EAF2FB' },
          margins: { top: 100, bottom: 100, left: 120, right: 120 },
          children: [new D.Paragraph({ children: [new D.TextRun({ text: label, bold: true, size: 24, color: '1E3A5F' })] })],
        }),
        new D.TableCell({
          width: { size: 66, type: D.WidthType.PERCENTAGE },
          margins: { top: 100, bottom: 100, left: 120, right: 120 },
          children: [new D.Paragraph({ children: [new D.TextRun({ text: coverValue(value), size: 24, color: '1E293B' })] })],
        }),
      ],
    });
  return {
    orientation: 'portrait',
    hideHeader: true,
    blocks: [
      new D.Paragraph({
        spacing: { before: 1800, after: 240 },
        children: [
          cover.logo
            ? new D.ImageRun({ data: cover.logo.data, transformation: { width: cover.logo.width, height: cover.logo.height } })
            : new D.TextRun({ text: cover.brandName, bold: true, size: 53, color: '1F70C1' }),
        ],
      }),
      new D.Paragraph({ spacing: { after: 120 }, children: [new D.TextRun({ text: cover.title, bold: true, size: 28, color: '0F172A' })] }),
      new D.Paragraph({ spacing: { after: 440 }, children: [new D.TextRun({ text: coverValue(cover.subject), size: 24, color: '334155' })] }),
      new D.Table({ width: { size: 100, type: D.WidthType.PERCENTAGE }, rows: cover.rows.map(([label, value]) => coverRow(label, value)) }),
      ...(cover.footnote
        ? [new D.Paragraph({ spacing: { before: 280 }, children: [new D.TextRun({ text: cover.footnote, italics: true, size: 24, color: '475569' })] })]
        : []),
    ],
  };
}

type WordDocumentOptions = {
  title: string;
  qoeBranding?: boolean;
  creator?: string;
  updateFieldsOnOpen?: boolean;
  /** Left-justified footer text, e.g. the SBA loan number; the page number stays at the right margin. */
  footerLeftText?: string;
};

async function buildDocument(sections: WordSection[], options: WordDocumentOptions): Promise<Blob> {
  const D = await import('docx');
  const filled = sections.filter((s) => s.blocks.length);
  if (!filled.length) throw new Error('The report had no content to export yet.');
  const margin = Math.round(PAGE_MARGIN_INCHES * 1440);
  const doc = new D.Document({
    creator: options.creator || 'Corelytics',
    title: options.title,
    features: { updateFields: options.updateFieldsOnOpen !== false },
    styles: {
      default: {
        document: {
          run: { font: 'Arial', size: 24, color: '334155' },
          paragraph: { spacing: { after: 60 } },
        },
        heading1: {
          run: { font: 'Arial', size: 30, bold: true, color: '0F172A' },
          paragraph: { spacing: { before: 240, after: 120 }, keepNext: true, keepLines: true },
        },
        heading2: {
          run: { font: 'Arial', size: 28, bold: true, color: '1E293B' },
          paragraph: { spacing: { before: 200, after: 80 }, keepNext: true, keepLines: true },
        },
      },
      paragraphStyles: [
        {
          id: TOC_ENTRY_STYLE_ID,
          name: TOC_ENTRY_STYLE_NAME,
          basedOn: 'Normal',
          run: { size: 2, color: 'FFFFFF' },
          paragraph: { spacing: { before: 0, after: 0, line: 20, lineRule: D.LineRuleType.EXACT } },
        },
      ],
    },
    sections: filled.map((section) => ({
      properties: {
        type: D.SectionType.NEXT_PAGE,
        page: {
          size: {
            width: 12240,
            height: 15840,
            orientation: section.orientation === 'landscape' ? D.PageOrientation.LANDSCAPE : D.PageOrientation.PORTRAIT,
          },
          margin: { top: margin, right: margin, bottom: margin, left: margin, header: 360, footer: 360 },
          ...(section.restartPageNumbering ? { pageNumbers: { start: 1 } } : {}),
        },
      },
      ...(options.qoeBranding
        ? {
            headers: {
              default: new D.Header({
                children: [
                  new D.Paragraph({
                    children: section.hideHeader ? [] : [new D.TextRun({ text: 'Corelytics', bold: true, size: 20, color: '1F70C1' })],
                  }),
                ],
              }),
            },
          }
        : {}),
      footers: {
        default: new D.Footer({
          children: [
            new D.Paragraph({
              alignment: options.footerLeftText ? D.AlignmentType.LEFT : D.AlignmentType.RIGHT,
              tabStops: options.footerLeftText
                ? [{ type: D.TabStopType.RIGHT, position: (section.orientation === 'landscape' ? 15840 : 12240) - 2 * margin }]
                : undefined,
              children: [
                ...(options.footerLeftText ? [new D.TextRun({ text: options.footerLeftText, size: 16, color: '64748B' }), new D.TextRun({ children: [new D.Tab()] })] : []),
                ...(options.qoeBranding
                  ? [
                      new D.TextRun({
                        // A prefixed page number restarts with each part, so a document page total would not match it.
                        children: section.pageNumberPrefix
                          ? [`Venturis Financial, LLC/Corelytics   Page ${section.pageNumberPrefix}`, D.PageNumber.CURRENT]
                          : ['Venturis Financial, LLC/Corelytics   Page ', D.PageNumber.CURRENT, ' of ', D.PageNumber.TOTAL_PAGES],
                        size: 16,
                        color: '64748B',
                      }),
                    ]
                  : [new D.TextRun({ children: ['Page ', D.PageNumber.CURRENT], size: 16, color: '64748B' })]),
              ],
            }),
          ],
        }),
      },
      children: section.blocks,
    })),
  });
  return D.Packer.toBlob(doc);
}

function triggerDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/** Waits until the dynamically-loaded charts inside `root` have rendered. */
export async function waitForChartsToRender(root: HTMLElement, timeoutMs = 4000): Promise<void> {
  const started = Date.now();
  let lastCount = -1;
  let stableTicks = 0;
  while (Date.now() - started < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    const count = root.querySelectorAll('svg, canvas').length;
    stableTicks = count === lastCount ? stableTicks + 1 : 0;
    lastCount = count;
    if (stableTicks >= 3 && root.innerText.trim().length > 0) return;
  }
}

export function safeWordFileName(title: string): string {
  const safe = title.replace(/[^a-zA-Z0-9 \-_.&]/g, '').replace(/\s+/g, ' ').trim();
  return `${safe || 'Valuation Section'}.docx`;
}

/**
 * Lays `root` out at Word page width and converts it to Word content for one section.
 * With `toc`, the section is part of the full QoE report: it gets a Heading 1 table-of-contents
 * entry (hidden when `hideHeading`), and elements marked `data-word-heading` become Heading 2 entries.
 */
export async function elementToWordSection(
  root: HTMLElement,
  orientation: WordPageOrientation,
  toc?: { heading: string; hideHeading?: boolean; bookmark?: string },
): Promise<WordSection> {
  const previous = { width: root.style.width, maxWidth: root.style.maxWidth, maxHeight: root.style.maxHeight, overflow: root.style.overflowY };
  root.style.width = `${contentWidthPx(orientation)}px`;
  root.style.maxWidth = 'none';
  root.style.maxHeight = 'none';
  root.style.overflowY = 'visible';
  try {
    await nextFrame();
    await nextFrame();
    const D = await import('docx');
    const pageContentWidthPx = contentWidthPx(orientation);
    const blocks = await walkChildren(root, { D, maxWidthPx: pageContentWidthPx, pageContentWidthPx, fullReport: !!toc });
    if (!toc) return { blocks, orientation };
    /** Word leaves hidden text out of the table of contents, so a hidden heading is drawn as tiny white text instead. */
    const headingText = toc.hideHeading ? new D.TextRun({ text: toc.heading, size: 2, color: 'FFFFFF' }) : new D.TextRun(toc.heading);
    const heading = new D.Paragraph({
      heading: D.HeadingLevel.HEADING_1,
      spacing: toc.hideHeading ? { before: 0, after: 0, line: 20, lineRule: D.LineRuleType.EXACT } : undefined,
      children: [toc.bookmark ? new D.Bookmark({ id: toc.bookmark, children: [headingText] }) : headingText],
    });
    return { blocks: [heading, ...blocks], orientation };
  } finally {
    root.style.width = previous.width;
    root.style.maxWidth = previous.maxWidth;
    root.style.maxHeight = previous.maxHeight;
    root.style.overflowY = previous.overflow;
  }
}

/**
 * Adds an invisible entry so the section is listed in the report's table of contents without changing its content.
 * The table lists only this style, so headings detected inside the section never appear in it.
 */
export async function withTableOfContentsEntry(section: WordSection, heading: string): Promise<WordSection> {
  const D = await import('docx');
  // Word leaves hidden text out of the table of contents, so the style draws the entry as tiny white text instead.
  const entry = new D.Paragraph({ style: TOC_ENTRY_STYLE_ID, children: [new D.TextRun(heading)] });
  return { ...section, blocks: [entry, ...section.blocks] };
}

/**
 * A Word TOC field whose saved result is `placeholder`. Word shows the placeholder until the field is updated, then
 * replaces it with the entries, so the instruction never prints. Word's on-open update runs before the charts are laid
 * out and numbers every entry page 1, so documents using this are built with `updateFieldsOnOpen: false`.
 */
function tableOfContentsField(D: Docx, instruction: string, placeholder: string): Paragraph {
  class FieldCharAttributes extends D.XmlAttributeComponent<{ type: string }> {
    protected readonly xmlKeys = { type: 'w:fldCharType' };
  }
  class SpaceAttributes extends D.XmlAttributeComponent<{ space: string }> {
    protected readonly xmlKeys = { space: 'xml:space' };
  }
  class FieldChar extends D.XmlComponent {
    constructor(type: 'begin' | 'separate' | 'end') {
      super('w:fldChar');
      this.root.push(new FieldCharAttributes({ type }));
    }
  }
  class FieldInstruction extends D.XmlComponent {
    constructor(text: string) {
      super('w:instrText');
      this.root.push(new SpaceAttributes({ space: 'preserve' }));
      this.root.push(text);
    }
  }
  const fieldRun = (...children: unknown[]) => new D.Run({ children: children as never });
  return new D.Paragraph({
    children: [
      fieldRun(new FieldChar('begin'), new FieldInstruction(instruction), new FieldChar('separate')),
      new D.TextRun({ text: placeholder, italics: true, color: '64748B' }),
      fieldRun(new FieldChar('end')),
    ],
  });
}

/** A page with a Word-native table of contents listing the entries added by `withTableOfContentsEntry`. */
export async function createTableOfContentsSection(): Promise<WordSection> {
  const D = await import('docx');
  return {
    orientation: 'portrait',
    blocks: [
      new D.Paragraph({ keepNext: true, keepLines: true, spacing: { after: 260 }, children: [new D.TextRun({ text: 'Table of Contents', bold: true, size: 30, color: '0F172A' })] }),
      tableOfContentsField(
        D,
        `TOC \\h \\t "${TOC_ENTRY_STYLE_NAME},1"`,
        'To show the table of contents with page numbers, right-click this text and choose Update Field (or click here and press F9).',
      ),
    ],
  };
}

/** Combines converted sections into one .docx and downloads it. */
export async function exportWordSections(
  sections: WordSection[],
  options: WordDocumentOptions & { fileName: string },
): Promise<void> {
  triggerDownload(await buildDocument(sections, options), options.fileName);
}

/** Lays `root` out at Word page width, converts it to an editable .docx, and downloads it. */
export async function exportElementToWord(
  root: HTMLElement,
  options: { title: string; fileName: string; orientation: WordPageOrientation; qoeBranding?: boolean; footerLeftText?: string }
): Promise<void> {
  await exportWordSections([await elementToWordSection(root, options.orientation)], options);
}

/** Renders an HTML string off-screen at page width so charts get real layout, then converts it to one Word section. */
export async function htmlToWordSection(html: string, orientation: WordPageOrientation): Promise<WordSection> {
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position: fixed; left: -100000px; top: 0; background: #ffffff; font-family: Arial, sans-serif;';
  host.innerHTML = html;
  document.body.appendChild(host);
  try {
    return await elementToWordSection(host, orientation);
  } finally {
    document.body.removeChild(host);
  }
}

/** Renders an HTML string off-screen at page width so charts get real layout, then exports it to Word. */
export async function exportHtmlToWord(
  html: string,
  options: { title: string; fileName: string; orientation: WordPageOrientation; qoeBranding?: boolean }
): Promise<void> {
  await exportWordSections([await htmlToWordSection(html, options.orientation)], options);
}
