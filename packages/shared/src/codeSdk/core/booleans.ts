export const TRUTHY_BOOL_STRINGS: ReadonlySet<string> = new Set([
  'true',
  '1',
  'yes',
  'y',
  't',
  'on',
  'active',
  'enabled',
  'ใช่',
]);

/**
 * Shared strict boolean parser used by both `| bool` pipe filter and Field Mapper boolean cast.
 * Never treats unrecognized non-empty strings like `"off"`, `"f"`, `"-"` as `true`.
 */
export function parseBooleanValue(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0 && !Number.isNaN(value);
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    return TRUTHY_BOOL_STRINGS.has(s);
  }
  return Boolean(value);
}
