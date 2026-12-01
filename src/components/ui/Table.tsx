import { Children, useEffect, useState, type HTMLAttributes, type ReactNode, type ThHTMLAttributes, type TdHTMLAttributes } from 'react';
import { Pagination } from './Pagination';
import { cn } from '@/lib/cn';

/**
 * Thin semantic wrappers around a real <table>. Composed, not configured —
 * every screen has different columns, so a "column config" object always ends
 * up fighting the screen that needs something slightly different.
 */

export interface TableProps extends HTMLAttributes<HTMLTableElement> {
  /** Wrap in a horizontally scrollable container. On by default. */
  scrollable?: boolean;
}

export function Table({ className, scrollable = true, ...props }: TableProps) {
  const table = (
    <table className={cn('w-full border-collapse text-start text-base', className)} {...props} />
  );

  if (!scrollable) return table;
  /* `relative` keeps absolutely positioned children (sr-only labels, badges)
     inside the scroller; without it they escape and widen the whole page on phones. */
  /* `overscroll-x-contain`: a sideways swipe at the table's edge stops there
     instead of dragging the page (or triggering browser back) on a phone. */
  return <div className="relative w-full max-w-full overflow-x-auto overscroll-x-contain">{table}</div>;
}

export function TableHead({ className, ...props }: HTMLAttributes<HTMLTableSectionElement>) {
  return <thead className={cn('bg-ink-50/70', className)} {...props} />;
}

/** Every grid shows at most this many rows at a time. */
export const TABLE_PAGE_SIZE = 25;

export interface TableBodyProps extends HTMLAttributes<HTMLTableSectionElement> {
  /**
   * Rows past 25 go on further pages, with the pager as the last row. On by default, so every grid is paged; a
   * screen that already pages on the server (25 rows at a time) is unaffected, and `paged={false}` turns it off.
   */
  paged?: boolean;
  pageSize?: number;
}

export function TableBody({ className, children, paged = true, pageSize = TABLE_PAGE_SIZE, ...props }: TableBodyProps) {
  const rows = Children.toArray(children);
  const total = rows.length;
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  /* A new filter or search: back to the first page. */
  useEffect(() => setPage(1), [total]);
  const current = Math.min(page, pages);
  const needsPager = paged && total > pageSize;
  return (
    <tbody className={cn('divide-y divide-ink-200', className)} {...props}>
      {needsPager ? rows.slice((current - 1) * pageSize, current * pageSize) : children}
      {needsPager && (
        <tr>
          <td colSpan={100} className="p-0">
            <Pagination page={current} pageSize={pageSize} total={total} onPageChange={setPage} />
          </td>
        </tr>
      )}
    </tbody>
  );
}

export interface TableRowProps extends HTMLAttributes<HTMLTableRowElement> {
  /** Adds hover feedback and a pointer cursor for clickable rows. */
  interactive?: boolean;
  selected?: boolean;
}

export function TableRow({ className, interactive, selected, ...props }: TableRowProps) {
  return (
    <tr
      aria-selected={selected || undefined}
      className={cn(
        'transition-colors',
        interactive && 'cursor-pointer hover:bg-ink-50',
        selected && 'bg-brand-50/60',
        className,
      )}
      {...props}
    />
  );
}

export interface TableHeaderCellProps
  extends Omit<ThHTMLAttributes<HTMLTableCellElement>, 'align'> {
  align?: 'start' | 'center' | 'end';
  /** Right-align and use tabular figures for a numeric column. */
  numeric?: boolean;
}

export function TableHeaderCell({
  className,
  align = 'start',
  numeric,
  ...props
}: TableHeaderCellProps) {
  return (
    <th
      scope="col"
      className={cn(
        'whitespace-nowrap border-b border-ink-200 px-3 py-2 text-2xs font-semibold uppercase tracking-wide text-ink-500',
        align === 'start' && 'text-start',
        align === 'center' && 'text-center',
        (align === 'end' || numeric) && 'text-end',
        className,
      )}
      {...props}
    />
  );
}

export interface TableCellProps extends Omit<TdHTMLAttributes<HTMLTableCellElement>, 'align'> {
  align?: 'start' | 'center' | 'end';
  numeric?: boolean;
}

export function TableCell({ className, align = 'start', numeric, ...props }: TableCellProps) {
  return (
    <td
      className={cn(
        'px-3 py-2 align-middle text-sm text-ink-700',
        align === 'start' && 'text-start',
        align === 'center' && 'text-center',
        (align === 'end' || numeric) && 'text-end',
        numeric && 'tabular',
        className,
      )}
      {...props}
    />
  );
}

/** Full-width row used for empty and error states inside a table body. */
export function TableEmptyRow({ colSpan, children }: { colSpan: number; children: ReactNode }) {
  return (
    <tr>
      <td colSpan={colSpan} className="px-4 py-12">
        {children}
      </td>
    </tr>
  );
}
