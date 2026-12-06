export type ParsedNumberText =
  | { kind: 'empty' }
  | { kind: 'invalid' }
  | { kind: 'ok'; value: number };

/**
 * Shared number-text classifier used by the `| number` pipe, Field Mapper `number` cast,
 * If-node numeric operands and `sdk.num` / `sdk.to`. Strips thousands commas and trims;
 * deliberately does NOT handle Thai digits or inner whitespace (callers that want those,
 * like `sdk.num.parse`, normalize first) so existing pipe/mapper/condition results never change.
 * `Infinity` is classified `ok`; callers that need finite numbers check that themselves.
 */
export function parseNumberText(text: string): ParsedNumberText {
  const cleaned = text.replace(/,/g, '').trim();
  if (!cleaned) return { kind: 'empty' };
  const n = Number(cleaned);
  return Number.isNaN(n) ? { kind: 'invalid' } : { kind: 'ok', value: n };
}
