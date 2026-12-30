import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, ArrowLeft, Camera, Check, CheckCircle2, ChevronDown, ChevronRight, Download, FileSpreadsheet, FileText, ImagePlus,
  Loader2, Pencil, PenLine, Plus, RefreshCw, Sparkles, Trash2, Upload, X,
} from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, Checkbox, Input, Modal, PageHeader, SearchableSelect, type BadgeTone } from '@/components/ui';
import { useSession } from '@/contexts/SessionContext';
import { useToast } from '@/contexts/ToastContext';
import { useI18n, useTranslation, type TranslationKey } from '@/i18n';
import { cn } from '@/lib/cn';
import { ROUTES } from '@/routes/paths';
import { HttpError } from '@/services/http';
import type { CatalogItem, CatalogItemKind, Category } from '@/types/catalog';
import { downloadTemplate, readSpreadsheet, rowsFromTable } from './excelImport';
import {
  blankItem, blankVariant, blocking, commitBody, docFromRows, docKey, findDuplicates, linkCategories, needsDecision, summarise, validateItem,
  type DocCategory, type DocItem, type DuplicateHit, type ImportDoc,
} from './importDoc';
import {
  confirmBatch, discardBatch, getBatch, history, importConfig, loadCatalog, retryBatch, rowsBatch, saveDraft, uploadFiles,
  type Batch, type HistoryRow, type ImportConfig, type ImportResult,
} from './menuImportService';

type Step = 'setup' | 'files' | 'processing' | 'review' | 'done';
type Method = 'image' | 'pdf' | 'camera' | 'excel' | 'manual';
type Filter = 'all' | 'review' | 'failed' | 'duplicates' | 'skipped';
const AI_METHODS: Method[] = ['image', 'pdf', 'camera'];
/** The real steps the server reports for each file, in order. */
const STAGES = ['queued', 'reading', 'languages', 'categories', 'items', 'prices', 'validating', 'preparing', 'ready'] as const;
const STATUS_TONE: Record<string, BadgeTone> = { ok: 'success', review: 'warning', failed: 'danger' };

/**
 * Import a menu or price list: photos, a PDF or the camera (read by AI on the server), an Excel file, or rows typed
 * by hand. Every method ends in the same review: categories (optional) → items → variants, all editable, with
 * unsure and missing fields flagged and look-alikes of existing items held until the person decides. Nothing is saved
 * until the person confirms; the server saves everything in one go.
 */
export default function MenuImportPage() {
  const { t } = useTranslation();
  const { language } = useI18n();
  const toast = useToast();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { branches, activeBranch } = useSession();
  const tk = useCallback((k: string, v?: Record<string, string | number>) => t(`catalogImport.${k}` as TranslationKey, v), [t]);

  const [step, setStep] = useState<Step>('setup');
  const [config, setConfig] = useState<ImportConfig | null>(null);
  const [branchId, setBranchId] = useState<string | null>(null);
  const [kind, setKind] = useState<CatalogItemKind>('product');
  const [method, setMethod] = useState<Method | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [doc, setDoc] = useState<ImportDoc | null>(null);
  const [catalog, setCatalog] = useState<{ items: CatalogItem[]; categories: Category[] } | null>(null);
  const [past, setPast] = useState<HistoryRow[]>([]);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [savedDoc, setSavedDoc] = useState<ImportDoc | null>(null);
  const fileInput = useRef<HTMLInputElement>(null), excelInput = useRef<HTMLInputElement>(null);

  const refreshConfig = useCallback(() => { void importConfig().then(setConfig).catch(() => setConfig(null)); void history().then(setPast); }, []);
  useEffect(() => { refreshConfig(); void loadCatalog().then(setCatalog).catch(() => setCatalog({ items: [], categories: [] })); }, [refreshConfig]);
  useEffect(() => { if (!branchId && branches.length === 1) setBranchId(branches[0].id); else if (!branchId && activeBranch) setBranchId(activeBranch.id); }, [branches, activeBranch, branchId]);

  /* Open an import from History (?batch=12). */
  const openBatch = useCallback(async (id: string) => {
    setBusy(tk('loading'));
    try {
      const b = await getBatch(id);
      setBatch(b); setKind(b.importType); setBranchId(b.branchId ?? null);
      if (b.status === 'processing') setStep('processing');
      else if (b.status === 'imported') { setResult(b.result ?? null); setSavedDoc(b.document); setStep('done'); }
      else startReview(b);
    } catch (e) { toast.error(tk('loadFailed'), e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tk]);
  useEffect(() => { const id = params.get('batch'); if (id) void openBatch(id); }, [params, openBatch]);

  function startReview(b: Batch) {
    const base = b.draft ?? b.document;
    setDoc({ ...base, items: base.items.map((i) => validateItem({ ...i, action: i.action ?? (i.status === 'failed' ? 'skip' : 'new') })) });
    setStep('review');
  }

  /* ---------------------------------------------------------------- processing: poll the real stages */
  useEffect(() => {
    if (step !== 'processing' || !batch) return;
    let stop = false;
    const tick = async () => {
      try {
        const b = await getBatch(batch.batchId);
        if (stop) return;
        setBatch(b);
        if (b.status !== 'processing') { refreshConfig(); return; }
      } catch { /* keep polling; a blip should not end the import */ }
      if (!stop) timer = window.setTimeout(tick, 1500);
    };
    let timer = window.setTimeout(tick, 1200);
    return () => { stop = true; window.clearTimeout(timer); };
  }, [step, batch?.batchId, batch?.status, refreshConfig]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------------------------------------------------------------- draft autosave */
  useEffect(() => {
    if (step !== 'review' || !doc || !batch) return;
    const h = window.setTimeout(() => { void saveDraft(batch.batchId, doc).catch(() => undefined); }, 1500);
    return () => window.clearTimeout(h);
  }, [doc, step, batch]);

  const needBranch = branches.length > 1 && !branchId;
  const aiOff = !config?.aiEnabled;

  async function chooseMethod(m: Method) {
    if (needBranch) { toast.error(tk('chooseBranchFirst')); return; }
    setMethod(m);
    if (m === 'excel') { excelInput.current?.click(); return; }
    if (m === 'manual') {
      setBusy(tk('opening'));
      try { const b = await rowsBatch({ categories: [], items: [blankItem(kind, null)] }, branchId, kind, 'manual'); setBatch(b); startReview(b); }
      catch (e) { toast.error(tk('openFailed'), e instanceof Error ? e.message : String(e)); }
      finally { setBusy(null); }
      return;
    }
    setFiles([]); setStep('files');
  }

  async function readExcel(file: File) {
    setBusy(tk('readingFile'));
    try {
      const table = await readSpreadsheet(file);
      const { rows, missing } = rowsFromTable(table, kind);
      if (missing.length || rows.length === 0) { toast.error(tk('fileNoRows'), tk('fileNoRowsHint')); return; }
      const d = docFromRows(rows, (r) => ({ en: r.variantEn ?? '', ar: r.variantAr ?? '' }));
      const b = await rowsBatch(d, branchId, kind, 'excel', file.name);
      setBatch(b); startReview(b);
    } catch (e) { toast.error(tk('fileUnreadable'), e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); if (excelInput.current) excelInput.current.value = ''; }
  }

  async function upload() {
    if (!method || files.length === 0) return;
    setBusy(tk('uploading'));
    try {
      const b = await uploadFiles(files, branchId, kind, method as 'image' | 'pdf' | 'camera');
      setBatch(b); setStep('processing'); refreshConfig();
    } catch (e) { toast.error(tk('uploadFailed'), e instanceof Error ? e.message : String(e)); refreshConfig(); }
    finally { setBusy(null); }
  }

  async function retry() {
    if (!batch) return;
    setBusy(tk('retrying'));
    try { setBatch(await retryBatch(batch.batchId)); setStep('processing'); }
    catch (e) { toast.error(tk('retryFailed'), e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  }

  const reset = () => { setStep('setup'); setBatch(null); setDoc(null); setFiles([]); setMethod(null); setResult(null); refreshConfig(); void loadCatalog().then(setCatalog); navigate(ROUTES.catalogImport, { replace: true }); };

  const header = (title: string, description?: string, actions?: React.ReactNode) => (
    <PageHeader title={title} description={description}
      actions={actions ?? <Button variant="outline" leadingIcon={<ArrowLeft />} onClick={() => navigate(ROUTES.catalog)}>{tk('backToCatalog')}</Button>} />
  );

  const hiddenExcel = (
    <input ref={excelInput} type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" hidden data-testid="excel-input"
      onChange={(e) => { const f = e.target.files?.[0]; if (f) void readExcel(f); }} />
  );

  /* ================================================================ setup */
  if (step === 'setup') return (
    <div className="space-y-4" data-testid="menu-import">
      {header(tk('title'), tk('description'))}
      {hiddenExcel}
      <Card><CardBody className="grid gap-4 md:grid-cols-2">
        <div className="space-y-1.5">
          <p className="text-sm font-medium text-ink-800">{tk('step.branch')}</p>
          {branches.length <= 1
            ? <p className="text-sm text-ink-600" data-testid="branch-auto">{branches[0] ? (language === 'ar' ? branches[0].nameAr : branches[0].nameEn) : '—'}</p>
            : <SearchableSelect value={branchId ?? ''} onChange={(v) => setBranchId(v || null)} placeholder={tk('chooseBranch')} data-testid="branch-select"
                options={branches.map((b) => ({ value: b.id, label: language === 'ar' ? b.nameAr : b.nameEn }))} />}
          <p className="text-xs text-ink-500">{tk('branchHint')}</p>
        </div>
        <div className="space-y-1.5">
          <p className="text-sm font-medium text-ink-800">{tk('step.type')}</p>
          <div className="flex gap-2" role="radiogroup">
            {(['product', 'service'] as CatalogItemKind[]).map((k) => (
              <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)} data-kind={k}
                className={cn('flex-1 rounded-lg border px-3 py-2 text-sm', kind === k ? 'border-brand-500 bg-brand-50 font-semibold text-brand-700' : 'border-ink-200 text-ink-700')}>
                {tk(`kind.${k}`)}<span className="block text-xs font-normal text-ink-500">{tk(`kindHint.${k}`)}</span>
              </button>
            ))}
          </div>
        </div>
      </CardBody></Card>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-ink-800">{tk('step.method')}</p>
        {config && config.reason !== 'mock' && (
          <span className={cn('rounded-full px-3 py-1 text-sm', config.remaining === 0 ? 'bg-danger-50 text-danger-700' : 'bg-ink-100 text-ink-700')} data-testid="allowance">
            <Sparkles className="me-1 inline h-4 w-4" />{tk('allowance', { used: config.used, max: config.maxUploads })}
          </span>
        )}
      </div>
      {config && aiOff && config.reason !== 'mock' && <div data-testid="ai-off"><Alert tone="info" compact>{tk('aiOff')} {tk('aiOffStill')}</Alert></div>}
      {config?.reason === 'mock' && <Alert tone="info" compact>{tk('aiMock')}</Alert>}
      {config?.budgetBlocked && !aiOff && <Alert tone="warning" compact>{tk('budgetBlocked')}</Alert>}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5" data-testid="methods">
        {([
          { m: 'image', icon: ImagePlus }, { m: 'pdf', icon: FileText }, { m: 'camera', icon: Camera },
          { m: 'excel', icon: FileSpreadsheet }, { m: 'manual', icon: PenLine },
        ] as { m: Method; icon: typeof Camera }[]).map(({ m, icon: Icon }) => {
          const ai = AI_METHODS.includes(m);
          const disabled = !!busy || (ai && (aiOff || (config?.remaining ?? 0) === 0 || !!config?.budgetBlocked));
          return (
            <button key={m} type="button" disabled={disabled} onClick={() => void chooseMethod(m)} data-method={m}
              className={cn('flex flex-col items-start gap-2 rounded-xl border bg-white p-4 text-start transition', disabled ? 'cursor-not-allowed opacity-50' : 'hover:border-brand-400 hover:shadow-sm', 'border-ink-200')}>
              <span className="flex items-center gap-2 font-semibold text-ink-900"><Icon className="h-5 w-5" />{tk(`method.${m}`)}</span>
              <span className="text-xs text-ink-500">{tk(`methodHint.${m}`)}</span>
              {ai && <Badge tone="info">{tk('aiBadge')}</Badge>}
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" size="sm" leadingIcon={<Download />} onClick={() => void downloadTemplate(language, kind === 'service' ? 'service' : 'product')}>{tk('template')}</Button>
      </div>

      {past.length > 0 && (
        <Card data-testid="import-history"><CardBody className="space-y-2">
          <h2 className="text-sm font-semibold text-ink-900">{tk('history')}</h2>
          <div className="divide-y divide-ink-100">
            {past.slice(0, 8).map((h) => (
              <div key={h.batchId} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                <Badge tone={h.status === 'imported' ? 'success' : h.status === 'review' ? 'warning' : h.status === 'failed' ? 'danger' : 'neutral'}>{tk(`batchStatus.${h.status}`)}</Badge>
                <span className="text-ink-700">{tk(`method.${h.method}`)}</span>
                <span className="min-w-0 flex-1 truncate text-ink-500">{h.files.join(', ')}</span>
                <span className="numeric text-ink-500">{new Date(h.createdAtUtc).toLocaleDateString(language === 'ar' ? 'ar-SA-u-nu-latn' : 'en-GB')}</span>
                {h.status !== 'cancelled' && <Button size="sm" variant="ghost" onClick={() => void openBatch(h.batchId)}>{tk(h.status === 'review' ? 'continue' : 'open')}</Button>}
                {/* NQA-09: a draft nobody wants can be thrown away (kept in history as Cancelled). */}
                {['review', 'failed', 'blocked', 'processing'].includes(h.status) && (
                  <Button size="sm" variant="ghost" className="text-danger-700" data-testid={`import-discard-${h.batchId}`}
                    onClick={() => void discardBatch(h.batchId).then(refreshConfig).catch((e: Error) => toast.error(tk('discardFailed'), e.message))}>{tk('discard')}</Button>
                )}
              </div>
            ))}
          </div>
        </CardBody></Card>
      )}
      {busy && <Working label={busy} />}
    </div>
  );

  /* ================================================================ files */
  if (step === 'files' && method) {
    const accept = method === 'pdf' ? 'application/pdf,.pdf' : 'image/jpeg,image/png,image/webp';
    const tooBig = files.filter((f) => config && f.size > config.maxFileMb * 1024 * 1024 && f.type === 'application/pdf');
    const over = config ? files.length > config.remaining : false;
    return (
      <div className="space-y-4" data-testid="menu-import-files">
        {header(tk(`method.${method}`), tk(`filesText.${method}`), <Button variant="outline" leadingIcon={<ArrowLeft />} onClick={() => setStep('setup')}>{tk('back')}</Button>)}
        <input ref={fileInput} type="file" accept={accept} multiple={method !== 'camera'} capture={method === 'camera' ? 'environment' : undefined} hidden data-testid="file-input"
          onChange={(e) => { const f = Array.from(e.target.files ?? []); setFiles((p) => [...p, ...f]); e.target.value = ''; }} />
        <Card><CardBody className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" leadingIcon={method === 'camera' ? <Camera /> : <Plus />} onClick={() => fileInput.current?.click()}>{tk(method === 'camera' ? 'takePhoto' : 'addFiles')}</Button>
            {config && <span className="text-sm text-ink-600" data-testid="files-left">{tk('filesLeft', { n: Math.max(0, config.remaining - files.length), max: config.maxUploads })}</span>}
          </div>
          {files.length > 0 && (
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" data-testid="file-list">
              {files.map((f, i) => (
                <li key={`${f.name}-${i}`} className="flex items-center gap-3 rounded-lg border border-ink-200 p-2">
                  {f.type.startsWith('image/')
                    ? <img src={URL.createObjectURL(f)} alt="" className="h-12 w-12 rounded object-cover" />
                    : <FileText className="h-10 w-10 text-ink-400" />}
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm text-ink-900">{f.name}</span><span className="numeric text-xs text-ink-500">{(f.size / 1024 / 1024).toFixed(1)} MB</span></span>
                  <Button size="icon" variant="ghost" aria-label={tk('removeFile')} onClick={() => setFiles((p) => p.filter((_, j) => j !== i))}><X className="h-4 w-4" /></Button>
                </li>
              ))}
            </ul>
          )}
          {over && <Alert tone="warning" compact>{tk('overAllowance', { n: config!.remaining })}</Alert>}
          {tooBig.length > 0 && <Alert tone="warning" compact>{tk('tooBig', { mb: config!.maxFileMb, names: tooBig.map((f) => f.name).join(', ') })}</Alert>}
          <p className="text-xs text-ink-500">{tk('photosTips', { pages: config?.maxPdfPages ?? 20, mb: config?.maxFileMb ?? 10 })}</p>
          <Button leadingIcon={<Upload />} disabled={files.length === 0 || over || tooBig.length > 0 || !!busy} onClick={() => void upload()} data-testid="upload-files">
            {tk('uploadAndRead', { n: files.length })}
          </Button>
        </CardBody></Card>
        {busy && <Working label={busy} />}
      </div>
    );
  }

  /* ================================================================ processing */
  if (step === 'processing' && batch) {
    const done = batch.status !== 'processing';
    const items = batch.uploads.reduce((n, u) => n + (u.items ?? 0), 0);
    return (
      <div className="space-y-4" data-testid="menu-import-processing" data-status={batch.status}>
        {header(tk(done ? 'readDone' : 'reading'), tk(done ? 'readDoneText' : 'readingText'), <Button variant="outline" leadingIcon={<ArrowLeft />} onClick={reset}>{tk('leave')}</Button>)}
        <div className="grid gap-3 lg:grid-cols-2">
          {batch.uploads.map((u) => <FileStages key={u.uploadId} u={u} tk={tk} />)}
        </div>
        {done && (
          <Card data-testid="read-stats"><CardBody className="space-y-3">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <Stat n={batch.uploads.reduce((n, u) => n + (u.categories ?? 0), 0)} label={tk('sum.categories')} />
              <Stat n={items} label={tk('sum.items')} />
              <Stat n={batch.uploads.reduce((n, u) => n + (u.variants ?? 0), 0)} label={tk('sum.variants')} />
              <Stat n={batch.document.items.filter((i) => i.status === 'review').length} label={tk('sum.review')} tone="warning" />
              <Stat n={batch.uploads.reduce((n, u) => n + (u.failed ?? 0), 0)} label={tk('sum.failed')} tone="danger" />
            </div>
            <div className="flex flex-wrap gap-2">
              {batch.status === 'review' && <Button leadingIcon={<CheckCircle2 />} onClick={() => startReview(batch)} data-testid="go-review">{tk('reviewItems')}</Button>}
              {batch.uploads.some((u) => ['failed', 'blocked'].includes(u.status)) && <Button variant="outline" leadingIcon={<RefreshCw />} onClick={() => void retry()} data-testid="retry">{tk('retry')}</Button>}
              {batch.status !== 'review' && <Button variant="ghost" onClick={reset}>{tk('useExcelInstead')}</Button>}
            </div>
          </CardBody></Card>
        )}
        {!done && <p className="text-xs text-ink-500">{tk('canLeave')}</p>}
        {busy && <Working label={busy} />}
      </div>
    );
  }

  /* ================================================================ done */
  if (step === 'done') {
    const named = new Map((savedDoc?.items ?? doc?.items ?? []).map((i) => [i.key, i]));
    return (
      <div className="space-y-4" data-testid="menu-import-done">
        {header(tk('doneTitle'), result ? tk('doneText', { created: result.created, updated: result.updated, categories: result.categoriesCreated }) : undefined, <>
          <Button variant="outline" leadingIcon={<RefreshCw />} onClick={reset}>{tk('importMore')}</Button>
          <Button onClick={() => navigate(ROUTES.catalog)}>{tk('openCatalog')}</Button>
        </>)}
        {result && (
          <Card><CardBody className="space-y-2">
            <p className="text-sm text-ink-600">{tk('customiseHint')}</p>
            <div className="divide-y divide-ink-100" data-testid="imported-list">
              {result.items.map((r) => {
                const it = named.get(r.key);
                return (
                  <div key={r.key} className="flex items-center gap-3 py-2">
                    <Badge tone={r.action === 'created' ? 'success' : 'warning'}>{tk(`how.${r.action}`)}</Badge>
                    <span className="flex-1 truncate text-sm text-ink-900">{it ? (language === 'ar' ? it.nameAr || it.nameEn : it.nameEn || it.nameAr) : `#${r.itemId}`}</span>
                    {it && it.variants.length > 0 && <span className="text-xs text-ink-500">{tk('nOptions', { n: it.variants.length })}</span>}
                    <Button size="sm" variant="ghost" leadingIcon={<Pencil />} onClick={() => navigate(`${ROUTES.catalog}?edit=${r.itemId}`)}>{tk('customise')}</Button>
                  </div>
                );
              })}
            </div>
          </CardBody></Card>
        )}
      </div>
    );
  }

  /* ================================================================ review */
  if (step === 'review' && doc && batch) return (
    <Review doc={doc} setDoc={setDoc} batch={batch} catalog={catalog} kind={kind} tk={tk} language={language} busy={busy} setBusy={setBusy}
      onBack={reset} onDone={(r, d) => { setResult(r); setSavedDoc(d); setStep('done'); toast.success(tk('doneToast', { n: r.created + r.updated })); }} />
  );

  return <div className="space-y-4">{header(tk('title'))}{busy && <Working label={busy} />}</div>;
}

/* ==================================================================== review */

function Review({ doc, setDoc, batch, catalog, kind, tk, language, busy, setBusy, onBack, onDone }: {
  doc: ImportDoc; setDoc: React.Dispatch<React.SetStateAction<ImportDoc | null>>; batch: Batch;
  catalog: { items: CatalogItem[]; categories: Category[] } | null; kind: CatalogItemKind;
  tk: (k: string, v?: Record<string, string | number>) => string; language: 'en' | 'ar'; busy: string | null; setBusy: (s: string | null) => void;
  onBack: () => void; onDone: (r: ImportResult, d: ImportDoc) => void;
}) {
  const toast = useToast();
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<string | null>(null);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState(false);
  const [prepare, setPrepare] = useState(kind === 'product');
  const [problems, setProblems] = useState<Map<string, string[]>>(new Map());
  const requestId = useRef(`imp-${batch.batchId}-${docKey('')}`);

  const linked = useMemo(() => (catalog ? linkCategories(doc, catalog.categories) : doc), [doc, catalog]);
  const dupes = useMemo(() => (catalog ? findDuplicates(doc, catalog.items) : new Map<string, DuplicateHit>()), [doc, catalog]);
  const sum = useMemo(() => summarise(linked), [linked]);
  const undecided = doc.items.filter((i) => needsDecision(i, dupes));
  const broken = doc.items.filter((i) => blocking(i).length > 0);

  const patchItem = (key: string, p: Partial<DocItem>) => setDoc((d) => d && ({ ...d, items: d.items.map((i) => (i.key === key ? validateItem({ ...i, ...p }) : i)) }));
  const patchCat = (key: string, p: Partial<DocCategory>) => setDoc((d) => d && ({ ...d, categories: d.categories.map((c) => (c.key === key ? { ...c, ...p } : c)) }));
  const addItem = (categoryKey: string | null) => {
    const it = blankItem(kind, categoryKey);
    setDoc((d) => d && ({ ...d, items: [...d.items, validateItem(it)] })); setOpen(it.key); setFilter('all');
  };
  const addCategory = () => { const c: DocCategory = { key: docKey('c'), nameEn: '', nameAr: '' }; setDoc((d) => d && ({ ...d, categories: [...d.categories, c] })); };
  const removeItem = (it: DocItem) => (it.source === 'manual' && !it.uploadId
    ? setDoc((d) => d && ({ ...d, items: d.items.filter((i) => i.key !== it.key) }))
    : patchItem(it.key, { action: it.action === 'skip' ? 'new' : 'skip' }));
  const skipAllDupes = () => setDoc((d) => d && ({ ...d, items: d.items.map((i) => (needsDecision(i, dupes) ? { ...i, action: 'skip' } : i)) }));

  const shows = (i: DocItem) => filter === 'all' ? true : filter === 'skipped' ? i.action === 'skip'
    : filter === 'duplicates' ? dupes.has(i.key) : i.action !== 'skip' && i.status === filter;
  const counts: Record<Filter, number> = {
    all: doc.items.length, review: doc.items.filter((i) => i.action !== 'skip' && i.status === 'review').length,
    failed: doc.items.filter((i) => i.action !== 'skip' && i.status === 'failed').length, duplicates: dupes.size, skipped: sum.skipped,
  };
  const groups: { cat: DocCategory | null; items: DocItem[] }[] = [
    ...linked.categories.map((c) => ({ cat: c, items: doc.items.filter((i) => i.categoryKey === c.key) })),
    { cat: null, items: doc.items.filter((i) => !i.categoryKey || !linked.categories.some((c) => c.key === i.categoryKey)) },
  ].filter((g) => g.cat !== null || g.items.length > 0);
  const flat = linked.categories.length === 0;

  async function save() {
    setConfirm(false); setBusy(tk('saving'));
    try {
      const r = await confirmBatch(batch.batchId, commitBody(linked, requestId.current, prepare));
      onDone(r, linked);
    } catch (e) {
      const body = e instanceof HttpError ? (e.body as { code?: string; duplicates?: { key: string }[]; problems?: { key: string; field: string; message: string }[] } | undefined) : undefined;
      if (body?.code === 'duplicates') {
        /* The server found look-alikes this screen did not (e.g. added a moment ago): ask about each. */
        toast.error(tk('dupesFound'), e instanceof Error ? e.message : '');
        setFilter('duplicates');
      } else if (body?.code === 'rows_invalid' && body.problems) {
        const m = new Map<string, string[]>();
        for (const p of body.problems) m.set(p.key, [...(m.get(p.key) ?? []), p.message]);
        setProblems(m); toast.error(tk('fixRows'), e instanceof Error ? e.message : '');
      } else toast.error(tk('saveFailed'), e instanceof Error ? e.message : String(e));
    } finally { setBusy(null); }
  }

  return (
    <div className="space-y-4" data-testid="menu-import-review">
      <PageHeader title={tk('reviewTitle')} description={tk('reviewText')}
        actions={<>
          <Button variant="outline" leadingIcon={<ArrowLeft />} onClick={onBack}>{tk('back')}</Button>
          <Button leadingIcon={<CheckCircle2 />} disabled={!!busy || undecided.length > 0 || broken.length > 0 || sum.products + sum.services === 0}
            onClick={() => setConfirm(true)} data-testid="import-next">{tk('checkAndImport')}</Button>
        </>} />

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8" data-testid="review-summary">
        <Stat n={sum.categories} label={tk('sum.categories')} />
        <Stat n={sum.products} label={tk('sum.products')} />
        <Stat n={sum.services} label={tk('sum.services')} />
        <Stat n={sum.variants} label={tk('sum.variants')} />
        <Stat n={sum.ok} label={tk('sum.ok')} tone="success" />
        <Stat n={sum.review} label={tk('sum.review')} tone="warning" />
        <Stat n={sum.failed} label={tk('sum.failed')} tone="danger" />
        <Stat n={sum.skipped} label={tk('sum.skipped')} />
      </div>

      {doc.notes && <Alert tone="info" compact title={tk('readerNotes')}>{doc.notes}</Alert>}
      {undecided.length > 0 && (
        <div data-testid="dupes-alert"><Alert tone="warning" title={tk('decideTitle', { n: undecided.length })}>
          <p className="text-sm">{tk('decideText')}</p>
          <div className="mt-2 flex gap-2"><Button size="sm" variant="outline" onClick={skipAllDupes} data-testid="skip-all-dupes">{tk('skipAllDupes')}</Button>
            <Button size="sm" variant="ghost" onClick={() => setFilter('duplicates')}>{tk('showThem')}</Button></div>
        </Alert></div>
      )}
      {broken.length > 0 && <div data-testid="broken-alert"><Alert tone="danger" compact>{tk('brokenRows', { n: broken.length })}</Alert></div>}

      <div className="flex flex-wrap items-center gap-2" role="tablist">
        {(['all', 'review', 'failed', 'duplicates', 'skipped'] as Filter[]).map((f) => (
          <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} data-filter={f}
            className={cn('rounded-full border px-3 py-1 text-sm', filter === f ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-ink-200 text-ink-600')}>
            {tk(`filter.${f}`)} <span className="numeric font-semibold">{counts[f]}</span>
          </button>
        ))}
        <span className="flex-1" />
        <Button size="sm" variant="ghost" leadingIcon={<Plus />} onClick={addCategory} data-testid="add-category">{tk('addCategory')}</Button>
        <Button size="sm" variant="ghost" leadingIcon={<Plus />} onClick={() => addItem(null)} data-testid="add-item">{tk('addItem')}</Button>
      </div>

      <div className="space-y-3" data-testid="review-tree">
        {groups.map(({ cat, items }) => {
          const visible = items.filter(shows);
          if (filter !== 'all' && visible.length === 0) return null;
          const key = cat?.key ?? 'none';
          const isClosed = closed.has(key);
          return (
            <Card key={key} data-testid="tree-category" data-category={cat?.nameEn ?? ''}>
              {!flat && (
                <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 p-3">
                  <button type="button" aria-expanded={!isClosed} aria-label={tk(isClosed ? 'expand' : 'collapse')}
                    onClick={() => setClosed((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; })}>
                    {isClosed ? <ChevronRight className="h-5 w-5 rtl:rotate-180" /> : <ChevronDown className="h-5 w-5" />}
                  </button>
                  {cat ? (
                    <>
                      <Input inputSize="sm" className="w-44" value={cat.nameEn} placeholder={tk('field.categoryEn')} onChange={(e) => patchCat(cat.key, { nameEn: e.target.value })} data-field="catEn" />
                      <Input inputSize="sm" className="w-44" dir="rtl" value={cat.nameAr} placeholder={tk('field.categoryAr')} onChange={(e) => patchCat(cat.key, { nameAr: e.target.value })} data-field="catAr" />
                      {cat.existingId && <Badge tone="neutral">{tk('existingCategory')}</Badge>}
                      {(cat.translated?.length ?? 0) > 0 && <Badge tone="warning">{tk('flag.translated')}</Badge>}
                    </>
                  ) : <span className="text-sm font-medium text-ink-600">{tk('noCategory')}</span>}
                  <span className="numeric text-sm text-ink-500">{tk('nItems', { n: items.filter((i) => i.action !== 'skip').length })}</span>
                  <span className="flex-1" />
                  <Button size="sm" variant="ghost" leadingIcon={<Plus />} onClick={() => addItem(cat?.key ?? null)}>{tk('addItemHere')}</Button>
                </div>
              )}
              {!isClosed && (
                <div className="divide-y divide-ink-100">
                  {visible.map((it) => (
                    <ItemRow key={it.key} it={it} open={open === it.key} onToggle={() => setOpen(open === it.key ? null : it.key)} patch={(p) => patchItem(it.key, p)}
                      remove={() => removeItem(it)} dupe={dupes.get(it.key)} categories={linked.categories} tk={tk} language={language} serverProblems={problems.get(it.key)} />
                  ))}
                  {visible.length === 0 && <p className="p-4 text-center text-sm text-ink-500">{tk('nothingHere')}</p>}
                </div>
              )}
            </Card>
          );
        })}
      </div>

      <Modal open={confirm} onClose={() => setConfirm(false)} title={tk('confirmTitle')} size="md"
        footer={<>
          <Button variant="outline" onClick={() => setConfirm(false)}>{tk('back')}</Button>
          <Button onClick={() => void save()} data-testid="import-confirm">{tk('importNow')}</Button>
        </>}>
        <div className="space-y-2 text-sm" data-testid="import-summary">
          <SummaryLine n={linked.categories.filter((c) => !c.existingId && doc.items.some((i) => i.action !== 'skip' && i.categoryKey === c.key)).length} label={tk('sum.newCategories')} />
          <SummaryLine n={doc.items.filter((i) => i.action !== 'skip' && i.action !== 'update').length} label={tk('sum.create')} />
          <SummaryLine n={doc.items.filter((i) => i.action === 'update').length} label={tk('sum.overwrite')} />
          <SummaryLine n={sum.variants} label={tk('sum.variants')} />
          <SummaryLine n={sum.skipped} label={tk('sum.skip')} />
          {kind === 'product' && <label className="flex items-center gap-2 pt-2"><Checkbox checked={prepare} onChange={(e) => setPrepare(e.target.checked)} data-testid="prepare" />{tk('sendToKitchen')}</label>}
          <p className="pt-2 text-xs text-ink-500">{tk('confirmNote')}</p>
        </div>
      </Modal>
      {busy && <Working label={busy} />}
    </div>
  );
}

function ItemRow({ it, open, onToggle, patch, remove, dupe, categories, tk, language, serverProblems }: {
  it: DocItem; open: boolean; onToggle: () => void; patch: (p: Partial<DocItem>) => void; remove: () => void; dupe?: DuplicateHit;
  categories: DocCategory[]; tk: (k: string, v?: Record<string, string | number>) => string; language: 'en' | 'ar'; serverProblems?: string[];
}) {
  const skipped = it.action === 'skip';
  const unsure = (f: string) => it.uncertain?.includes(f) || it.missing?.includes(f);
  const block = blocking(it);
  const num = (v: string) => { const n = Number(v.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace('٫', '.')); return v.trim() === '' || Number.isNaN(n) || n < 0 ? null : Math.round(n * 100) / 100; };
  const priceText = it.variants.length
    ? it.variants.map((v) => `${language === 'ar' ? v.labelAr || v.labelEn : v.labelEn || v.labelAr} ${v.price ?? '—'}`).join(' · ')
    : it.price ?? '—';
  const decide = needsDecisionLocal(it, dupe);
  return (
    <div className={cn('p-3', skipped && 'bg-ink-50/60 opacity-60')} data-testid="import-row" data-status={it.status} data-action={it.action ?? 'new'} data-key={it.key}>
      <div className="flex flex-wrap items-center gap-2">
        <Checkbox checked={!skipped} onChange={(e) => patch({ action: e.target.checked ? (it.matchItemId ? 'update' : 'new') : 'skip' })} aria-label={tk('include')} />
        <Badge tone={STATUS_TONE[it.status ?? 'ok']} dot>{tk(`status.${it.status ?? 'ok'}`)}</Badge>
        <button type="button" onClick={onToggle} className="min-w-0 flex-1 text-start" data-testid="row-toggle">
          <span className="block truncate text-sm font-medium text-ink-900">{it.nameEn || <span className="text-danger-600">{tk('noName')}</span>}<span className="text-ink-400"> · </span><span dir="rtl">{it.nameAr}</span></span>
          <span className="numeric block truncate text-xs text-ink-500">{priceText}{it.kind === 'service' ? ` · ${tk('kind.service')}` : ''}</span>
        </button>
        {(it.translated?.length ?? 0) > 0 && <Badge tone="warning">{tk('flag.translated')}</Badge>}
        {(it.uncertain?.length ?? 0) > 0 && <Badge tone="warning">{tk('flag.unsure')}</Badge>}
        {it.possibleCombo && <Badge tone="info">{tk('flag.combo')}</Badge>}
        {dupe && <Badge tone={decide ? 'danger' : 'neutral'}>{tk('flag.exists')}</Badge>}
        {it.action === 'update' && <Badge tone="warning">{tk('flag.update')}</Badge>}
        <Button size="icon" variant="ghost" aria-label={tk(skipped ? 'keepRow' : 'removeRow')} onClick={remove}>{skipped ? <RefreshCw className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}</Button>
      </div>

      {dupe && !skipped && (
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-warning-50 p-2 text-sm" data-testid="decision">
          <AlertTriangle className="h-4 w-4 text-warning-600" />
          <span className="flex-1">{tk('matches', { name: language === 'ar' ? dupe.item.nameAr || dupe.item.nameEn : dupe.item.nameEn || dupe.item.nameAr, by: tk(`by.${dupe.by}`), price: (dupe.item.priceH / 100).toFixed(2) })}</span>
          <Button size="sm" variant="outline" onClick={() => patch({ action: 'skip' })} data-decision="skip">{tk('skip')}</Button>
          <Button size="sm" variant={it.action === 'update' ? 'primary' : 'outline'} onClick={() => patch({ action: 'update', matchItemId: dupe.item.id, confirmedDuplicate: false })} data-decision="update">{tk('updateExisting')}</Button>
          <Button size="sm" variant={it.confirmedDuplicate ? 'primary' : 'outline'} onClick={() => patch({ action: 'new', matchItemId: undefined, confirmedDuplicate: true })} data-decision="add">{tk('addAnyway')}</Button>
        </div>
      )}
      {(block.length > 0 || serverProblems?.length) && !skipped && (
        <p className="mt-1 text-xs text-danger-700">{[...block.map((b) => tk(`block.${b}`)), ...(serverProblems ?? [])].join(' · ')}</p>
      )}

      {open && (
        <div className="mt-3 grid gap-3 md:grid-cols-2" data-testid="row-editor">
          <Field label={tk('field.nameEn')} warn={unsure('nameEn')}><Input inputSize="sm" value={it.nameEn} onChange={(e) => patch({ nameEn: e.target.value })} data-field="nameEn" /></Field>
          <Field label={tk('field.nameAr')} warn={unsure('nameAr')}><Input inputSize="sm" dir="rtl" value={it.nameAr} onChange={(e) => patch({ nameAr: e.target.value })} data-field="nameAr" /></Field>
          <Field label={tk('field.kind')}>
            <SearchableSelect size="sm" value={it.kind} onChange={(v) => v && patch({ kind: v as CatalogItemKind })}
              options={[{ value: 'product', label: tk('kind.product') }, { value: 'service', label: tk('kind.service') }]} />
          </Field>
          <Field label={tk('field.category')} warn={unsure('category')}>
            <SearchableSelect size="sm" value={it.categoryKey ?? ''} onChange={(v) => patch({ categoryKey: v || null })} placeholder={tk('noCategory')}
              options={[{ value: '', label: tk('noCategory') }, ...categories.map((c) => ({ value: c.key, label: (language === 'ar' ? c.nameAr || c.nameEn : c.nameEn || c.nameAr) || tk('unnamedCategory') }))]} />
          </Field>
          {it.variants.length === 0 && (
            <Field label={tk('field.price')} warn={unsure('price')}>
              <Input inputSize="sm" dir="ltr" inputMode="decimal" value={it.price ?? ''} onChange={(e) => patch({ price: num(e.target.value) })} data-field="price" />
            </Field>
          )}
          <Field label={tk('field.description')}>
            <div className="flex gap-2">
              <Input inputSize="sm" value={it.descriptionEn ?? ''} placeholder="EN" onChange={(e) => patch({ descriptionEn: e.target.value })} />
              <Input inputSize="sm" dir="rtl" value={it.descriptionAr ?? ''} placeholder="AR" onChange={(e) => patch({ descriptionAr: e.target.value })} />
            </div>
          </Field>

          <div className="space-y-2 md:col-span-2" data-testid="variants">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-ink-800">{tk('variants')}</span>
              {it.variants.length > 0 && (
                <>
                  <Input inputSize="sm" className="w-36" value={it.variantGroupEn ?? ''} placeholder={tk('groupNameEn')} onChange={(e) => patch({ variantGroupEn: e.target.value })} />
                  <Input inputSize="sm" className="w-36" dir="rtl" value={it.variantGroupAr ?? ''} placeholder={tk('groupNameAr')} onChange={(e) => patch({ variantGroupAr: e.target.value })} />
                </>
              )}
              <Button size="sm" variant="ghost" leadingIcon={<Plus />} data-testid="add-variant"
                onClick={() => patch({ variants: [...it.variants, ...(it.variants.length === 0 && it.price != null ? [{ ...blankVariant(), price: it.price }] : []), blankVariant()], price: null })}>{tk('addVariant')}</Button>
            </div>
            {it.variants.length === 0 && <p className="text-xs text-ink-500">{tk('variantsHint')}</p>}
            {it.variants.map((v, n) => (
              <div key={v.key} className="flex flex-wrap items-center gap-2" data-testid="variant-row">
                <Input inputSize="sm" className="w-36" value={v.labelEn} placeholder={tk('labelEn')} data-field="labelEn"
                  onChange={(e) => patch({ variants: it.variants.map((x, j) => (j === n ? { ...x, labelEn: e.target.value } : x)) })} />
                <Input inputSize="sm" className="w-36" dir="rtl" value={v.labelAr} placeholder={tk('labelAr')} data-field="labelAr"
                  onChange={(e) => patch({ variants: it.variants.map((x, j) => (j === n ? { ...x, labelAr: e.target.value } : x)) })} />
                <Input inputSize="sm" className="w-24" dir="ltr" inputMode="decimal" value={v.price ?? ''} placeholder={tk('field.price')} data-field="variantPrice"
                  onChange={(e) => patch({ variants: it.variants.map((x, j) => (j === n ? { ...x, price: num(e.target.value) } : x)) })} />
                <Button size="icon" variant="ghost" aria-label={tk('removeVariant')}
                  onClick={() => { const rest = it.variants.filter((_, j) => j !== n); patch(rest.length === 1 ? { variants: [], price: rest[0].price } : { variants: rest }); }}><X className="h-4 w-4" /></Button>
              </div>
            ))}
          </div>
          {(it.originalText || it.confidence?.overall != null) && (
            <div className="rounded-lg bg-ink-50 p-2 text-xs text-ink-600 md:col-span-2">
              {it.originalText && <p>{tk('asPrinted')}: <span className="font-mono">{it.originalText}</span></p>}
              {it.confidence?.overall != null && <p>{tk('readerSure', { n: Math.round((it.confidence.overall ?? 0) * 100) })}{it.page ? ` · ${tk('fromPage', { n: it.page })}` : ''}</p>}
              {it.possibleCombo && <p>{tk('comboHint')}</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const needsDecisionLocal = (it: DocItem, dupe?: DuplicateHit) => !!dupe && it.action !== 'skip' && it.action !== 'update' && !it.confirmedDuplicate;

function Field({ label, warn, children }: { label: string; warn?: boolean; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className={cn('text-xs font-medium', warn ? 'text-warning-700' : 'text-ink-600')}>{label}{warn ? ' ⚠' : ''}</span>
      {children}
    </label>
  );
}

function FileStages({ u, tk }: { u: Batch['uploads'][number]; tk: (k: string, v?: Record<string, string | number>) => string }) {
  const at = STAGES.indexOf((u.stage === 'uploaded' ? 'queued' : u.stage) as (typeof STAGES)[number]);
  const failed = u.status === 'failed' || u.status === 'blocked';
  return (
    <Card data-testid="file-stages" data-stage={u.stage} data-status={u.status}><CardBody className="space-y-2">
      <div className="flex items-center gap-2">
        <FileText className="h-4 w-4 text-ink-400" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink-900">{u.fileName}</span>
        {u.pages > 1 && <span className="text-xs text-ink-500">{tk('nPages', { n: u.pages })}</span>}
      </div>
      <ol className="space-y-1">
        {STAGES.map((s, i) => {
          const done = u.status === 'ready' || i < at;
          const now = !failed && u.status !== 'ready' && i === at;
          return (
            <li key={s} className={cn('flex items-center gap-2 text-sm', done ? 'text-ink-700' : now ? 'font-medium text-brand-700' : 'text-ink-400')}>
              {done ? <Check className="h-4 w-4 text-success-600" /> : now ? <Loader2 className="h-4 w-4 animate-spin" /> : failed && i === at ? <X className="h-4 w-4 text-danger-600" /> : <span className="inline-block h-4 w-4 rounded-full border border-ink-300" />}
              {tk(`stage.${s}`)}
            </li>
          );
        })}
      </ol>
      {u.error && <p className={cn('text-xs', failed ? 'text-danger-700' : 'text-warning-700')}>{u.error}</p>}
      {u.status === 'ready' && <p className="text-xs text-ink-600">{tk('fileFound', { items: u.items ?? 0, categories: u.categories ?? 0 })}</p>}
    </CardBody></Card>
  );
}

function Stat({ n, label, tone }: { n: number; label: string; tone?: 'success' | 'warning' | 'danger' }) {
  return (
    <div className="rounded-lg border border-ink-200 bg-white p-2 text-center">
      <div className={cn('numeric text-xl font-semibold', tone === 'success' ? 'text-success-700' : tone === 'warning' ? 'text-warning-700' : tone === 'danger' ? 'text-danger-700' : 'text-ink-900')}>{n}</div>
      <div className="text-xs text-ink-500">{label}</div>
    </div>
  );
}

function SummaryLine({ n, label }: { n: number; label: string }) {
  return (
    <div className="flex items-baseline gap-3">
      <span className="numeric w-10 text-end text-lg font-semibold text-ink-900">{n}</span>
      <span className="text-ink-700">{label}</span>
    </div>
  );
}

function Working({ label }: { label: string }) {
  return (
    <div className="fixed inset-x-0 bottom-4 z-50 mx-auto flex w-[min(24rem,calc(100%-2rem))] items-center gap-3 rounded-xl border border-ink-200 bg-white p-4 shadow-lg" role="status" data-testid="import-progress">
      <Loader2 className="h-5 w-5 animate-spin text-brand-600" /><span className="text-sm">{label}</span>
    </div>
  );
}
