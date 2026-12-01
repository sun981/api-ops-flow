export interface ParsedCsvCell {
  value: string;
  quoted: boolean;
}

export interface ParseDelimitedOptions {
  /** Explicit field delimiter (e.g. ',', '\t', ';'). If omitted, auto-detected from `sep=` directive or header row. */
  delimiter?: string;
  /** Prefer tab over comma when auto-detecting (ideal for clipboard Paste from Excel/Google Sheets). */
  preferTab?: boolean;
  /** Whether the first non-empty record is column headers (default: true). */
  hasHeader?: boolean;
  /** Trim leading/trailing whitespace on unquoted cells (default: true). */
  trimUnquoted?: boolean;
  /** Trim leading/trailing whitespace on quoted cells (default: false — preserves intentional formatting inside quotes). */
  trimQuoted?: boolean;
}

export interface ParsedDelimitedTable {
  delimiter: string;
  columns: string[];
  rows: Record<string, string>[];
}

const EXCEL_SEP_DIRECTIVE_RE = /^"?sep=([,\t;|])"?(?:\r\n|\n|\r|$)/i;

/**
 * Strip UTF-8 BOM and optional Excel `sep=<char>` directive from the top of CSV/TSV text.
 */
export function stripBomAndSepDirective(rawText: string): {
  explicitDelimiter?: string;
  bodyText: string;
} {
  const withoutBom = rawText.replace(/^\uFEFF/, '');
  const match = withoutBom.match(EXCEL_SEP_DIRECTIVE_RE);
  if (match) {
    return {
      explicitDelimiter: match[1],
      bodyText: withoutBom.slice(match[0].length),
    };
  }
  return { bodyText: withoutBom };
}

/**
 * Count occurrences of candidate delimiters outside double-quoted spans for the first N non-empty logical records.
 */
function sampleDelimiterCounts(
  text: string,
  maxRecords = 5
): Array<{ comma: number; tab: number; semicolon: number }> {
  const samples: Array<{ comma: number; tab: number; semicolon: number }> = [];
  let inQuotes = false;
  let atFieldStart = true;
  let comma = 0;
  let tab = 0;
  let semicolon = 0;
  let hasNonWs = false;

  const flushRecord = () => {
    if (hasNonWs) {
      samples.push({ comma, tab, semicolon });
    }
    comma = 0;
    tab = 0;
    semicolon = 0;
    hasNonWs = false;
    atFieldStart = true;
  };

  for (let i = 0; i < text.length && samples.length < maxRecords; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          i++;
        } else {
          inQuotes = false;
        }
      }
      continue;
    }

    if (ch === '"' && atFieldStart) {
      inQuotes = true;
      atFieldStart = false;
      hasNonWs = true;
    } else if (ch === ',') {
      comma++;
      atFieldStart = true;
      hasNonWs = true;
    } else if (ch === '\t') {
      tab++;
      atFieldStart = true;
      hasNonWs = true;
    } else if (ch === ';') {
      semicolon++;
      atFieldStart = true;
      hasNonWs = true;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      flushRecord();
    } else if (ch === ' ') {
      // Keep atFieldStart unchanged for leading spaces before an opening quote
    } else {
      atFieldStart = false;
      hasNonWs = true;
    }
  }

  if (samples.length < maxRecords) {
    flushRecord();
  }

  return samples;
}

/**
 * Detect the delimiter for CSV/TSV text, respecting `sep=` directives and quoted spans.
 */
export function detectDelimitedSeparator(
  rawText: string,
  options?: { explicitDelimiter?: string; preferTab?: boolean }
): { delimiter: string; bodyText: string } {
  const { explicitDelimiter: directiveDelim, bodyText } = stripBomAndSepDirective(rawText);
  if (directiveDelim) {
    return { delimiter: directiveDelim, bodyText };
  }
  if (options?.explicitDelimiter) {
    return { delimiter: options.explicitDelimiter, bodyText };
  }

  const samples = sampleDelimiterCounts(bodyText, 5);
  if (samples.length === 0) {
    return { delimiter: ',', bodyText };
  }

  const header = samples[0];
  const dataSamples = samples.slice(1);
  const dataHas = (key: 'comma' | 'tab' | 'semicolon') =>
    dataSamples.length === 0 || dataSamples.some((s) => s[key] > 0);

  if (options?.preferTab) {
    if (header.tab > 0 && dataHas('tab')) return { delimiter: '\t', bodyText };
    if (header.comma > 0 && dataHas('comma')) return { delimiter: ',', bodyText };
    if (header.semicolon > 0 && dataHas('semicolon')) return { delimiter: ';', bodyText };
    if (header.tab > 0) return { delimiter: '\t', bodyText };
    return { delimiter: ',', bodyText };
  }

  if (header.comma > 0 && dataHas('comma')) return { delimiter: ',', bodyText };
  if (header.semicolon > 0 && dataHas('semicolon')) return { delimiter: ';', bodyText };
  if (header.tab > 0 && dataHas('tab')) return { delimiter: '\t', bodyText };
  if (header.comma > 0) return { delimiter: ',', bodyText };

  return { delimiter: ',', bodyText };
}

/**
 * RFC 4180 compliant streaming CSV/TSV record parser.
 *
 * Properly handles:
 * - Multi-line quoted fields (`\r\n`, `\n`, `\r` inside `"..."`)
 * - Escaped double-quotes (`""` -> `"`) inside quoted fields
 * - Unquoted fields containing literal `"` mid-text (e.g. `TV 55" Smart,15000`)
 * - Optional spaces before opening quote or after closing quote (e.g. `1, "Bangkok, TH" , 2`)
 * - Preserving intentional whitespace/newlines inside quoted cells
 * - Trailing empty columns and CRLF / LF / CR line endings
 */
export function parseDelimitedRecords(text: string, delimiter = ','): ParsedCsvCell[][] {
  if (!text) return [];

  const records: ParsedCsvCell[][] = [];
  let row: ParsedCsvCell[] = [];
  let current = '';
  let inQuotes = false;
  let wasQuoted = false;
  let atFieldStart = true;
  let afterClosingQuote = false;
  let trailingWsAfterQuote = '';

  const pushCell = () => {
    row.push({ value: current, quoted: wasQuoted });
    current = '';
    wasQuoted = false;
    atFieldStart = true;
    afterClosingQuote = false;
    trailingWsAfterQuote = '';
  };

  const pushRow = () => {
    records.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
          afterClosingQuote = true;
          trailingWsAfterQuote = '';
        }
      } else if (ch === '\r') {
        // Normalize CRLF or bare CR inside quoted cells to LF
        if (text[i + 1] === '\n') i++;
        current += '\n';
      } else {
        current += ch;
      }
      continue;
    }

    if (afterClosingQuote) {
      if (ch === delimiter) {
        pushCell();
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        pushCell();
        pushRow();
      } else if (ch === ' ' || (ch === '\t' && delimiter !== '\t')) {
        trailingWsAfterQuote += ch;
      } else {
        // Malformed trailing text after closing quote: recover without corrupting next column
        current += trailingWsAfterQuote + ch;
        trailingWsAfterQuote = '';
        afterClosingQuote = false;
      }
      continue;
    }

    if (ch === delimiter) {
      pushCell();
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      pushCell();
      pushRow();
    } else if (ch === '"' && atFieldStart) {
      // Opening quote at start of field (discard any leading horizontal space before the quote)
      current = '';
      inQuotes = true;
      wasQuoted = true;
      atFieldStart = false;
    } else if (ch === ' ' && atFieldStart) {
      current += ch;
    } else {
      current += ch;
      atFieldStart = false;
    }
  }

  // Flush final cell/row if there is any pending content or cells on the last line
  const hasPendingField =
    row.length > 0 || current.length > 0 || wasQuoted || inQuotes || afterClosingQuote;
  if (hasPendingField) {
    pushCell();
    pushRow();
  }

  return records;
}

/**
 * Clean header names (collapse accidental newlines, replace blanks with `Column_N`)
 * and deduplicate duplicate column names using `_2`, `_3`, ... suffixes.
 */
export function deduplicateColumnNames(rawHeaders: string[]): string[] {
  const used = new Set<string>();
  return rawHeaders.map((raw, idx) => {
    const cleaned = raw.replace(/[\r\n]+/g, ' ').trim() || `Column_${idx + 1}`;
    if (!used.has(cleaned)) {
      used.add(cleaned);
      return cleaned;
    }
    let suffix = 2;
    while (used.has(`${cleaned}_${suffix}`)) {
      suffix++;
    }
    const unique = `${cleaned}_${suffix}`;
    used.add(unique);
    return unique;
  });
}

function formatCellValue(cell: ParsedCsvCell | undefined, trimUnquoted: boolean, trimQuoted: boolean): string {
  if (!cell) return '';
  if (cell.quoted) {
    return trimQuoted ? cell.value.trim() : cell.value;
  }
  return trimUnquoted ? cell.value.trim() : cell.value;
}

function isRecordCompletelyEmpty(record: ParsedCsvCell[], trimUnquoted: boolean, trimQuoted: boolean): boolean {
  return record.every((cell) => formatCellValue(cell, trimUnquoted, trimQuoted) === '');
}

/**
 * Parse full CSV or TSV text into structured `{ delimiter, columns, rows }`.
 */
export function parseDelimitedText(
  rawText: string,
  options?: ParseDelimitedOptions
): ParsedDelimitedTable {
  const hasHeader = options?.hasHeader ?? true;
  const trimUnquoted = options?.trimUnquoted ?? true;
  const trimQuoted = options?.trimQuoted ?? false;

  const { delimiter, bodyText } = detectDelimitedSeparator(rawText, {
    explicitDelimiter: options?.delimiter,
    preferTab: options?.preferTab,
  });

  const allRecords = parseDelimitedRecords(bodyText, delimiter).filter(
    (rec) => !isRecordCompletelyEmpty(rec, trimUnquoted, trimQuoted)
  );

  if (allRecords.length === 0) {
    return { delimiter, columns: [], rows: [] };
  }

  let rawHeaders: string[];
  let dataRecords: ParsedCsvCell[][];

  if (hasHeader) {
    rawHeaders = allRecords[0].map((c) => c.value);
    dataRecords = allRecords.slice(1);
  } else {
    const maxWidth = allRecords.reduce((max, r) => Math.max(max, r.length), 0);
    rawHeaders = Array.from({ length: maxWidth }, (_, idx) => `Column_${idx + 1}`);
    dataRecords = allRecords;
  }

  // Expand columns if any data row contains non-empty values past the header column count
  let maxNonEmptyCols = rawHeaders.length;
  for (const rec of dataRecords) {
    for (let idx = rec.length - 1; idx >= maxNonEmptyCols; idx--) {
      if (formatCellValue(rec[idx], trimUnquoted, trimQuoted) !== '') {
        maxNonEmptyCols = idx + 1;
        break;
      }
    }
  }
  while (rawHeaders.length < maxNonEmptyCols) {
    rawHeaders.push('');
  }

  const columns = deduplicateColumnNames(rawHeaders);
  const rows: Record<string, string>[] = [];

  for (const rec of dataRecords) {
    const rowObj: Record<string, string> = {};
    let hasValue = false;
    for (let idx = 0; idx < columns.length; idx++) {
      const val = formatCellValue(rec[idx], trimUnquoted, trimQuoted);
      if (val !== '') hasValue = true;
      const colName = columns[idx];
      if (colName === '__proto__') {
        Object.defineProperty(rowObj, colName, {
          value: val,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else {
        rowObj[colName] = val;
      }
    }
    if (hasValue) {
      rows.push(rowObj);
    }
  }

  return { delimiter, columns, rows };
}
