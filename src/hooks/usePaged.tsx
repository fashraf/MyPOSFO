import { useEffect, useState } from 'react';
import { Pagination } from '@/components/ui/Pagination';
import { TABLE_PAGE_SIZE } from '@/components/ui/Table';

/**
 * Paging for grids and lists that are not built from <TableBody> (which pages itself): at most 25 rows at a time.
 * Returns the rows of the current page and the pager to render under them (null when one page is enough).
 */
export function usePaged<T>(items: readonly T[], pageSize = TABLE_PAGE_SIZE) {
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(items.length / pageSize));
  useEffect(() => setPage(1), [items.length]);
  const current = Math.min(page, pages);
  const rows = items.slice((current - 1) * pageSize, current * pageSize);
  const pager =
    items.length > pageSize ? <Pagination page={current} pageSize={pageSize} total={items.length} onPageChange={setPage} /> : null;
  return { rows, pager };
}
