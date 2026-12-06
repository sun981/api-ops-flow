export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** Offset of the zone from UTC at this instant, in minutes (Bangkok = 420). */
  offsetMinutes: number;
}

function utcParts(date: Date, offsetMinutes: number): ZonedParts {
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    second: date.getUTCSeconds(),
    offsetMinutes,
  };
}

/** Parses fixed offsets like `+07:00`, `-05:30`, `+7`, `UTC+7`, `GMT-4` into minutes. */
export function parseFixedOffset(tz: string): number | null {
  const m = /^(?:(?:UTC|GMT))?([+-])(\d{1,2})(?::?(\d{2}))?$/i.exec(tz.trim());
  if (!m) return null;
  const sign = m[1] === '-' ? -1 : 1;
  const hours = Number(m[2]);
  const mins = m[3] ? Number(m[3]) : 0;
  if (hours > 14 || mins >= 60) return null;
  return sign * (hours * 60 + mins);
}

/**
 * Wall-clock parts of `date` in `timeZone` plus the zone offset. Supports `'UTC'`/`'Z'`,
 * fixed offsets (`'+07:00'`, `'UTC+7'`) and IANA names (`'Asia/Bangkok'`).
 * Unknown zones fall back to UTC.
 */
export function getZonedParts(date: Date, timeZone = 'UTC'): ZonedParts {
  const tz = (timeZone || 'UTC').trim();
  if (!tz || tz.toUpperCase() === 'UTC' || tz.toUpperCase() === 'Z') {
    return utcParts(date, 0);
  }

  const fixed = parseFixedOffset(tz);
  if (fixed !== null) {
    return utcParts(new Date(date.getTime() + fixed * 60_000), fixed);
  }

  try {
    const dtf = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    const parts = dtf.formatToParts(date);
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? '0');
    const hour = get('hour') === 24 ? 0 : get('hour');
    const wall = {
      year: get('year'),
      month: get('month'),
      day: get('day'),
      hour,
      minute: get('minute'),
      second: get('second'),
    };
    const wallMs = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
    const instantMs = Math.floor(date.getTime() / 1000) * 1000;
    return { ...wall, offsetMinutes: Math.round((wallMs - instantMs) / 60_000) };
  } catch {
    return utcParts(date, 0);
  }
}

/**
 * Formats a Date deterministically in UTC by default so browser preview (e.g. UTC+7)
 * and backend Docker containers (UTC) always produce the exact same result.
 * Tokens: `YYYY` `BBBB` (Buddhist-era year) `MM` `DD` `HH` `mm` `ss`.
 * Optional `timeZone` supports `'UTC'`, fixed offsets (`'+07:00'`, `'-05:00'`, `'UTC+7'`),
 * or IANA names (`'Asia/Bangkok'`, `'America/New_York'`).
 */
export function formatDatePattern(date: Date, pattern: string, timeZone = 'UTC'): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const p = getZonedParts(date, timeZone);
  return pattern
    .replace(/YYYY/g, String(p.year))
    .replace(/BBBB/g, String(p.year + 543))
    .replace(/MM/g, pad(p.month))
    .replace(/DD/g, pad(p.day))
    .replace(/HH/g, pad(p.hour))
    .replace(/mm/g, pad(p.minute))
    .replace(/ss/g, pad(p.second));
}
