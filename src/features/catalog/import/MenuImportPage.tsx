import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Camera, CheckCircle2, Download, FileSpreadsheet, ImagePlus, Pencil, Plus, RefreshCw, Trash2, Upload, X } from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, Checkbox, Input, Modal, PageHeader, SearchableSelect, type BadgeTone } from '@/components/ui';
import { useToast } from '@/contexts/ToastContext';
import { useI18n, useTranslation, type TranslationKey } from '@/i18n';
import { cn } from '@/lib/cn';
import { ROUTES } from '@/routes/paths';
import type { CatalogItem, Category } from '@/types/catalog';
import { blankRow, checkRows, planOf, undecided, type CheckedRow, type FieldKey, type ImportRow, type Issue, type RowKind, type RowStatus } from './importModel';
import { downloadTemplate, readSpreadsheet, rowsFromTable } from './excelImport';
import { applyPlan, loadCatalog, photoCapabilities, readPhotos, type ImportResult } from './menuImportService';

type Step = 'source' | 'review' | 'done';
type Filter = 'all' | RowStatus;
const STATUS_TONE: Record<RowStatus, BadgeTone> = { new: 'success', changed: 'warning', same: 'neutral', error: 'danger', excluded: 'neutral' };

/**
 * Import items from photos of a printed menu or from an Excel file. Nothing is saved until the last step: every row is
 * checked, matched against the catalog (SKU, barcode, then name) and shown with what would change; matching items
 * need an answer — overwrite or skip — and the person confirms the totals before anything is written.
 */
export default function MenuImportPage() {
  const { t } = useTranslation();
  const { language } = useI18n();
  const toast = useToast();
  const navigate = useNavigate();
  const tk = (k: string, v?: Record<string, string | number>) => t(`catalogImport.${k}` as TranslationKey, v);

  const [step, setStep] = useState<Step>('source');
  const [kind, setKind] = useState<RowKind>('service');
  const [caps, setCaps] = useState<{ photos: boolean; maxImages: number } | null>(null);
  const [catalog, setCatalog] = useState<{ items: CatalogItem[]; categories: Category[] } | null>(null);
  const [photos, setPhotos] = useState<File[]>([]);
  const [hint, setHint] = useState('');
  const [busy, setBusy] = useState<{ label: string; done: number; total: number } | null>(null);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const photoInput = useRef<HTMLInputElement>(null), cameraInput = useRef<HTMLInputElement>(null), excelInput = useRef<HTMLInputElement>(null);

  useEffect(() => { void photoCapabilities().then(setCaps); void loadCatalog().then(setCatalog).catch(() => setCatalog({ items: [], categories: [] })); }, []);

  const checked = useMemo(() => (catalog ? checkRows(rows, catalog.items, catalog.categories) : []), [rows, catalog]);
  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: checked.length, new: 0, changed: 0, same: 0, error: 0, excluded: 0 };
    for (const x of checked) c[x.status]++;
    return c;
  }, [checked]);
  const plan = useMemo(() => planOf(checked), [checked]);
  const waiting = undecided(checked);
  const shown = checked.filter((c) => filter === 'all' || c.status === filter);

  const setRow = (key: string, patch: Partial<ImportRow>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const decideAll = (decision: 'overwrite' | 'skip') =>
    setRows((rs) => rs.map((r) => (checked.find((c) => c.row.key === r.key)?.status === 'changed' ? { ...r, decision } : r)));

  async function readTheExcel(file: File) {
    setBusy({ label: tk('readingFile'), done: 0, total: 1 });
    try {
      const table = await readSpreadsheet(file);
      const { rows: got, missing } = rowsFromTable(table, kind);
      if (missing.length || got.length === 0) { toast.error(tk('fileNoRows'), tk('fileNoRowsHint')); return; }
      setRows(got); setProblems([]); setFilter('all'); setStep('review');
    } catch (e) { toast.error(tk('fileUnreadable'), e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); if (excelInput.current) excelInput.current.value = ''; }
  }

  async function readThePhotos() {
    setBusy({ label: tk('readingPhotos'), done: 0, total: photos.length });
    try {
      const r = await readPhotos(photos, kind, hint, (done, total) => setBusy({ label: tk('readingPhotos'), done, total }));
      setProblems([...r.problems.map((p) => `${p.name}: ${p.message}`), ...r.notes]);
      if (r.rows.length === 0) { toast.error(tk('photosNoRows'), r.problems[0]?.message ?? tk('photosNoRowsHint')); return; }
      setRows(r.rows); setFilter('all'); setStep('review');
    } finally { setBusy(null); }
  }

  async function runImport() {
    setConfirm(false);
    const total = plan.categories.length + plan.create.length + plan.overwrite.length;
    setBusy({ label: tk('saving'), done: 0, total });
    try {
      const r = await applyPlan(plan, (done, all) => setBusy({ label: tk('saving'), done, total: all }));
      setResult(r); setStep('done');
      if (r.failed.length) toast.error(tk('doneWithProblems', { n: r.failed.length })); else toast.success(tk('doneToast', { n: r.created.length + r.updated.length }));
    } finally { setBusy(null); }
  }

  const issueText = (i: Issue) => tk(`issue.${i.code}`, i.values);
  const fieldLabel = (f: FieldKey) => tk(`field.${f}`);
  const kindOptions = [{ value: 'service', label: tk('kind.service') }, { value: 'product', label: tk('kind.product') }];

  /* ------------------------------------------------------------------ source */
  if (step === 'source') return (
    <div className="space-y-4" data-testid="menu-import">
      <PageHeader title={tk('title')} description={tk('description')}
        actions={<Button variant="outline" leadingIcon={<ArrowLeft />} onClick={() => navigate(ROUTES.catalog)}>{tk('backToCatalog')}</Button>} />

      <Card><CardBody className="flex flex-wrap items-center gap-3">
        <span className="text-sm font-medium text-ink-800">{tk('theseAre')}</span>
        <div className="w-64"><SearchableSelect value={kind} onChange={(v) => v && setKind(v as RowKind)} options={kindOptions} /></div>
        <span className="text-xs text-ink-500">{tk('theseAreHint')}</span>
      </CardBody></Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card data-testid="import-photos"><CardBody className="space-y-3">
          <h2 className="flex items-center gap-2 text-base font-semibold text-ink-900"><Camera className="h-5 w-5" /> {tk('photosTitle')}</h2>
          <p className="text-sm text-ink-600">{tk('photosText')}</p>
          {caps && !caps.photos && <Alert tone="info" compact>{tk('photosOff')}</Alert>}
          <input ref={photoInput} type="file" accept="image/*" multiple hidden data-testid="photo-input"
            onChange={(e) => { const f = Array.from(e.target.files ?? []); setPhotos((p) => [...p, ...f].slice(0, 20)); e.target.value = ''; }} />
          <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden
            onChange={(e) => { const f = Array.from(e.target.files ?? []); setPhotos((p) => [...p, ...f].slice(0, 20)); e.target.value = ''; }} />
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" leadingIcon={<ImagePlus />} disabled={!caps?.photos} onClick={() => photoInput.current?.click()}>{tk('choosePhotos')}</Button>
            <Button variant="outline" leadingIcon={<Camera />} disabled={!caps?.photos} onClick={() => cameraInput.current?.click()}>{tk('takePhoto')}</Button>
          </div>
          {photos.length > 0 && (
            <>
              <div className="flex flex-wrap gap-2" data-testid="photo-list">
                {photos.map((f, i) => (
                  <div key={`${f.name}-${i}`} className="relative h-20 w-20 overflow-hidden rounded-lg border border-ink-200">
                    <img src={URL.createObjectURL(f)} alt={f.name} className="h-full w-full object-cover" />
                    <button type="button" aria-label={tk('removePhoto')} className="absolute end-1 top-1 rounded-full bg-white/90 p-0.5"
                      onClick={() => setPhotos((p) => p.filter((_, j) => j !== i))}><X className="h-3.5 w-3.5" /></button>
                  </div>
                ))}
              </div>
              <Input value={hint} onChange={(e) => setHint(e.target.value)} placeholder={tk('hintPlaceholder')} />
              <Button leadingIcon={<Upload />} disabled={!!busy || !caps?.photos} onClick={readThePhotos} data-testid="read-photos">{tk('readPhotos', { n: photos.length })}</Button>
            </>
          )}
          <p className="text-xs text-ink-500">{tk('photosTips')}</p>
        </CardBody></Card>

        <Card data-testid="import-excel"><CardBody className="space-y-3">
          <h2 className="flex items-center gap-2 text-base font-semibold text-ink-900"><FileSpreadsheet className="h-5 w-5" /> {tk('excelTitle')}</h2>
          <p className="text-sm text-ink-600">{tk('excelText')}</p>
          <input ref={excelInput} type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" hidden data-testid="excel-input"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void readTheExcel(f); }} />
          <div className="flex flex-wrap gap-2">
            <Button leadingIcon={<Upload />} disabled={!!busy} onClick={() => excelInput.current?.click()}>{tk('chooseExcel')}</Button>
            <Button variant="outline" leadingIcon={<Download />} onClick={() => void downloadTemplate(language)}>{tk('template')}</Button>
          </div>
          <p className="text-xs text-ink-500">{tk('excelColumns')}</p>
        </CardBody></Card>
      </div>
      {busy && <Progress {...busy} />}
    </div>
  );

  /* ------------------------------------------------------------------ done */
  if (step === 'done' && result) return (
    <div className="space-y-4" data-testid="menu-import-done">
      <PageHeader title={tk('doneTitle')} description={tk('doneText', { created: result.created.length, updated: result.updated.length, categories: result.categories })}
        actions={<>
          <Button variant="outline" leadingIcon={<RefreshCw />} onClick={() => { setRows([]); setPhotos([]); setResult(null); setStep('source'); void loadCatalog().then(setCatalog); }}>{tk('importMore')}</Button>
          <Button onClick={() => navigate(ROUTES.catalog)}>{tk('openCatalog')}</Button>
        </>} />
      {result.failed.length > 0 && (
        <Alert tone="danger" title={tk('failedTitle', { n: result.failed.length })}>
          <ul className="list-disc ps-5">{result.failed.map((f, i) => <li key={i}>{f.name}: {f.message}</li>)}</ul>
        </Alert>
      )}
      <Card><CardBody className="space-y-2">
        <p className="text-sm text-ink-600">{tk('customiseHint')}</p>
        <div className="divide-y divide-ink-100" data-testid="imported-list">
          {[...result.created.map((i) => ({ i, how: 'created' })), ...result.updated.map((i) => ({ i, how: 'updated' }))].map(({ i, how }) => (
            <div key={i.id} className="flex items-center gap-3 py-2">
              <Badge tone={how === 'created' ? 'success' : 'warning'}>{tk(`how.${how}`)}</Badge>
              <span className="flex-1 truncate text-sm text-ink-900">{language === 'ar' ? i.nameAr : i.nameEn}</span>
              <span className="numeric text-sm text-ink-600">{(i.priceH / 100).toFixed(2)}</span>
              <Button size="sm" variant="ghost" leadingIcon={<Pencil />} onClick={() => navigate(`${ROUTES.catalog}?edit=${i.id}`)}>{tk('customise')}</Button>
            </div>
          ))}
        </div>
      </CardBody></Card>
    </div>
  );

  /* ------------------------------------------------------------------ review */
  return (
    <div className="space-y-4" data-testid="menu-import-review">
      <PageHeader title={tk('reviewTitle')} description={tk('reviewText')}
        actions={<>
          <Button variant="outline" leadingIcon={<ArrowLeft />} onClick={() => setStep('source')}>{tk('back')}</Button>
          <Button leadingIcon={<CheckCircle2 />} disabled={!!busy || waiting > 0 || plan.create.length + plan.overwrite.length === 0} onClick={() => setConfirm(true)} data-testid="import-next">
            {tk('checkAndImport')}
          </Button>
        </>} />

      {problems.length > 0 && <Alert tone="warning" title={tk('photoProblems')}><ul className="list-disc ps-5">{problems.map((p, i) => <li key={i}>{p}</li>)}</ul></Alert>}
      {waiting > 0 && (
        <Alert tone="warning" title={tk('decideTitle', { n: waiting })}>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" onClick={() => decideAll('overwrite')} data-testid="overwrite-all">{tk('overwriteAll')}</Button>
            <Button size="sm" variant="outline" onClick={() => decideAll('skip')} data-testid="skip-all">{tk('skipAll')}</Button>
          </div>
        </Alert>
      )}

      <div className="flex flex-wrap items-center gap-2" role="tablist">
        {(['all', 'new', 'changed', 'same', 'error', 'excluded'] as Filter[]).map((f) => (
          <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} data-filter={f}
            className={cn('rounded-full border px-3 py-1 text-sm', filter === f ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-ink-200 text-ink-600')}>
            {tk(`filter.${f}`)} <span className="numeric font-semibold">{counts[f]}</span>
          </button>
        ))}
        <span className="flex-1" />
        <Button size="sm" variant="ghost" leadingIcon={<Plus />} onClick={() => setRows((r) => [...r, blankRow('excel', r.length + 2, kind)])}>{tk('addRow')}</Button>
      </div>

      <Card><div className="overflow-x-auto">
        <table className="w-full min-w-[1100px] text-sm" data-testid="import-table">
          <thead className="bg-ink-50 text-start text-xs uppercase text-ink-500">
            <tr>
              <th className="w-10 p-2" />
              <th className="w-28 p-2 text-start">{tk('col.status')}</th>
              <th className="p-2 text-start">{tk('field.nameEn')}</th>
              <th className="p-2 text-start">{tk('field.nameAr')}</th>
              <th className="p-2 text-start">{tk('field.category')}</th>
              <th className="w-36 p-2 text-start">{tk('field.kind')}</th>
              <th className="w-24 p-2 text-start">{tk('field.price')}</th>
              <th className="w-28 p-2 text-start">{tk('field.sku')}</th>
              <th className="w-20 p-2 text-start">{tk('field.stock')}</th>
              <th className="w-10 p-2" />
            </tr>
          </thead>
          <tbody>
            {shown.map((c) => <ReviewRow key={c.row.key} c={c} open={open === c.row.key} onToggle={() => setOpen(open === c.row.key ? null : c.row.key)}
              setRow={setRow} remove={() => setRows((rs) => rs.filter((r) => r.key !== c.row.key))} tk={tk} issueText={issueText} fieldLabel={fieldLabel} kindOptions={kindOptions} />)}
            {shown.length === 0 && <tr><td colSpan={10} className="p-6 text-center text-ink-500">{tk('nothingHere')}</td></tr>}
          </tbody>
        </table>
      </div></Card>

      <Modal open={confirm} onClose={() => setConfirm(false)} title={tk('confirmTitle')} size="md"
        footer={<>
          <Button variant="outline" onClick={() => setConfirm(false)}>{tk('back')}</Button>
          <Button onClick={runImport} data-testid="import-confirm">{tk('importNow')}</Button>
        </>}>
        <div className="space-y-2 text-sm" data-testid="import-summary">
          <SummaryLine n={plan.categories.length} label={tk('sum.categories')} detail={plan.categories.map((c) => c.nameEn).join(', ')} />
          <SummaryLine n={plan.create.length} label={tk('sum.create')} />
          <SummaryLine n={plan.overwrite.length} label={tk('sum.overwrite')} />
          <SummaryLine n={plan.skip} label={tk('sum.skip')} />
          <SummaryLine n={plan.same} label={tk('sum.same')} />
          {plan.blocked > 0 && <SummaryLine n={plan.blocked} label={tk('sum.blocked')} tone="danger" />}
          <p className="pt-2 text-xs text-ink-500">{tk('confirmNote')}</p>
        </div>
      </Modal>
      {busy && <Progress {...busy} />}
    </div>
  );
}

function SummaryLine({ n, label, detail, tone }: { n: number; label: string; detail?: string; tone?: 'danger' }) {
  return (
    <div className="flex items-baseline gap-3">
      <span className={cn('numeric w-10 text-end text-lg font-semibold', tone === 'danger' ? 'text-danger-600' : 'text-ink-900')}>{n}</span>
      <span className="text-ink-700">{label}{detail ? <span className="block text-xs text-ink-500">{detail}</span> : null}</span>
    </div>
  );
}

function Progress({ label, done, total }: { label: string; done: number; total: number }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="fixed inset-x-0 bottom-4 z-50 mx-auto w-[min(28rem,calc(100%-2rem))] rounded-xl border border-ink-200 bg-white p-4 shadow-lg" role="status" data-testid="import-progress">
      <div className="mb-2 flex justify-between text-sm"><span>{label}</span><span className="numeric">{done}/{total}</span></div>
      <div className="h-2 overflow-hidden rounded-full bg-ink-100"><div className="h-full bg-brand-500 transition-all" style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

function ReviewRow({ c, open, onToggle, setRow, remove, tk, issueText, fieldLabel, kindOptions }: {
  c: CheckedRow; open: boolean; onToggle: () => void; setRow: (key: string, patch: Partial<ImportRow>) => void; remove: () => void;
  tk: (k: string, v?: Record<string, string | number>) => string; issueText: (i: Issue) => string; fieldLabel: (f: FieldKey) => string;
  kindOptions: { value: string; label: string }[];
}) {
  const r = c.row;
  const bad = (f: string) => c.errors.some((e) => e.field === f || (f.startsWith('name') && e.field === 'name'));
  const cell = (f: keyof ImportRow, opts: { dir?: 'rtl' | 'ltr'; width?: string } = {}) => (
    <Input inputSize="sm" value={String(r[f] ?? '')} dir={opts.dir} className={cn(opts.width, bad(f as string) && 'border-danger-500')} data-field={f}
      onChange={(e) => setRow(r.key, { [f]: e.target.value } as Partial<ImportRow>)} />
  );
  return (
    <>
      <tr className={cn('border-t border-ink-100 align-top', !r.include && 'opacity-50')} data-testid="import-row" data-status={c.status}>
        <td className="p-2"><Checkbox checked={r.include} onChange={(e) => setRow(r.key, { include: e.target.checked })} aria-label={tk('include')} /></td>
        <td className="p-2">
          <button type="button" onClick={onToggle} className="text-start">
            <Badge tone={STATUS_TONE[c.status]} dot>{tk(`status.${c.status}`)}</Badge>
            {(c.errors.length + c.warnings.length + c.changes.length > 0) && <span className="mt-1 block text-xs text-brand-600 underline">{tk(open ? 'hideDetails' : 'details')}</span>}
          </button>
        </td>
        <td className="p-2">{cell('nameEn')}</td>
        <td className="p-2">{cell('nameAr', { dir: 'rtl' })}</td>
        <td className="space-y-1 p-2">{cell('categoryEn')}{cell('categoryAr', { dir: 'rtl' })}</td>
        <td className="p-2"><SearchableSelect size="sm" value={r.kind} onChange={(v) => v && setRow(r.key, { kind: v as RowKind })} options={kindOptions} /></td>
        <td className="p-2">{cell('price', { dir: 'ltr' })}</td>
        <td className="p-2">{cell('sku', { dir: 'ltr' })}</td>
        <td className="p-2">{cell('stock', { dir: 'ltr' })}</td>
        <td className="p-2"><Button size="icon" variant="ghost" aria-label={tk('removeRow')} onClick={remove}><Trash2 className="h-4 w-4" /></Button></td>
      </tr>
      {(open || c.status === 'changed' || c.status === 'error') && (c.errors.length + c.warnings.length + c.changes.length > 0) && (
        <tr className="bg-ink-50/60" data-testid="import-row-details">
          <td />
          <td colSpan={9} className="space-y-2 p-3">
            {c.errors.map((e, i) => <p key={`e${i}`} className="text-sm text-danger-700">● {issueText(e)}</p>)}
            {c.match && (
              <p className="text-sm text-ink-700">{tk('matches', { name: c.match.nameEn || c.match.nameAr, by: tk(`by.${c.matchedBy}`) })}</p>
            )}
            {c.changes.length > 0 && (
              <table className="text-sm" data-testid="changes">
                <tbody>{c.changes.map((ch) => (
                  <tr key={ch.field}><td className="pe-4 text-ink-500">{fieldLabel(ch.field)}</td>
                    <td className="pe-2 text-ink-500 line-through">{ch.from || '—'}</td><td className="pe-2">→</td><td className="font-medium text-ink-900">{ch.to}</td></tr>
                ))}</tbody>
              </table>
            )}
            {c.status === 'changed' && (
              <div className="flex gap-2" data-testid="decision">
                <Button size="sm" variant={r.decision === 'overwrite' ? 'primary' : 'outline'} onClick={() => setRow(r.key, { decision: 'overwrite' })}>{tk('overwrite')}</Button>
                <Button size="sm" variant={r.decision === 'skip' ? 'primary' : 'outline'} onClick={() => setRow(r.key, { decision: 'skip' })}>{tk('skip')}</Button>
              </div>
            )}
            {open && c.warnings.map((w, i) => <p key={`w${i}`} className="text-sm text-warning-700">● {issueText(w)}</p>)}
            {open && <p className="text-xs text-ink-400">{tk(r.source === 'photo' ? 'fromPhoto' : 'fromLine', { n: r.origin })}</p>}
          </td>
        </tr>
      )}
    </>
  );
}
