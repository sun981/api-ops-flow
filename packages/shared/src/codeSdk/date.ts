import { defineSdkFn, type SdkFnDef } from './define.js';
import { formatDatePattern, getZonedParts, parseFixedOffset } from './core/dates.js';
import { normalizeDigits } from './core/digits.js';
import { parseNumberText } from './core/numbers.js';

export const SDK_DEFAULT_TZ = 'UTC';

export interface SdkDateOptions {
  /** Zone used for wall-clock inputs and for output. Default 'UTC'. */
  tz?: string;
  /** Numeric d/M vs M/d order. Default true (d/M/yyyy). */
  dayFirst?: boolean;
  /** How to read 2-digit years. Without it a 2-digit year returns null. */
  twoDigitYear?: 'BE' | 'CE';
}

interface ZonedInstant {
  y: number;
  m: number;
  d: number;
  hh: number;
  mi: number;
  ss: number;
  /** Whether the input carried a time of day (or an Excel fraction / instant). */
  hasTime: boolean;
  instantMs: number;
  offsetMinutes: number;
}

const DAY_MS = 86_400_000;
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 31);
const EXCEL_MAX_SERIAL = 2958465; // 9999-12-31

const MONTHS: Record<string, number> = {};
[
  ['january', 'jan', 'มกราคม', 'มค'],
  ['february', 'feb', 'กุมภาพันธ์', 'กพ'],
  ['march', 'mar', 'มีนาคม', 'มีค'],
  ['april', 'apr', 'เมษายน', 'เมย'],
  ['may', 'may', 'พฤษภาคม', 'พค'],
  ['june', 'jun', 'มิถุนายน', 'มิย'],
  ['july', 'jul', 'กรกฎาคม', 'กค'],
  ['august', 'aug', 'สิงหาคม', 'สค'],
  ['september', 'sep', 'กันยายน', 'กย'],
  ['october', 'oct', 'ตุลาคม', 'ตค'],
  ['november', 'nov', 'พฤศจิกายน', 'พย'],
  ['december', 'dec', 'ธันวาคม', 'ธค'],
].forEach((names, i) => names.forEach((n) => (MONTHS[n] = i + 1)));
MONTHS.sept = 9;

function monthFromName(raw: string): number | null {
  const key = raw.toLowerCase().replace(/\./g, '').trim();
  return MONTHS[key] ?? null;
}

function readOpts(opts: unknown): Required<Pick<SdkDateOptions, 'tz' | 'dayFirst'>> & SdkDateOptions {
  const o = (opts && typeof opts === 'object' ? opts : {}) as SdkDateOptions;
  return {
    tz: typeof o.tz === 'string' && o.tz.trim() ? o.tz.trim() : SDK_DEFAULT_TZ,
    dayFirst: o.dayFirst !== false,
    twoDigitYear: o.twoDigitYear === 'BE' || o.twoDigitYear === 'CE' ? o.twoDigitYear : undefined,
  };
}

function resolveYear(raw: string, opts: SdkDateOptions): number | null {
  const n = Number(raw);
  if (raw.length === 4) return n >= 2400 ? n - 543 : n;
  if (raw.length === 2) {
    if (opts.twoDigitYear === 'BE') return 2500 + n - 543;
    if (opts.twoDigitYear === 'CE') return n < 50 ? 2000 + n : 1900 + n;
  }
  return null;
}

function offsetAt(instantMs: number, tz: string): number {
  return getZonedParts(new Date(instantMs), tz).offsetMinutes;
}

/** Converts a wall-clock time in `tz` to an instant (handles DST transitions for IANA zones). */
function wallToInstant(wallMs: number, tz: string): number {
  const fixed = parseFixedOffset(tz);
  if (fixed !== null) return wallMs - fixed * 60_000;
  const first = wallMs - offsetAt(wallMs, tz) * 60_000;
  const second = wallMs - offsetAt(first, tz) * 60_000;
  return second;
}

function fromInstant(instantMs: number, tz: string, hasTime: boolean): ZonedInstant | null {
  if (!Number.isFinite(instantMs)) return null;
  const p = getZonedParts(new Date(instantMs), tz);
  if (p.year < 1 || p.year > 9999) return null;
  return {
    y: p.year,
    m: p.month,
    d: p.day,
    hh: p.hour,
    mi: p.minute,
    ss: p.second,
    hasTime,
    instantMs,
    offsetMinutes: p.offsetMinutes,
  };
}

function fromWall(
  y: number,
  m: number,
  d: number,
  hh: number,
  mi: number,
  ss: number,
  hasTime: boolean,
  tz: string
): ZonedInstant | null {
  if (y < 1 || y > 9999 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  if (hh < 0 || hh > 23 || mi < 0 || mi > 59 || ss < 0 || ss > 59) return null;
  const check = new Date(Date.UTC(2000, m - 1, d));
  check.setUTCFullYear(y);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return null;
  const wallMs = check.getTime() + ((hh * 60 + mi) * 60 + ss) * 1000;
  // Re-derive parts from the instant so wall times skipped by a DST jump stay self-consistent.
  return fromInstant(wallToInstant(wallMs, tz), tz, hasTime);
}

function fromExcelSerial(serial: number, tz: string): ZonedInstant | null {
  if (!Number.isFinite(serial) || serial < 1 || serial >= EXCEL_MAX_SERIAL + 1) return null;
  const whole = Math.floor(serial);
  if (whole === 60) return null; // Excel's non-existent 1900-02-29
  const days = whole < 60 ? whole : whole - 1;
  const seconds = Math.round((serial - whole) * 86_400);
  const dayStart = new Date(EXCEL_EPOCH_MS + days * DAY_MS);
  const hh = Math.floor(seconds / 3600) % 24;
  const mi = Math.floor((seconds % 3600) / 60);
  const ss = seconds % 60;
  return fromWall(
    dayStart.getUTCFullYear(),
    dayStart.getUTCMonth() + 1,
    dayStart.getUTCDate(),
    hh,
    mi,
    ss,
    serial !== whole,
    tz
  );
}

const TIME_RE = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(am|pm|น\.?)?$/i;

function parseTimePart(raw: string | undefined): { hh: number; mi: number; ss: number } | null {
  if (raw === undefined || raw.trim() === '') return { hh: 0, mi: 0, ss: 0 };
  const t = TIME_RE.exec(raw.trim());
  if (!t) return null;
  let hh = Number(t[1]);
  const suffix = (t[4] ?? '').toLowerCase();
  if (suffix === 'am' || suffix === 'pm') {
    if (hh < 1 || hh > 12) return null;
    if (suffix === 'am' && hh === 12) hh = 0;
    if (suffix === 'pm' && hh !== 12) hh += 12;
  }
  return { hh, mi: Number(t[2]), ss: t[3] ? Number(t[3]) : 0 };
}

function parseOffsetMinutes(raw: string): number | null {
  if (/^z$/i.test(raw)) return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(raw);
  if (!m) return null;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

// yyyy-M-d / yyyy/M/d / yyyy.M.d with optional time and offset
const YMD_RE =
  /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s]+(\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:\s*(?:am|pm|น\.?))?))?\s*(Z|[+-]\d{2}:?\d{2})?$/i;
// d/M/yyyy, d-M-yyyy, d.M.yyyy (or yy) with optional time
const DMY_RE = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?:[T\s,]+(.+))?$/;
// d MMM yyyy / d-MMM-yyyy / d ธ.ค. 2568 with optional time
const D_MON_Y_RE = /^(\d{1,2})[\s-]*([^\d\s,-][^\d\s,]*?)[\s,-]*(\d{4}|\d{2})(?:[T\s,]+(.+))?$/;
// MMM d, yyyy
const MON_D_Y_RE = /^([A-Za-z]+\.?)\s+(\d{1,2}),?\s+(\d{4})(?:[T\s,]+(.+))?$/;

function parseString(input: string, opts: ReturnType<typeof readOpts>): ZonedInstant | null {
  const s = normalizeDigits(input).replace(/\s+/g, ' ').trim();
  if (!s) return null;

  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const serial = parseNumberText(s);
    return serial.kind === 'ok' ? fromExcelSerial(serial.value, opts.tz) : null;
  }

  const ymd = YMD_RE.exec(s);
  if (ymd) {
    const y = resolveYear(ymd[1], opts);
    const time = parseTimePart(ymd[4]);
    if (y === null || !time) return null;
    const hasTime = ymd[4] !== undefined;
    if (ymd[5]) {
      const offset = parseOffsetMinutes(ymd[5]);
      if (offset === null) return null;
      const asUtc = fromWall(y, Number(ymd[2]), Number(ymd[3]), time.hh, time.mi, time.ss, true, 'UTC');
      if (!asUtc) return null;
      return fromInstant(asUtc.instantMs - offset * 60_000, opts.tz, true);
    }
    return fromWall(y, Number(ymd[2]), Number(ymd[3]), time.hh, time.mi, time.ss, hasTime, opts.tz);
  }

  const dmy = DMY_RE.exec(s);
  if (dmy) {
    const y = resolveYear(dmy[3], opts);
    const time = parseTimePart(dmy[4]);
    if (y === null || !time) return null;
    const a = Number(dmy[1]);
    const b = Number(dmy[2]);
    const [d, m] = opts.dayFirst ? [a, b] : [b, a];
    return fromWall(y, m, d, time.hh, time.mi, time.ss, dmy[4] !== undefined, opts.tz);
  }

  const named = D_MON_Y_RE.exec(s);
  if (named) {
    const m = monthFromName(named[2]);
    const y = resolveYear(named[3], opts);
    const time = parseTimePart(named[4]);
    if (m === null || y === null || !time) return null;
    return fromWall(y, m, Number(named[1]), time.hh, time.mi, time.ss, named[4] !== undefined, opts.tz);
  }

  const us = MON_D_Y_RE.exec(s);
  if (us) {
    const m = monthFromName(us[1]);
    const y = resolveYear(us[3], opts);
    const time = parseTimePart(us[4]);
    if (m === null || y === null || !time) return null;
    return fromWall(y, m, Number(us[2]), time.hh, time.mi, time.ss, us[4] !== undefined, opts.tz);
  }

  return null;
}

/** The single parser behind parse / parseDateTime / format / add / diff. */
function toZonedInstant(v: unknown, rawOpts?: unknown): ZonedInstant | null {
  const opts = readOpts(rawOpts);
  if (v instanceof Date) return fromInstant(v.getTime(), opts.tz, true);
  if (typeof v === 'number') return fromExcelSerial(v, opts.tz);
  if (typeof v === 'string') return parseString(v, opts);
  return null;
}

const pad = (n: number, w = 2) => String(Math.abs(n)).padStart(w, '0');

function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  return `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

function isoDate(z: ZonedInstant): string {
  return `${pad(z.y, 4)}-${pad(z.m)}-${pad(z.d)}`;
}

function isoDateTime(z: ZonedInstant): string {
  return `${isoDate(z)}T${pad(z.hh)}:${pad(z.mi)}:${pad(z.ss)}${formatOffset(z.offsetMinutes)}`;
}

function parse(v: unknown, opts?: unknown): string | null {
  const z = toZonedInstant(v, opts);
  return z ? isoDate(z) : null;
}

function parseDateTime(v: unknown, opts?: unknown): string | null {
  const z = toZonedInstant(v, opts);
  return z ? isoDateTime(z) : null;
}

function format(v: unknown, pattern: unknown = 'YYYY-MM-DD', tzOrOpts: unknown = SDK_DEFAULT_TZ): string | null {
  const opts = typeof tzOrOpts === 'string' ? { tz: tzOrOpts } : tzOrOpts;
  const z = toZonedInstant(v, opts);
  if (!z) return null;
  const p = typeof pattern === 'string' && pattern ? pattern : 'YYYY-MM-DD';
  return formatDatePattern(new Date(z.instantMs), p, readOpts(opts).tz);
}

function fromExcel(serial: unknown, tz: unknown = SDK_DEFAULT_TZ): string | null {
  const opts = readOpts({ tz });
  let n: number | null = null;
  if (typeof serial === 'number') n = serial;
  else if (typeof serial === 'string') {
    const parsed = parseNumberText(normalizeDigits(serial));
    n = parsed.kind === 'ok' ? parsed.value : null;
  }
  const z = n === null ? null : fromExcelSerial(n, opts.tz);
  return z ? isoDateTime(z) : null;
}

function now(tz: unknown = SDK_DEFAULT_TZ): string {
  const z = fromInstant(Date.now(), readOpts({ tz }).tz, true);
  return z ? isoDateTime(z) : new Date().toISOString();
}

type Unit = 'seconds' | 'minutes' | 'hours' | 'days' | 'months' | 'years';
const UNIT_ALIASES: Record<string, Unit> = {
  second: 'seconds',
  seconds: 'seconds',
  minute: 'minutes',
  minutes: 'minutes',
  hour: 'hours',
  hours: 'hours',
  day: 'days',
  days: 'days',
  month: 'months',
  months: 'months',
  year: 'years',
  years: 'years',
};
const UNIT_MS: Partial<Record<Unit, number>> = { seconds: 1000, minutes: 60_000, hours: 3_600_000, days: DAY_MS };

function readUnit(unit: unknown): Unit | null {
  return typeof unit === 'string' ? (UNIT_ALIASES[unit.trim().toLowerCase()] ?? null) : null;
}

function daysInMonth(y: number, m: number): number {
  const d = new Date(Date.UTC(2000, m, 0));
  d.setUTCFullYear(y, m, 0);
  return d.getUTCDate();
}

function add(v: unknown, amount: unknown, unit: unknown): string | null {
  const z = toZonedInstant(v);
  const u = readUnit(unit);
  const n = typeof amount === 'number' ? amount : Number(amount);
  if (!z || !u || !Number.isFinite(n)) return null;
  const k = Math.trunc(n);

  let out: ZonedInstant | null;
  if (u === 'months' || u === 'years') {
    const total = z.y * 12 + (z.m - 1) + (u === 'years' ? k * 12 : k);
    const y = Math.floor(total / 12);
    const m = (total % 12) + 1;
    const d = Math.min(z.d, daysInMonth(y, m));
    // z was parsed in SDK_DEFAULT_TZ (UTC), so its wall parts are already UTC.
    out = fromWall(y, m, d, z.hh, z.mi, z.ss, z.hasTime, SDK_DEFAULT_TZ);
  } else {
    out = fromInstant(z.instantMs + n * (UNIT_MS[u] as number), SDK_DEFAULT_TZ, z.hasTime || u !== 'days');
  }
  if (!out) return null;
  return out.hasTime ? isoDateTime(out) : isoDate(out);
}

function diff(a: unknown, b: unknown, unit: unknown): number | null {
  const za = toZonedInstant(a);
  const zb = toZonedInstant(b);
  const u = readUnit(unit);
  if (!za || !zb || !u) return null;
  if (u === 'months' || u === 'years') {
    let months = (zb.y - za.y) * 12 + (zb.m - za.m);
    const restA = ((za.d * 24 + za.hh) * 60 + za.mi) * 60 + za.ss;
    const restB = ((zb.d * 24 + zb.hh) * 60 + zb.mi) * 60 + zb.ss;
    if (months > 0 && restB < restA) months -= 1;
    else if (months < 0 && restB > restA) months += 1;
    const value = u === 'years' ? Math.trunc(months / 12) : months;
    return value === 0 ? 0 : value;
  }
  const value = Math.trunc((zb.instantMs - za.instantMs) / (UNIT_MS[u] as number));
  return value === 0 ? 0 : value;
}

export const DATE_DEFS: SdkFnDef[] = [
  defineSdkFn({
    ns: 'date',
    name: 'parse',
    signature: 'parse(value, opts?: { tz?, dayFirst?, twoDigitYear? }) → "YYYY-MM-DD" | null',
    description:
      'Reads mixed date inputs: ISO, d/M/yyyy (dayFirst default true), Buddhist-era years (≥ 2400 → −543), Excel serials (number or 5-digit text), Thai/English month names and Thai digits. Instants (Z/offset/Date) become the calendar date in opts.tz (default UTC). 2-digit years need twoDigitYear: "BE" | "CE", otherwise null. Impossible dates → null.',
    examples: [
      { call: ['01/12/2568'], returns: '2025-12-01', note: 'Buddhist-era year' },
      { call: [45992], returns: '2025-12-01', note: 'Excel serial' },
      { call: ['45992'], returns: '2025-12-01', note: 'Excel serial as text' },
      { call: ['2568'], returns: null, note: '4-digit text is never a serial' },
      { call: ['1 ธ.ค. 2568'], returns: '2025-12-01' },
      { call: ['1 December 2025'], returns: '2025-12-01' },
      { call: ['1/12/68'], returns: null, note: '2-digit year needs twoDigitYear' },
      { call: ['1/12/68', { twoDigitYear: 'BE' }], returns: '2025-12-01' },
      { call: ['1/12/68', { twoDigitYear: 'CE' }], returns: '1968-12-01' },
      { call: ['31/02/2025'], returns: null },
      { call: [null], returns: null },
    ],
    fn: parse,
  }),
  defineSdkFn({
    ns: 'date',
    name: 'parseDateTime',
    signature: 'parseDateTime(value, opts?: { tz?, dayFirst?, twoDigitYear? }) → ISO string with offset | null',
    description:
      'Like parse but keeps the time (HH:mm[:ss], AM/PM, "น.", Excel fraction). Wall-clock inputs are read in opts.tz; inputs with Z/offset keep their instant and are re-expressed in opts.tz (default UTC → "+00:00").',
    examples: [
      { call: ['01/12/2568 09:30', { tz: 'Asia/Bangkok' }], returns: '2025-12-01T09:30:00+07:00' },
      { call: ['2025-12-01T02:30:00Z', { tz: 'Asia/Bangkok' }], returns: '2025-12-01T09:30:00+07:00' },
      { call: [45992.75], returns: '2025-12-01T18:00:00+00:00' },
      { call: ['x'], returns: null },
    ],
    fn: parseDateTime,
  }),
  defineSdkFn({
    ns: 'date',
    name: 'format',
    signature: 'format(value, pattern = "YYYY-MM-DD", tz = "UTC") → string | null',
    description:
      'Parses value like parseDateTime and formats it. Tokens: YYYY, BBBB (Buddhist-era year), MM, DD, HH, mm, ss. Same output as the {{x | date(pattern, tz)}} pipe for ISO inputs. Unparseable → null.',
    examples: [
      { call: ['2025-12-01', 'DD/MM/BBBB'], returns: '01/12/2568' },
      { call: ['2025-11-30T20:00:00Z', 'DD/MM/YYYY HH:mm', 'Asia/Bangkok'], returns: '01/12/2025 03:00' },
      { call: ['abc'], returns: null },
    ],
    fn: format,
  }),
  defineSdkFn({
    ns: 'date',
    name: 'fromExcel',
    signature: 'fromExcel(serial, tz = "UTC") → ISO string with offset | null',
    description: 'Excel serial (with optional time fraction) to an ISO date-time. Honours Excel\'s 1900 leap-year bug (serial 60 → null).',
    examples: [
      { call: [45992.5], returns: '2025-12-01T12:00:00+00:00' },
      { call: [60], returns: null },
    ],
    fn: fromExcel,
  }),
  defineSdkFn({
    ns: 'date',
    name: 'now',
    signature: 'now(tz = "UTC") → ISO string with offset',
    description: 'Current time as an ISO string with offset in tz.',
    examples: [{ call: [], returnsMatch: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\+00:00$' }],
    fn: now,
  }),
  defineSdkFn({
    ns: 'date',
    name: 'add',
    signature: 'add(value, amount, unit) → string | null',
    description:
      'Adds amount of days | hours | minutes | seconds | months | years. Month/year steps clamp to month end (31 Jan + 1 month → 28/29 Feb). Date-only input stays date-only for day/month/year steps; date-time results are in UTC.',
    examples: [
      { call: ['2025-01-31', 1, 'months'], returns: '2025-02-28' },
      { call: ['2024-01-31', 1, 'months'], returns: '2024-02-29' },
      { call: ['2025-12-01T09:00:00+07:00', 2, 'hours'], returns: '2025-12-01T04:00:00+00:00' },
      { call: ['x', 1, 'days'], returns: null },
    ],
    fn: add,
  }),
  defineSdkFn({
    ns: 'date',
    name: 'diff',
    signature: 'diff(a, b, unit) → number | null',
    description: 'b − a in whole units (seconds | minutes | hours | days | months | years), truncated toward zero. null if either side cannot be parsed.',
    examples: [
      { call: ['2025-12-01', '2025-12-31', 'days'], returns: 30 },
      { call: ['x', '2025-12-31', 'days'], returns: null },
    ],
    fn: diff,
  }),
  defineSdkFn({
    ns: 'date',
    name: 'isValid',
    signature: 'isValid(value) → boolean',
    description: 'true when parseDateTime(value) is not null.',
    examples: [
      { call: ['2025-02-29'], returns: false },
      { call: ['2024-02-29'], returns: true },
    ],
    fn: (v: unknown) => toZonedInstant(v) !== null,
  }),
];
