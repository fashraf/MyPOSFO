import { useEffect, useMemo, useState, type DragEvent, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowDown, ArrowUp, Banknote, BarChart3, Boxes, Check, ClipboardList, CreditCard, Eye, GripVertical, Package, Plus, Receipt, RotateCcw, Save,
  Search, Store, Trash2, UserCog, Users, X, type LucideIcon,
} from 'lucide-react';
import { Alert, Button, Card, CardBody, EmptyState, FormField, Input, LoadingState, PageHeader, Select, Textarea } from '@/components/ui';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useToast } from '@/contexts/ToastContext';
import { cn } from '@/lib/cn';
import {
  reportService, type FieldType, type ReportColumnSpec, type ReportCondition, type ReportResult, type ReportSource, type ReportSpec, type SourceField,
} from '@/services/reportService';
import { ReportTable } from './ReportTable';
import { ServerOnly } from './ServerOnly';

const OPS: Record<FieldType, string[]> = {
  text: ['eq', 'neq', 'contains', 'not_contains', 'starts_with', 'in', 'is_empty', 'not_empty'],
  number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'is_empty', 'not_empty'],
  money: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between'],
  date: ['eq', 'gt', 'gte', 'lt', 'lte', 'between'],
  datetime: ['eq', 'gt', 'gte', 'lt', 'lte', 'between'],
  bool: ['is_true', 'is_false'],
};
const NO_VALUE = new Set(['is_empty', 'not_empty', 'is_true', 'is_false']);
const NUMERIC = (t?: FieldType) => t === 'money' || t === 'number';
/** NREP-01: what "add up" may mean for a field. A price, margin or balance is never summed; an invoice number is counted. */
const aggsFor = (f?: SourceField): string[] => {
  switch (f?.role) {
    case 'measure': case 'strict': return ['sum', 'avg', 'min', 'max', 'count'];
    case 'ratio': return ['avg'];
    case 'nonadditive': return ['avg', 'min', 'max', 'count'];
    case 'identifier': return ['count_distinct', 'count'];
    case 'dimension': return ['count_distinct', 'count'];
    default: return NUMERIC(f?.type) ? ['sum', 'avg', 'min', 'max', 'count'] : ['count', 'count_distinct'];
  }
};
const defaultAgg = (f?: SourceField) => aggsFor(f)[0];
const GROUPABLE = (t?: FieldType) => t === 'text' || t === 'date' || t === 'bool';

const SOURCE_ICON: Record<string, LucideIcon> = {
  sales: Receipt, sale_lines: Package, payments: CreditCard, refunds: RotateCcw, products: Boxes, customers: Users,
  employees: UserCog, branches: Store, sessions: Banknote, stock_movements: ClipboardList,
};

type Group = { logic: 'and' | 'or'; items: Node[] };
type Cond = { field: string; op: string; value?: unknown };
type Node = Group | Cond;
const isGroup = (n: Node): n is Group => 'items' in n;
type T = (k: TranslationKey, v?: Record<string, string | number>) => string;

/**
 * The custom report builder, for anyone: 1 choose what to report on, 2 tick the columns and drag them into order,
 * 3 every record or totals, 4 optional filters, 5 order. No SQL; the server only reads approved data.
 */
export default function ReportBuilderPage() {
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const { t, language } = useTranslation();
  const { success } = useToast();
  const [sources, setSources] = useState<ReportSource[] | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [source, setSource] = useState('');
  const [columns, setColumns] = useState<ReportColumnSpec[]>([]);
  const [filter, setFilter] = useState<Group>({ logic: 'and', items: [] });
  const [mode, setMode] = useState<'rows' | 'totals'>('rows');
  const [groupField, setGroupField] = useState('');
  const [subtotalBy, setSubtotalBy] = useState('');
  const [sortField, setSortField] = useState('');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [advanced, setAdvanced] = useState(false);
  const [period, setPeriod] = useState('last_30_days');
  const [preview, setPreview] = useState<ReportResult | null>(null);
  const [busy, setBusy] = useState<'' | 'preview' | 'save'>('');
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(!id);
  const [fieldSearch, setFieldSearch] = useState('');
  const [dragging, setDragging] = useState<number | null>(null);

  useEffect(() => {
    if (!reportService.available) return;
    reportService.sources(language).then(setSources).catch((e: Error) => setError(e.message));
  }, [language]);

  useEffect(() => {
    if (!id || !reportService.available) return;
    reportService.customGet(id).then((r) => {
      setName(r.name);
      setDescription(r.description ?? '');
      setSource(r.spec.source);
      setColumns(r.spec.columns);
      setFilter(toGroup(r.spec.filter));
      const g = r.spec.groupBy?.[0] ?? '';
      setMode(g ? 'totals' : 'rows');
      setGroupField(g);
      setSubtotalBy(r.spec.subtotalBy ?? '');
      setSortField(r.spec.sort?.[0]?.field ?? '');
      setSortDir(r.spec.sort?.[0]?.dir ?? 'desc');
      setAdvanced(toGroup(r.spec.filter).items.some(isGroup));
      setLoaded(true);
    }).catch((e: Error) => { setError(e.message); setLoaded(true); });
  }, [id]);

  const src = useMemo(() => sources?.find((s) => s.key === source), [sources, source]);
  const fields = src?.fields ?? [];
  const field = (k: string) => fields.find((f) => f.key === k);
  const label = (k: string) => field(k)?.label ?? k;
  const totals = mode === 'totals' && !!groupField;
  const chosen = (k: string) => columns.some((c) => c.field === k);

  const chooseSource = (k: string) => {
    if (k === source) return;
    setSource(k);
    const s = sources?.find((x) => x.key === k);
    setColumns((s?.fields ?? []).slice(0, 4).map((f) => ({ field: f.key })));
    setFilter({ logic: 'and', items: [] });
    setMode('rows');
    setGroupField('');
    setSubtotalBy('');
    setSortField('');
    setPreview(null);
  };

  const toggle = (f: SourceField) => {
    if (chosen(f.key)) setColumns(columns.filter((c) => c.field !== f.key));
    else if (columns.length < 40) setColumns([...columns, { field: f.key }]);
  };

  const move = (from: number, to: number) => {
    if (to < 0 || to >= columns.length || from === to) return;
    const next = [...columns];
    const [c] = next.splice(from, 1);
    next.splice(to, 0, c!);
    setColumns(next);
  };

  /* Totals by a field: that field comes first so each line says what it totals. */
  const chooseGroup = (k: string) => {
    setGroupField(k);
    if (k) setColumns([columns.find((c) => c.field === k) ?? { field: k }, ...columns.filter((c) => c.field !== k)]);
  };

  const spec = (): ReportSpec => ({
    source,
    columns: columns.map((c) => ({
      field: c.field, label: c.label?.trim() || null,
      agg: totals && c.field !== groupField ? (c.agg && aggsFor(field(c.field)).includes(c.agg) ? c.agg : defaultAgg(field(c.field))) : null,
    })),
    filter: filter.items.length ? fromGroup(filter) : null,
    groupBy: totals ? [groupField] : null,
    sort: sortField && (!totals || chosen(sortField)) ? [{ field: sortField, dir: sortDir }] : null,
    subtotalBy: !totals && subtotalBy ? subtotalBy : null,
  });

  const runPreview = async () => {
    if (mode === 'totals' && !groupField) return setError(t('rpt.e.needGroup'));
    setBusy('preview');
    setError(null);
    try {
      setPreview(await reportService.run({ kind: 'adhoc', key: 'preview', spec: spec(), params: { period }, lang: language }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const save = async () => {
    if (!source || columns.length === 0) return setError(t('rpt.b.needColumns'));
    if (mode === 'totals' && !groupField) return setError(t('rpt.e.needGroup'));
    if (!name.trim()) return setError(t('rpt.b.needName'));
    setBusy('save');
    setError(null);
    try {
      const body = { name: name.trim(), description: description.trim() || undefined, spec: spec() };
      const saved = id ? await reportService.customUpdate(Number(id), body) : await reportService.customCreate(body);
      success(t('rpt.b.saved'), saved.name);
      navigate('/reports/custom');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  if (!reportService.available) return <ServerOnly />;
  if (!sources || !loaded) return <LoadingState />;

  const q = fieldSearch.trim().toLowerCase();
  const shownFields = fields.filter((f) => !q || f.label.toLowerCase().includes(q));
  const periods = ['today', 'yesterday', 'last_7_days', 'last_30_days', 'this_month', 'last_month', 'this_year'];
  const onDrop = (e: DragEvent, to: number) => {
    e.preventDefault();
    if (dragging !== null) move(dragging, to);
    setDragging(null);
  };

  return (
    <div className="space-y-4 pb-24" data-testid="report-builder">
      <PageHeader
        back={{ label: t('rpt.tabs.custom'), onClick: () => navigate('/reports/custom') }}
        title={id ? t('rpt.b.editTitle') : t('rpt.b.newTitle')}
        description={t('rpt.e.about')}
      />
      {error && <Alert tone="danger">{error}</Alert>}

      <Step n={1} title={t('rpt.e.step1')} hint={t('rpt.e.step1Hint')}>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5" role="radiogroup" data-testid="builder-sources">
          {sources.map((s) => {
            const Icon = SOURCE_ICON[s.key] ?? BarChart3;
            const on = s.key === source;
            return (
              <button key={s.key} type="button" role="radio" aria-checked={on} onClick={() => chooseSource(s.key)} data-testid={`source-${s.key}`}
                className={cn('flex items-start gap-3 rounded-lg border p-3 text-start transition-colors',
                  on ? 'border-brand-500 bg-brand-50 ring-1 ring-brand-500' : 'border-ink-200 bg-surface hover:border-ink-300 hover:bg-ink-50')}>
                <Icon className={cn('mt-0.5 h-5 w-5 shrink-0', on ? 'text-brand-600' : 'text-ink-400')} />
                <span>
                  <span className="block font-semibold text-ink-900">{s.name}</span>
                  <span className="block text-xs text-ink-500">{t(`rpt.src.${s.key}` as TranslationKey)}</span>
                </span>
              </button>
            );
          })}
        </div>
      </Step>

      {src && (
        <>
          <Step n={2} title={t('rpt.e.step2')} hint={t('rpt.e.step2Hint')}>
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-lg border border-ink-200">
                <div className="flex items-center justify-between gap-2 border-b border-ink-100 px-3 py-2">
                  <span className="text-sm font-semibold text-ink-700">{t('rpt.e.available')}</span>
                  <div className="flex gap-3 text-xs">
                    <button type="button" className="text-brand-700 hover:underline" data-testid="fields-all"
                      onClick={() => setColumns([...columns, ...fields.filter((f) => !chosen(f.key)).map((f) => ({ field: f.key }))].slice(0, 40))}>{t('rpt.e.all')}</button>
                    <button type="button" className="text-ink-500 hover:underline" onClick={() => setColumns([])}>{t('rpt.e.none')}</button>
                  </div>
                </div>
                {fields.length > 10 && (
                  <div className="relative border-b border-ink-100 p-2">
                    <Search className="pointer-events-none absolute start-4 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
                    <input value={fieldSearch} onChange={(e) => setFieldSearch(e.target.value)} placeholder={t('rpt.e.findField')}
                      className="h-9 w-full rounded-md border border-ink-200 bg-surface pe-2 ps-8 text-sm outline-none focus:border-brand-500" />
                  </div>
                )}
                <ul className="max-h-[22rem] overflow-y-auto p-1" data-testid="field-list">
                  {shownFields.map((f) => (
                    <li key={f.key}>
                      <label className="flex min-h-[2.75rem] cursor-pointer items-center gap-3 rounded-md px-2 hover:bg-ink-50">
                        <input type="checkbox" className="h-5 w-5 accent-brand-600" checked={chosen(f.key)} onChange={() => toggle(f)} data-testid={`field-${f.key}`} />
                        <span className="flex-1 text-sm text-ink-800">{f.label}</span>
                        <span className="text-xs text-ink-400">{t(`rpt.type.${f.type}` as TranslationKey)}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="rounded-lg border border-ink-200">
                <div className="border-b border-ink-100 px-3 py-2 text-sm font-semibold text-ink-700">
                  {t('rpt.e.yourColumns', { n: columns.length })}
                  <span className="block text-xs font-normal text-ink-500">{t('rpt.e.dragHint')}</span>
                </div>
                {columns.length === 0 ? (
                  <p className="p-4 text-sm text-ink-500">{t('rpt.e.noColumns')}</p>
                ) : (
                  <ol className="space-y-1 p-2" data-testid="column-order">
                    {columns.map((c, i) => {
                      const f = field(c.field);
                      const aggregated = totals && c.field !== groupField;
                      return (
                        <li key={c.field} draggable onDragStart={() => setDragging(i)} onDragEnd={() => setDragging(null)}
                          onDragOver={(e) => e.preventDefault()} onDrop={(e) => onDrop(e, i)} data-testid="builder-column" data-field={c.field}
                          className={cn('flex items-center gap-2 rounded-md border bg-surface p-2', dragging === i ? 'border-brand-400 opacity-60' : 'border-ink-100')}>
                          <GripVertical className="h-4 w-4 shrink-0 cursor-grab text-ink-400" aria-hidden />
                          <span className="w-5 shrink-0 text-center text-xs font-semibold text-ink-400">{i + 1}</span>
                          <div className="min-w-0 flex-1">
                            <input value={c.label ?? ''} placeholder={label(c.field)} aria-label={t('rpt.b.heading')} title={t('rpt.e.renameHint')}
                              onChange={(e) => setColumns(columns.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
                              className="h-8 w-full rounded border border-transparent bg-transparent px-1 text-sm font-medium text-ink-900 placeholder:text-ink-800 hover:border-ink-200 focus:border-brand-500 focus:outline-none" />
                            {aggregated && (
                              <select value={c.agg && aggsFor(f).includes(c.agg) ? c.agg : defaultAgg(f)} aria-label={t('rpt.e.howToAdd')} data-testid={`agg-${c.field}`}
                                onChange={(e) => setColumns(columns.map((x, j) => (j === i ? { ...x, agg: e.target.value } : x)))}
                                className="mt-0.5 h-7 rounded border border-ink-200 bg-surface px-1 text-xs text-ink-600">
                                {aggsFor(f).map((a) => (
                                  <option key={a} value={a}>{t(`rpt.agg.${a}` as TranslationKey)}</option>
                                ))}
                              </select>
                            )}
                          </div>
                          <div className="flex shrink-0">
                            <Button variant="ghost" size="icon" aria-label={t('rpt.b.up')} disabled={i === 0} onClick={() => move(i, i - 1)} data-testid={`col-up-${c.field}`}><ArrowUp className="h-4 w-4" /></Button>
                            <Button variant="ghost" size="icon" aria-label={t('rpt.b.down')} disabled={i === columns.length - 1} onClick={() => move(i, i + 1)}><ArrowDown className="h-4 w-4" /></Button>
                            <Button variant="ghost" size="icon" aria-label={t('common.delete')} onClick={() => setColumns(columns.filter((_, j) => j !== i))}><X className="h-4 w-4" /></Button>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>
            </div>
          </Step>

          <Step n={3} title={t('rpt.e.step3')}>
            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup">
              {(['rows', 'totals'] as const).map((m) => (
                <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)} data-testid={`mode-${m}`}
                  className={cn('flex items-start gap-3 rounded-lg border p-3 text-start', mode === m ? 'border-brand-500 bg-brand-50 ring-1 ring-brand-500' : 'border-ink-200 hover:bg-ink-50')}>
                  <span className={cn('mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border', mode === m ? 'border-brand-600 bg-brand-600 text-white' : 'border-ink-300')}>
                    {mode === m && <Check className="h-3 w-3" />}
                  </span>
                  <span>
                    <span className="block font-semibold text-ink-900">{t(m === 'rows' ? 'rpt.e.rows' : 'rpt.e.totals')}</span>
                    <span className="block text-xs text-ink-500">{t(m === 'rows' ? 'rpt.e.rowsHint' : 'rpt.e.totalsHint')}</span>
                  </span>
                </button>
              ))}
            </div>
            <div className="mt-3 max-w-md">
              {mode === 'totals' ? (
                <FormField label={t('rpt.e.totalsBy')}>
                  <div data-testid="builder-group">
                    <Select value={groupField} onChange={chooseGroup} placeholder={t('rpt.e.choose')}
                      options={fields.filter((f) => GROUPABLE(f.type)).map((f) => ({ value: f.key, label: f.label }))} />
                  </div>
                </FormField>
              ) : (
                <FormField label={t('rpt.b.subtotalBy')} showOptional>
                  <Select value={subtotalBy} onChange={setSubtotalBy} isClearable placeholder={t('rpt.b.none')}
                    options={fields.filter((f) => f.type === 'text' || f.type === 'date').map((f) => ({ value: f.key, label: f.label }))} />
                </FormField>
              )}
            </div>
          </Step>

          <Step n={4} title={t('rpt.e.step4')} hint={t('rpt.e.step4Hint')}>
            <GroupEditor group={filter} onChange={setFilter} fields={fields} depth={1} advanced={advanced} />
            <button type="button" className="mt-3 text-sm text-brand-700 hover:underline" onClick={() => setAdvanced(!advanced)} data-testid="filter-advanced">
              {advanced ? t('rpt.e.simpler') : t('rpt.e.moreOptions')}
            </button>
          </Step>

          <Step n={5} title={t('rpt.e.step5')}>
            <div className="flex flex-wrap gap-2">
              <div className="min-w-[14rem] flex-1 sm:max-w-xs">
                <Select value={sortField} onChange={setSortField} isClearable placeholder={t('rpt.e.noOrder')}
                  options={totals ? columns.map((c) => ({ value: c.field, label: c.label || label(c.field) })) : fields.map((f) => ({ value: f.key, label: f.label }))} />
              </div>
              {sortField && (
                <div className="w-52">
                  <Select value={sortDir} onChange={(v) => setSortDir(v as 'asc' | 'desc')} options={sortChoices(field(sortField)?.type, t)} />
                </div>
              )}
            </div>
          </Step>

          <Card>
            <CardBody className="grid gap-3 sm:grid-cols-2">
              <FormField label={t('rpt.b.name')} required>
                <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={160} placeholder={t('rpt.e.namePlaceholder')} data-testid="builder-name" />
              </FormField>
              <FormField label={t('rpt.b.description')} showOptional>
                <Textarea rows={1} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={600} />
              </FormField>
            </CardBody>
          </Card>

          <Card>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 px-4 py-3">
              <span className="font-semibold text-ink-900">{t('rpt.b.previewTitle')}</span>
              <div className="w-44"><Select value={period} onChange={setPeriod} selectSize="sm" options={periods.map((p) => ({ value: p, label: t(`rpt.period.${p}` as TranslationKey) }))} /></div>
            </div>
            {preview ? (
              preview.rows.length ? <ReportTable result={preview} /> : <EmptyState title={t('rpt.noRows')} size="sm" />
            ) : <CardBody><p className="text-sm text-ink-500">{t('rpt.b.previewHint')}</p></CardBody>}
          </Card>
        </>
      )}

      <div className="sticky bottom-0 z-20 -mx-4 border-t border-ink-200 bg-surface/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
        <div className="flex items-center justify-end gap-2">
          <span className="me-auto hidden truncate text-sm text-ink-500 sm:block">{src ? `${src.name} · ${t('rpt.e.yourColumns', { n: columns.length })}` : t('rpt.e.step1')}</span>
          <Button variant="secondary" leadingIcon={<Eye className="h-4 w-4" />} onClick={runPreview} loading={busy === 'preview'} disabled={!source || !columns.length} data-testid="builder-preview">{t('rpt.b.preview')}</Button>
          <Button leadingIcon={<Save className="h-4 w-4" />} onClick={save} loading={busy === 'save'} disabled={!source} data-testid="builder-save">{t('rpt.e.save')}</Button>
        </div>
      </div>
    </div>
  );
}

function Step({ n, title, hint, children }: { n: number; title: string; hint?: string; children: ReactNode }) {
  return (
    <Card data-testid={`step-${n}`}>
      <CardBody>
        <div className="mb-3 flex items-start gap-3">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-600 text-sm font-bold text-white">{n}</span>
          <div>
            <h2 className="font-semibold text-ink-900">{title}</h2>
            {hint && <p className="text-sm text-ink-500">{hint}</p>}
          </div>
        </div>
        {children}
      </CardBody>
    </Card>
  );
}

function sortChoices(type: FieldType | undefined, t: T) {
  if (NUMERIC(type)) return [{ value: 'desc', label: t('rpt.e.highFirst') }, { value: 'asc', label: t('rpt.e.lowFirst') }];
  if (type === 'date' || type === 'datetime') return [{ value: 'desc', label: t('rpt.e.newFirst') }, { value: 'asc', label: t('rpt.e.oldFirst') }];
  return [{ value: 'asc', label: t('rpt.e.aToZ') }, { value: 'desc', label: t('rpt.e.zToA') }];
}

function GroupEditor({ group, onChange, fields, depth, onRemove, advanced }: {
  group: Group; onChange: (g: Group) => void; fields: SourceField[]; depth: number; onRemove?: () => void; advanced: boolean;
}) {
  const { t } = useTranslation();
  const set = (i: number, n: Node) => onChange({ ...group, items: group.items.map((x, j) => (j === i ? n : x)) });
  const remove = (i: number) => onChange({ ...group, items: group.items.filter((_, j) => j !== i) });
  const first = fields[0];
  return (
    <div className={depth > 1 ? 'rounded-md border border-dashed border-ink-200 p-3' : ''} data-testid={`filter-group-${depth}`}>
      {(group.items.length > 1 || depth > 1) && (
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <span className="text-sm text-ink-600">{t('rpt.e.include')}</span>
          <div className="inline-flex rounded-md bg-ink-100 p-0.5">
            {(['and', 'or'] as const).map((l) => (
              <button key={l} type="button" aria-pressed={group.logic === l} onClick={() => onChange({ ...group, logic: l })}
                className={`rounded px-3 py-1 text-xs font-semibold ${group.logic === l ? 'bg-surface text-ink-900 shadow-sm' : 'text-ink-500'}`}>
                {t(l === 'and' ? 'rpt.e.matchAll' : 'rpt.e.matchAny')}
              </button>
            ))}
          </div>
          {onRemove && <Button variant="ghost" size="sm" leadingIcon={<Trash2 className="h-4 w-4" />} onClick={onRemove}>{t('rpt.b.removeGroup')}</Button>}
        </div>
      )}
      {group.items.length === 0 && depth === 1 && <p className="mb-2 text-sm text-ink-500">{t('rpt.e.noFilters')}</p>}
      <div className="space-y-2">
        {group.items.map((n, i) => isGroup(n) ? (
          <GroupEditor key={i} group={n} onChange={(g) => set(i, g)} fields={fields} depth={depth + 1} onRemove={() => remove(i)} advanced={advanced} />
        ) : (
          <ConditionRow key={i} cond={n} onChange={(c) => set(i, c)} onRemove={() => remove(i)} fields={fields} />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {first && group.items.length < 30 && (
          <Button variant="secondary" size="sm" leadingIcon={<Plus className="h-4 w-4" />} data-testid="filter-add"
            onClick={() => onChange({ ...group, items: [...group.items, { field: first.key, op: OPS[first.type][0]!, value: '' }] })}>{t('rpt.e.addFilter')}</Button>
        )}
        {advanced && depth < 3 && (
          <Button variant="ghost" size="sm" leadingIcon={<Plus className="h-4 w-4" />} data-testid="filter-add-group"
            onClick={() => onChange({ ...group, items: [...group.items, { logic: group.logic === 'and' ? 'or' : 'and', items: [] }] })}>{t('rpt.b.addGroupFilter')}</Button>
        )}
      </div>
    </div>
  );
}

function ConditionRow({ cond, onChange, onRemove, fields }: { cond: Cond; onChange: (c: Cond) => void; onRemove: () => void; fields: SourceField[] }) {
  const { t } = useTranslation();
  const f = fields.find((x) => x.key === cond.field) ?? fields[0]!;
  const ops = OPS[f.type];
  const inputType = NUMERIC(f.type) ? 'number' : f.type === 'date' || f.type === 'datetime' ? 'date' : 'text';
  const pair = Array.isArray(cond.value) ? (cond.value as string[]) : ['', ''];
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md bg-ink-50 p-2" data-testid="filter-condition">
      <div className="min-w-[10rem] flex-1">
        <Select value={f.key} selectSize="sm"
          onChange={(v) => { const nf = fields.find((x) => x.key === v)!; onChange({ field: v, op: OPS[nf.type][0]!, value: '' }); }}
          options={fields.map((x) => ({ value: x.key, label: x.label }))} />
      </div>
      <div className="w-44">
        <Select value={ops.includes(cond.op) ? cond.op : ops[0]!} selectSize="sm"
          onChange={(v) => onChange({ ...cond, op: v, value: v === 'between' ? ['', ''] : '' })}
          options={ops.map((o) => ({ value: o, label: t(`rpt.op.${o}` as TranslationKey) }))} />
      </div>
      {cond.op === 'between' ? (
        <>
          <Input type={inputType} inputSize="sm" className="w-36" value={pair[0] ?? ''} onChange={(e) => onChange({ ...cond, value: [e.target.value, pair[1] ?? ''] })} />
          <span className="text-sm text-ink-500">{t('rpt.e.andWord')}</span>
          <Input type={inputType} inputSize="sm" className="w-36" value={pair[1] ?? ''} onChange={(e) => onChange({ ...cond, value: [pair[0] ?? '', e.target.value] })} />
        </>
      ) : !NO_VALUE.has(cond.op) && (
        <Input type={cond.op === 'in' ? 'text' : inputType} inputSize="sm" className="min-w-[8rem] flex-1" value={String(cond.value ?? '')}
          placeholder={cond.op === 'in' ? t('rpt.b.inHint') : f.type === 'money' ? t('rpt.b.moneyHint') : t('rpt.e.value')}
          onChange={(e) => onChange({ ...cond, value: e.target.value })} data-testid="filter-value" />
      )}
      <Button variant="ghost" size="icon" aria-label={t('common.delete')} onClick={onRemove}><Trash2 className="h-4 w-4" /></Button>
    </div>
  );
}

function toGroup(c?: ReportCondition | null): Group {
  if (!c) return { logic: 'and', items: [] };
  if (c.items) return { logic: c.logic === 'or' ? 'or' : 'and', items: c.items.map((x) => (x.items ? toGroup(x) : { field: x.field ?? '', op: x.op ?? 'eq', value: x.value })) };
  return { logic: 'and', items: [{ field: c.field ?? '', op: c.op ?? 'eq', value: c.value }] };
}

function fromGroup(g: Group): ReportCondition {
  return {
    logic: g.logic,
    /* A condition still waiting for its value is left out, not run as "equals nothing". */
    items: g.items
      .filter((n) => isGroup(n) || NO_VALUE.has(n.op) || (Array.isArray(n.value) ? n.value.every((v) => String(v ?? '').trim() !== '') : String(n.value ?? '').trim() !== ''))
      .map((n) => (isGroup(n) ? fromGroup(n) : { field: n.field, op: n.op, value: NO_VALUE.has(n.op) ? null : n.value })),
  };
}
