import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableEmptyRow } from '@/components/ui';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/cn';
import { formatCell, type ReportResult } from '@/services/reportService';

const numeric = (type: string) => type === 'money' || type === 'number';

/** A report's rows: data, subtotal rows per group, and the grand total. Money in riyals, numbers aligned to the end. */
export function ReportTable({ result }: { result: ReportResult }) {
  const { t, language } = useTranslation();
  const cols = result.columns;
  return (
    <Table data-testid="report-table">
      <TableHead>
        <tr>
          {cols.map((c) => (
            <TableHeaderCell key={c.key} numeric={numeric(c.type)}>
              {c.label}
              {c.type === 'money' ? <span className="ms-1 text-ink-400">({t('rpt.sar')})</span> : null}
            </TableHeaderCell>
          ))}
        </tr>
      </TableHead>
      <TableBody paged={false}>
        {result.rows.length === 0 && <TableEmptyRow colSpan={cols.length}>{t('rpt.noRows')}</TableEmptyRow>}
        {result.rows.map((row, i) => {
          const sub = row.kind === 'subtotal';
          return (
            <TableRow key={i} data-kind={row.kind} className={cn(sub && 'bg-ink-50 font-semibold')}>
              {cols.map((c, j) => (
                <TableCell key={c.key} numeric={numeric(c.type)}>
                  {sub && j === 0 && !numeric(c.type) ? `${t('rpt.subtotal')} · ${row.group ?? ''}` : formatCell(row.cells[j], c.type, language)}
                </TableCell>
              ))}
            </TableRow>
          );
        })}
        {result.totals && result.rows.length > 0 && (
          <TableRow data-kind="total" className="border-t-2 border-ink-300 bg-ink-100 font-bold">
            {cols.map((c, j) => (
              <TableCell key={c.key} numeric={numeric(c.type)}>
                {j === 0 && !numeric(c.type) ? t('rpt.grandTotal') : formatCell(result.totals?.[j], c.type, language)}
              </TableCell>
            ))}
          </TableRow>
        )}
      </TableBody>
    </Table>
  );
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);

/** A4 print of a report: logo, business, branch, title, period, generated time; table with subtotals and total;
    page numbers and "Powered by Nazad" in the footer. */
export function reportPrintHtml(r: ReportResult, logo: string | null, lang: string, labels: { period: string; generated: string; subtotal: string; total: string; rows: string; page: string; sar: string; filters?: string; zone?: string; run?: string; none?: string }): string {
  const dir = lang === 'ar' ? 'rtl' : 'ltr';
  const head = r.columns.map((c) => `<th class="${numeric(c.type) ? 'num' : ''}">${esc(c.label)}${c.type === 'money' ? ` (${esc(labels.sar)})` : ''}</th>`).join('');
  const body = r.rows.map((row) => {
    const sub = row.kind === 'subtotal';
    return `<tr class="${sub ? 'sub' : ''}">${r.columns.map((c, j) => `<td class="${numeric(c.type) ? 'num' : ''}">${esc(sub && j === 0 && !numeric(c.type) ? `${labels.subtotal} · ${row.group ?? ''}` : formatCell(row.cells[j], c.type, lang))}</td>`).join('')}</tr>`;
  }).join('');
  const total = r.totals && r.rows.length > 0
    ? `<tr class="tot">${r.columns.map((c, j) => `<td class="${numeric(c.type) ? 'num' : ''}">${esc(j === 0 && !numeric(c.type) ? labels.total : formatCell(r.totals?.[j], c.type, lang))}</td>`).join('')}</tr>` : '';
  const landscape = r.columns.length > 6;
  return `<!doctype html><html lang="${lang}" dir="${dir}"><head><meta charset="utf-8"><title>${esc(r.title)}</title><style>
    @page { size: A4 ${landscape ? 'landscape' : 'portrait'}; margin: 12mm 10mm 16mm; @bottom-center { content: "${esc(labels.page)} " counter(page) " / " counter(pages); font-size: 8pt; color: #6b7280; } }
    * { box-sizing: border-box; } body { font-family: 'Noto Sans', 'Noto Sans Arabic', Tahoma, Arial, sans-serif; color: #111827; font-size: 9pt; margin: 0; }
    header { display: flex; align-items: center; gap: 12px; border-bottom: 1px solid #d1d5db; padding-bottom: 8px; margin-bottom: 10px; }
    header img { max-height: 54px; max-width: 140px; } header .who { flex: 1; } header .biz { font-size: 14pt; font-weight: 700; }
    header .branch { color: #4b5563; } header .title { font-size: 12pt; font-weight: 600; margin-top: 4px; } header .meta { text-align: end; color: #4b5563; font-size: 8.5pt; }
    table { width: 100%; border-collapse: collapse; } thead { display: table-header-group; }
    th { background: #0f2030; color: #fff; text-align: start; padding: 5px 4px; font-size: 8pt; } td { padding: 3.5px 4px; border-bottom: 0.5px solid #e5e7eb; }
    tr:nth-child(even) td { background: #f9fafb; } .num { text-align: end; white-space: nowrap; }
    tr { break-inside: avoid; page-break-inside: avoid; } .scope { margin: 0 0 8px; color: #374151; } .tiles { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin: 0 0 10px; } .tile { border: 0.5px solid #d1d5db; border-radius: 6px; padding: 5px 7px; } .tl { font-size: 7pt; color: #6b7280; text-transform: uppercase; } .tv { font-size: 11pt; font-weight: 700; } .none { padding: 18px 0; color: #4b5563; }
    tr.sub td { background: #eef2f7; font-weight: 600; } tr.tot td { background: #dbe4ee; font-weight: 700; border-top: 1px solid #0f2030; }
    footer { position: fixed; bottom: -10mm; left: 0; right: 0; display: flex; justify-content: space-between; font-size: 7.5pt; color: #6b7280; border-top: 0.5px solid #d1d5db; padding-top: 3px; }
  </style></head><body>
    <header>${logo ? `<img src="${esc(logo)}" alt="">` : ''}<div class="who"><div class="biz">${esc(r.business)}</div><div class="branch">${esc(r.branch ?? '')}</div><div class="title">${esc(r.title)}</div></div>
      <div class="meta">${esc(labels.period)}: ${esc(r.period)}<br>${esc(labels.generated)}: ${esc(r.generatedAt)}${r.zone ? ` (${esc(r.zone)})` : ''}${r.runId ? `<br>${esc(labels.run ?? 'Run')} #${r.runId}` : ''}</div></header>
    ${r.summary && r.summary.length ? `<div class="tiles">${r.summary.map((s) => `<div class="tile"><div class="tl">${esc(s.label)}</div><div class="tv">${esc(s.value)}</div></div>`).join('')}</div>` : ''}
    ${r.filters ? `<p class="scope">${esc(labels.filters ?? 'Filters')}: ${esc(r.filters)}</p>` : ''}
    ${r.rows.length === 0 ? `<p class="none">${esc(labels.none ?? 'No records for the selected scope.')}</p>` : `<table><thead><tr>${head}</tr></thead><tbody>${body}${total}</tbody></table>`}
    <footer><span>${esc(labels.generated)} ${esc(r.generatedAt)}${r.zone ? ` ${esc(r.zone)}` : ''} · ${r.rowCount} ${esc(labels.rows)}${r.runId ? ` · #${r.runId}` : ''}</span><span>Powered by <b>Nazad</b></span></footer>
  </body></html>`;
}
