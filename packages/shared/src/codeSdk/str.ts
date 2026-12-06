import { defineSdkFn, type SdkFnDef } from './define.js';
import { normalizeDigits } from './core/digits.js';

const ZERO_WIDTH_RE = /[​-‍⁠﻿]/g;

export function cleanText(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).replace(ZERO_WIDTH_RE, '').replace(/\s+/g, ' ').trim();
}

function isBlank(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  return typeof v === 'string' ? cleanText(v) === '' : false;
}

function normalizePhoneTH(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const raw = normalizeDigits(String(v)).trim();
  if (!raw || /[^\d\s\-.()+]/.test(raw)) return null;
  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('66') && (digits.length === 10 || digits.length === 11)) {
    digits = '0' + digits.slice(2);
  }
  if (/^0[689]\d{8}$/.test(digits)) return digits;
  if (/^0[2-7]\d{7}$/.test(digits)) return digits;
  return null;
}

function normalizeEmail(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null;
}

// Longest first so "นางสาว" wins over "นาง" and "Mrs." over "Mr".
const NAME_PREFIXES = [
  'นางสาว',
  'น.ส.',
  'ด.ช.',
  'ด.ญ.',
  'นาง',
  'นาย',
  'Miss',
  'Mrs.',
  'Mr.',
  'Ms.',
  'Dr.',
  'Mrs',
  'Mr',
  'Ms',
  'Dr',
];

function splitName(v: unknown): { title: string; first: string; last: string } {
  let text = cleanText(v);
  let title = '';
  for (const prefix of NAME_PREFIXES) {
    const isLatin = /^[A-Za-z]/.test(prefix);
    const head = text.slice(0, prefix.length);
    const matches = isLatin ? head.toLowerCase() === prefix.toLowerCase() : head === prefix;
    if (!matches) continue;
    const next = text.charAt(prefix.length);
    // Latin prefixes without a dot must be a separate word ("Mr John", not "Mrinal").
    if (isLatin && !prefix.endsWith('.') && next !== '' && next !== ' ') continue;
    title = head;
    text = text.slice(prefix.length).trim();
    break;
  }
  const tokens = text ? text.split(' ') : [];
  return { title, first: tokens[0] ?? '', last: tokens.slice(1).join(' ') };
}

export const STR_DEFS: SdkFnDef[] = [
  defineSdkFn({
    ns: 'str',
    name: 'clean',
    signature: 'clean(value) → string',
    description:
      'String(value) with zero-width characters removed, all whitespace (incl. NBSP) collapsed to one space, and trimmed. null/undefined → "".',
    examples: [
      { call: ['  a​  b  '], returns: 'a b' },
      { call: ['ก  ข'], returns: 'ก ข', note: 'NBSP from Excel' },
      { call: [null], returns: '' },
    ],
    fn: cleanText,
  }),
  defineSdkFn({
    ns: 'str',
    name: 'isBlank',
    signature: 'isBlank(value) → boolean',
    description: 'true for null, undefined, "" and whitespace-only strings. Numbers (including 0) are never blank.',
    examples: [
      { call: [' '], returns: true },
      { call: [null], returns: true },
      { call: [0], returns: false },
    ],
    fn: isBlank,
  }),
  defineSdkFn({
    ns: 'str',
    name: 'normalizePhoneTH',
    signature: 'normalizePhoneTH(value) → string | null',
    description:
      'Thai phone number to digits only: mobile 10 digits ("0812345678") or landline 9 digits ("021234567"). Accepts +66/66, spaces, dashes, dots, parentheses and Thai digits. Anything else → null.',
    examples: [
      { call: ['+66 81-234-5678'], returns: '0812345678' },
      { call: ['02 123 4567'], returns: '021234567' },
      { call: ['12345'], returns: null },
      { call: [null], returns: null },
    ],
    fn: normalizePhoneTH,
  }),
  defineSdkFn({
    ns: 'str',
    name: 'normalizeEmail',
    signature: 'normalizeEmail(value) → string | null',
    description: 'Trimmed, lower-cased e-mail; null when it is not shaped like local@domain.tld.',
    examples: [
      { call: [' A@B.CO '], returns: 'a@b.co' },
      { call: ['a@b'], returns: null },
      { call: [''], returns: null },
    ],
    fn: normalizeEmail,
  }),
  defineSdkFn({
    ns: 'str',
    name: 'splitName',
    signature: 'splitName(value) → { title, first, last }',
    description:
      'Splits a full name. Known prefixes (นาย นาง นางสาว น.ส. ด.ช. ด.ญ. Mr. Mrs. Ms. Miss Dr.) go to title; first is the next word; last is everything after it.',
    examples: [
      { call: ['นางสาว สมหญิง ใจดี'], returns: { title: 'นางสาว', first: 'สมหญิง', last: 'ใจดี' } },
      { call: ['Mr. John Paul Smith'], returns: { title: 'Mr.', first: 'John', last: 'Paul Smith' } },
      { call: [''], returns: { title: '', first: '', last: '' } },
    ],
    fn: splitName,
  }),
];
