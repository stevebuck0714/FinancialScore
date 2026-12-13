/** Business Overview narrative helpers shared by the Business Overview page and the SBA QoE Report. */

export const formatCompetitorNaics = (value: string, fallback?: string): string => {
  const raw = String(value || '').trim();
  const matches = raw.match(/\b\d{5,6}\b/g);
  if (matches && matches.length > 0) return matches[matches.length - 1];

  const fallbackRaw = String(fallback || '').trim();
  const fallbackMatches = fallbackRaw.match(/\b\d{5,6}\b/g);
  if (fallbackMatches && fallbackMatches.length > 0) return fallbackMatches[fallbackMatches.length - 1];

  return raw || fallbackRaw;
};

export const stripBusinessContextMarkdown = (value: string): string =>
  String(value || '')
    .replace(/\r\n/g, '\n')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const cleanBusinessOverviewInlineText = (value: string): string =>
  String(value || '')
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/^\*\*(.*?)\*\*$/, '$1')
    .replace(/^__(.*?)__$/, '$1')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .trim();

export type BusinessOverviewNarrativeSegment =
  | { type: 'heading'; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'bullet'; text: string }
  | { type: 'numbered'; marker: string; text: string }
  | { type: 'label'; label: string; text: string }
  | { type: 'table'; rows: string[][] };

const businessOverviewListLeadPattern =
  /^(strengths?|weakness(?:es)?(?:\s+versus\s+.+)?|major inputs include|growth requires|current strategic initiatives include expanding into|primary regional competitors include|regional competitors include|national category competitors|premium bread|breakfast foods|frozen breakfast|baking mixes|direct-to-consumer gourmet food)$/i;

const businessOverviewSentenceLeadPattern =
  /^(instead|current|typical|major|the company|this creates|these brands|from an investment perspective|through qvc|because|although|unlike)\b/i;

const splitBusinessOverviewTableCells = (line: string): string[] | null => {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const cells = trimmed
    .split(/\t+| {2,}/)
    .map((cell) => cleanBusinessOverviewInlineText(cell))
    .filter(Boolean);
  return cells.length >= 2 ? cells : null;
};

const isBusinessOverviewHeadingLine = (line: string): boolean => {
  const cleaned = cleanBusinessOverviewInlineText(line);
  if (!cleaned || /^[-*•]\s+/.test(cleaned) || /^\d+\.\s+/.test(cleaned)) return false;
  if (/^\*\*.+\*\*$/.test(line.trim()) || /^#{1,6}\s+/.test(line.trim())) return true;
  if (cleaned.length > 92) return false;
  if (/[.!?]$/.test(cleaned)) return false;
  if (businessOverviewSentenceLeadPattern.test(cleaned)) return false;
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (cleaned.endsWith(':')) return words.length <= 6;
  if (cleaned.includes(':')) return words.length <= 9;
  if (words.length <= 5) return /^[A-Z0-9]/.test(cleaned);
  return /^[A-Z][A-Za-z0-9'&/(), -]+$/.test(cleaned) && words.length <= 8;
};

export const parseBusinessOverviewNarrative = (value: string, emptyText: string): BusinessOverviewNarrativeSegment[] => {
  const rawLines = String(value || emptyText)
    .replace(/\r\n/g, '\n')
    .split(/\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const lines: string[] = [];
  for (let index = 0; index < rawLines.length; index += 1) {
    const line = rawLines[index];
    if (/^[-*•]$/.test(line) && rawLines[index + 1]) {
      lines.push(`- ${rawLines[index + 1]}`);
      index += 1;
    } else if (/^[-_*]{3,}$/.test(line)) {
      continue;
    } else {
      lines.push(line);
    }
  }

  const segments: BusinessOverviewNarrativeSegment[] = [];
  let listLeadActive = false;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const tableCells = splitBusinessOverviewTableCells(line);
    const nextTableCells = index + 1 < lines.length ? splitBusinessOverviewTableCells(lines[index + 1]) : null;
    if (tableCells && nextTableCells) {
      const rows: string[][] = [tableCells];
      index += 1;
      while (index < lines.length) {
        const rowCells = splitBusinessOverviewTableCells(lines[index]);
        if (!rowCells) {
          index -= 1;
          break;
        }
        rows.push(rowCells);
        index += 1;
      }
      segments.push({ type: 'table', rows });
      listLeadActive = false;
      continue;
    }

    const cleaned = cleanBusinessOverviewInlineText(line);
    const bulletMatch = cleaned.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch) {
      segments.push({ type: 'bullet', text: cleanBusinessOverviewInlineText(bulletMatch[1]) });
      listLeadActive = true;
      continue;
    }

    const numberedMatch = cleaned.match(/^(\d+)\.\s+(.+)$/);
    if (numberedMatch) {
      segments.push({ type: 'numbered', marker: numberedMatch[1], text: cleanBusinessOverviewInlineText(numberedMatch[2]) });
      listLeadActive = false;
      continue;
    }

    const nextCleaned = index + 1 < lines.length ? cleanBusinessOverviewInlineText(lines[index + 1]) : '';
    const nextLooksLikeParagraph = Boolean(nextCleaned && /[.!?]$/.test(nextCleaned) && nextCleaned.split(/\s+/).length > 8);
    const cleanedListLead = businessOverviewListLeadPattern.test(cleaned.replace(/:$/, ''));
    if (listLeadActive && cleaned.length <= 90 && !/[.!?]$/.test(cleaned) && !nextLooksLikeParagraph && !cleanedListLead) {
      segments.push({ type: 'bullet', text: cleaned });
      continue;
    }

    if (isBusinessOverviewHeadingLine(line)) {
      const headingText = cleaned.replace(/:$/, '');
      segments.push({ type: 'heading', text: headingText });
      listLeadActive = businessOverviewListLeadPattern.test(headingText);
      continue;
    }

    const labelMatch = cleaned.match(/^([A-Z][A-Za-z &/()-]{2,48}):\s+(.+)$/);
    if (labelMatch) {
      segments.push({
        type: 'label',
        label: cleanBusinessOverviewInlineText(labelMatch[1]),
        text: cleanBusinessOverviewInlineText(labelMatch[2]),
      });
      listLeadActive = false;
      continue;
    }

    segments.push({ type: 'paragraph', text: cleaned });
    listLeadActive = businessOverviewListLeadPattern.test(cleaned.replace(/:$/, ''));
  }

  return segments.length > 0 ? segments : [{ type: 'paragraph', text: emptyText }];
};
