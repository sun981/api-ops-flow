const THAI_ZERO = 0x0e50;

/** Converts Thai digits `๐–๙` to ASCII `0–9`; every other character is kept. */
export function normalizeDigits(text: string): string {
  return text.replace(/[\u0E50-\u0E59]/g, (ch) => String(ch.charCodeAt(0) - THAI_ZERO));
}
