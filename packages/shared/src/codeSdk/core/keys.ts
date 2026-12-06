/**
 * Strictly normalizes a join key as trimmed text without numeric coercion
 * so leading zeros (e.g. "00127") are always preserved.
 */
export function normalizeJoinKey(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}
