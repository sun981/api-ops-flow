import React, { useMemo, useRef, useState } from 'react';

interface VirtualTableProps<T> {
  items: T[];
  rowHeight: number;
  maxHeight: number;
  overscan?: number;
  colSpan: number;
  header: React.ReactNode;
  renderRow: (item: T, index: number) => React.ReactNode;
  tableClassName?: string;
  containerClassName?: string;
}

/**
 * Lightweight zero-dependency windowed virtualizer for 10,000+ row tables
 * (Excel Input grid, Execution Monitor, Permanent Audit Logs).
 */
export function VirtualTable<T>({
  items,
  rowHeight,
  maxHeight,
  overscan = 8,
  colSpan,
  header,
  renderRow,
  tableClassName = 'w-full border-collapse text-xs',
  containerClassName = 'overflow-auto',
}: VirtualTableProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);

  const { startIndex, endIndex, topSpacer, bottomSpacer } = useMemo(() => {
    const total = items.length;
    const visibleCount = Math.ceil(maxHeight / rowHeight);
    const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
    const end = Math.min(total, start + visibleCount + overscan * 2);
    return {
      startIndex: start,
      endIndex: end,
      topSpacer: start * rowHeight,
      bottomSpacer: Math.max(0, (total - end) * rowHeight),
    };
  }, [items.length, maxHeight, overscan, rowHeight, scrollTop]);

  const visibleSlice = useMemo(
    () => items.slice(startIndex, endIndex),
    [items, startIndex, endIndex]
  );

  return (
    <div
      ref={containerRef}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      style={{ maxHeight }}
      className={containerClassName}
    >
      <table className={tableClassName}>
        {header}
        <tbody>
          {topSpacer > 0 && (
            <tr aria-hidden="true">
              <td colSpan={colSpan} style={{ height: topSpacer, padding: 0, border: 0 }} />
            </tr>
          )}
          {visibleSlice.map((item, idx) => renderRow(item, startIndex + idx))}
          {bottomSpacer > 0 && (
            <tr aria-hidden="true">
              <td colSpan={colSpan} style={{ height: bottomSpacer, padding: 0, border: 0 }} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
