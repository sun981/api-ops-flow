import { describe, expect, it } from 'vitest';
import { createSdk } from './index.js';

const { date } = createSdk();

describe('sdk.date edge cases', () => {
  it("honours Excel's fake 1900 leap day", () => {
    expect(date.parse(60)).toBeNull();
    expect(date.parse(59)).toBe('1900-02-28');
    expect(date.parse(61)).toBe('1900-03-01');
    expect(date.parse(1)).toBe('1900-01-01');
    expect(date.parse(0)).toBeNull();
  });

  it('only 5-digit numeric strings are serials', () => {
    expect(date.parse('45992')).toBe('2025-12-01');
    expect(date.parse('45992.75')).toBe('2025-12-01');
    expect(date.parse('2568')).toBeNull();
    expect(date.parse('9999')).toBeNull();
    expect(date.parse('123456')).toBeNull();
  });

  it('dayFirst: false reads month first', () => {
    expect(date.parse('12/01/2025', { dayFirst: false })).toBe('2025-12-01');
    expect(date.parse('12/01/2025')).toBe('2025-01-12');
  });

  it('accepts Thai digits', () => {
    expect(date.parse('๑/๑๒/๒๕๖๘')).toBe('2025-12-01');
  });

  it('converts ISO instants to the calendar date in opts.tz (Review Focus 3)', () => {
    expect(date.parse('2025-11-30T20:00:00Z')).toBe('2025-11-30');
    expect(date.parse('2025-11-30T20:00:00Z', { tz: 'Asia/Bangkok' })).toBe('2025-12-01');
    expect(date.parse('2025-11-30T20:00:00Z', { tz: '+07:00' })).toBe('2025-12-01');
  });

  it('ignores the Excel time fraction in parse but keeps it in parseDateTime (Review Focus 4)', () => {
    expect(date.parse(45992.75)).toBe('2025-12-01');
    expect(date.parseDateTime(45992.75)).toBe('2025-12-01T18:00:00+00:00');
    expect(date.parseDateTime(45992.75, { tz: 'Asia/Bangkok' })).toBe('2025-12-01T18:00:00+07:00');
  });

  it('treats 4-digit years ≥ 2400 as Buddhist era', () => {
    expect(date.parse('01/12/2399')).toBe('2399-12-01');
    expect(date.parse('01/12/2400')).toBe('1857-12-01');
    expect(date.parse('2568-12-01')).toBe('2025-12-01');
  });

  it('requires twoDigitYear for 2-digit years', () => {
    expect(date.parse('1/12/68')).toBeNull();
    expect(date.parse('1/12/68', { twoDigitYear: 'BE' })).toBe('2025-12-01');
    expect(date.parse('1/12/68', { twoDigitYear: 'CE' })).toBe('1968-12-01');
    expect(date.parse('1/12/25', { twoDigitYear: 'CE' })).toBe('2025-12-01');
    expect(date.parse('1/12/49', { twoDigitYear: 'CE' })).toBe('2049-12-01');
    expect(date.parse('1/12/50', { twoDigitYear: 'CE' })).toBe('1950-12-01');
    expect(date.parse('1 ธ.ค. 68', { twoDigitYear: 'BE' })).toBe('2025-12-01');
  });

  it('parses month names', () => {
    expect(date.parse('1 ธันวาคม 2568')).toBe('2025-12-01');
    expect(date.parse('15 ก.พ. 2568')).toBe('2025-02-15');
    expect(date.parse('01-Dec-2025')).toBe('2025-12-01');
    expect(date.parse('Dec 1, 2025')).toBe('2025-12-01');
    expect(date.parse('1 Foo 2025')).toBeNull();
  });

  it('rejects impossible dates and junk', () => {
    expect(date.parse('31/02/2025')).toBeNull();
    expect(date.parse('2025-13-01')).toBeNull();
    expect(date.parse('abc')).toBeNull();
    expect(date.parse('')).toBeNull();
    expect(date.parse(undefined)).toBeNull();
    expect(date.parse(true)).toBeNull();
    expect(date.parse(new Date('x'))).toBeNull();
    expect(date.parse(new Date('2025-12-01T00:00:00Z'))).toBe('2025-12-01');
  });

  it('wall-clock inputs are read in opts.tz', () => {
    expect(date.parseDateTime('2025-12-01 09:30', { tz: 'Asia/Bangkok' })).toBe(
      '2025-12-01T09:30:00+07:00'
    );
    expect(date.parseDateTime('2025-12-01')).toBe('2025-12-01T00:00:00+00:00');
    expect(date.parseDateTime('1/12/2568 9:05:07 น.')).toBe('2025-12-01T09:05:07+00:00');
    expect(date.parseDateTime('1/12/2568 9:05 PM')).toBe('2025-12-01T21:05:00+00:00');
    expect(date.parseDateTime('1/12/2568 25:00')).toBeNull();
  });

  it('wall times skipped by DST stay consistent with their instant', () => {
    expect(date.parseDateTime('2025-03-30 02:30', { tz: 'Europe/Berlin' })).toBe(
      '2025-03-30T03:30:00+02:00'
    );
    expect(date.parseDateTime('2025-07-01 12:00', { tz: 'Europe/Berlin' })).toBe(
      '2025-07-01T12:00:00+02:00'
    );
  });

  it('format agrees with the date pipe for ISO instants', () => {
    expect(date.format('2025-11-30T20:00:00Z', 'YYYY-MM-DD HH:mm')).toBe('2025-11-30 20:00');
    expect(date.format('2025-11-30T20:00:00Z', 'DD/MM/BBBB HH:mm', 'Asia/Bangkok')).toBe(
      '01/12/2568 03:00'
    );
  });

  it('add / diff arithmetic', () => {
    expect(date.add('2025-03-31', -1, 'months')).toBe('2025-02-28');
    expect(date.add('2024-02-29', 1, 'years')).toBe('2025-02-28');
    expect(date.add('2025-12-31', 1, 'days')).toBe('2026-01-01');
    expect(date.add('2025-12-01', 90, 'minutes')).toBe('2025-12-01T01:30:00+00:00');
    expect(date.add('x', 1, 'days')).toBeNull();
    expect(date.add('2025-12-01', 1, 'fortnights')).toBeNull();
    expect(date.diff('2025-12-31', '2025-12-01', 'days')).toBe(-30);
    expect(date.diff('2025-01-31', '2025-02-28', 'months')).toBe(0);
    expect(date.diff('2025-01-31', '2025-03-31', 'months')).toBe(2);
    expect(date.diff('2000-06-15', '2025-06-14', 'years')).toBe(24);
    expect(date.diff('2025-12-01T00:00:00Z', '2025-12-01T07:00:00+07:00', 'hours')).toBe(0);
  });
});
