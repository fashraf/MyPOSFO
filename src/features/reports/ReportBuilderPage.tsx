import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, Eye, Plus, Save, Trash2, X } from 'lucide-react';
import { Alert, Button, Card, CardBody, CardHeader, EmptyState, FormField, Input, LoadingState, PageHeader, Select, Textarea } from '@/components/ui';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useToast } from '@/contexts/ToastContext';
import {
  reportService, type FieldType, type ReportColumnSpec, type ReportCondition, type ReportResult, type ReportSource, type ReportSpec,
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
const AGGS = ['sum', 'count', 'count_distinct', 'avg', 'min', 'max'];
const MAX_DEPTH = 3;

type Group = { logic: 'and' | 'or'; items: Node[] };
type Node = Group | { field: string; op: string; value?: unknown };
const isGroup = (n: Node): n is Group => 'items' in n;

/** The custom report builder: no SQL. Pick an approved data source, columns, filters, grouping, totals and sorting. */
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
  const [groupBy, setGroupBy] = useState<string[]>([]);
  const [sort, setSort] = useState<{ field: string; dir: 'asc' | 'desc' }[]>([]);
  const [subtotalBy, setSubtotalBy] = useState('');
  const [period, setPeriod] = useState('last_30_days');
  const [preview, setPreview] = useState<ReportResult | null>(null);
  const [busy, setBusy] = useState<'' | 'preview' | 'save'>('');
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(!id);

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
      setGroupBy(r.spec.groupBy ?? []);
      setSort(r.spec.sort ?? []);
      setSubtotalBy(r.spec.subtotalBy ?? '');
      setLoaded(true);
    }).catch((e: Error) => { setError(e.message); setLoaded(true); });
  }, [id]);

  const src = useMemo(() => sources?.find((s) => s.key === source), [sources, source]);
  const fields = src?.fields ?? [];
  const field = (k: string) => fields.find((f) => f.key === k);
  const label = (k: string) => field(k)?.label ?? k;
  const grouped = groupBy.length > 0;

  const chooseSource = (k: string) => {
    setSource(k);
    const s = sources?.find((x) => x.key === k);
    setColumns((s?.fields ?? []).slice(0, 4).map((f) => ({ field: f.key })));
    setFilter({ logic: 'and', items: [] });
    setGroupBy([]);
    setSort([]);
    setSubtotalBy('');
    setPreview(null);
  };

  const spec = (): ReportSpec => ({
    source,
    columns: columns.map((c) => ({ field: c.field, label: c.label?.trim() || null, agg: grouped && !groupBy.includes(c.field) ? c.agg || null : null })),
    filter: filter.items.length ? fromGroup(filter) : null,
    groupBy: grouped ? groupBy : null,
    sort: sort.length ? sort : null,
    subtotalBy: !grouped && subtotalBy ? subtotalBy : null,
  });

  const runPreview = async () => {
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
    if (!name.trim()) return setError(t('rpt.b.needName'));
    if (!source || columns.length === 0) return setError(t('rpt.b.needColumns'));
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

  const moveCol = (i: number, d: -1 | 1) => {
    const next = [...columns];
    const [c] = next.splice(i, 1);
    next.splice(i + d, 0, c!);
    setColumns(next);
  };
  const unusedFields = fields.filter((f) => !columns.some((c) => c.field === f.key));
  const fieldOptions = fields.map((f) => ({ value: f.key, label: f.label }));
  const periods = ['today', 'yesterday', 'last_7_days', 'last_30_days', 'this_month', 'last_month', 'this_year'];

  return (
    <div className="space-y-4" data-testid="report-builder">
      <PageHeader
        back={{ label: t('rpt.tabs.custom'), onClick: () => navigate('/reports/custom') }}
        title={id ? t('rpt.b.editTitle') : t('rpt.b.newTitle')}
        description={t('rpt.b.about')}
        actions={
          <>
            <Button variant="secondary" leadingIcon={<Eye className="h-4 w-4" />} onClick={runPreview} loading={busy === 'preview'} disabled={!source || !columns.length} data-testid="builder-preview">{t('rpt.b.preview')}</Button>
            <Button leadingIcon={<Save className="h-4 w-4" />} onClick={save} loading={busy === 'save'} data-testid="builder-save">{t('common.save')}</Button>
          </>
        }
      />
      {error && <Alert tone="danger">{error}</Alert>}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('rpt.b.details')} />
          <CardBody className="space-y-3">
            <FormField label={t('rpt.b.name')} required>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={160} data-testid="builder-name" />
            </FormField>
            <FormField label={t('rpt.b.description')} showOptional>
              <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={600} />
            </FormField>
            <FormField label={t('rpt.b.source')} required hint={t('rpt.b.sourceHint')}>
              <div data-testid="builder-source"><Select value={source} onChange={chooseSource} options={sources.map((s) => ({ value: s.key, label: s.name }))} /></div>
            </FormField>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title={t('rpt.b.groupSort')} description={t('rpt.b.groupHint')} />
          <CardBody className="space-y-3">
            <FormField label={t('rpt.b.groupBy')}>
              <div className="flex flex-wrap items-center gap-2">
                {groupBy.map((g) => (
                  <span key={g} className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-1 text-sm text-brand-700">
                    {label(g)}
                    <button type="button" aria-label={t('common.delete')} onClick={() => setGroupBy(groupBy.filter((x) => x !== g))}><X className="h-3.5 w-3.5" /></button>
                  </span>
                ))}
                {groupBy.length < 4 && source && (
                  <div data-testid="builder-group"><Select value="" onChange={(v) => v && setGroupBy([...groupBy, v])} placeholder={t('rpt.b.addGroup')} className="min-w-[12rem]"
                    options={fields.filter((f) => !groupBy.includes(f.key) && (f.type === 'text' || f.type === 'date' || f.type === 'bool')).map((f) => ({ value: f.key, label: f.label }))} /></div>
                )}
              </div>
            </FormField>
            {!grouped && (
              <FormField label={t('rpt.b.subtotalBy')} showOptional>
                <Select value={subtotalBy} onChange={setSubtotalBy} isClearable placeholder={t('rpt.b.none')}
                  options={fields.filter((f) => f.type === 'text' || f.type === 'date').map((f) => ({ value: f.key, label: f.label }))} />
              </FormField>
            )}
            <FormField label={t('rpt.b.sort')}>
              <div className="space-y-2">
                {sort.map((s, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <Select value={s.field} onChange={(v) => setSort(sort.map((x, j) => (j === i ? { ...x, field: v } : x)))} className="flex-1"
                      options={(grouped ? columns.map((c) => ({ value: c.field, label: c.label || label(c.field) })) : fieldOptions)} />
                    <Select value={s.dir} onChange={(v) => setSort(sort.map((x, j) => (j === i ? { ...x, dir: v as 'asc' | 'desc' } : x)))} className="w-36"
                      options={[{ value: 'asc', label: t('rpt.b.asc') }, { value: 'desc', label: t('rpt.b.desc') }]} />
                    <Button variant="ghost" size="icon" aria-label={t('common.delete')} onClick={() => setSort(sort.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
                  </div>
                ))}
                {sort.length < 4 && source && (
                  <Button variant="ghost" size="sm" leadingIcon={<Plus className="h-4 w-4" />} onClick={() => setSort([...sort, { field: columns[0]?.field ?? fields[0]?.key ?? '', dir: 'desc' }])}>{t('rpt.b.addSort')}</Button>
                )}
              </div>
            </FormField>
          </CardBody>
        </Card>
      </div>

      <Card>
        <CardHeader title={t('rpt.b.columns')} description={t('rpt.b.columnsHint')} />
        <CardBody className="space-y-2">
          {!source && <p className="text-sm text-ink-500">{t('rpt.b.pickSource')}</p>}
          {columns.map((c, i) => {
            const f = field(c.field);
            const aggregated = grouped && !groupBy.includes(c.field);
            const aggs = f && (f.type === 'money' || f.type === 'number') ? AGGS : ['count', 'count_distinct', 'min', 'max'];
            return (
              <div key={`${c.field}-${i}`} className="flex flex-wrap items-center gap-2 rounded-md border border-ink-100 p-2" data-testid="builder-column">
                <span className="w-full text-sm font-medium text-ink-800 sm:w-44 sm:truncate">{label(c.field)}</span>
                <Input value={c.label ?? ''} onChange={(e) => setColumns(columns.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
                  placeholder={t('rpt.b.heading')} className="min-w-[10rem] flex-1" inputSize="sm" />
                {aggregated && (
                  <Select value={c.agg ?? (f && (f.type === 'money' || f.type === 'number') ? 'sum' : 'count')} selectSize="sm" className="w-40"
                    onChange={(v) => setColumns(columns.map((x, j) => (j === i ? { ...x, agg: v } : x)))}
                    options={aggs.map((a) => ({ value: a, label: t(`rpt.agg.${a}` as TranslationKey) }))} />
                )}
                <div className="flex gap-1">
                  <Button variant="ghost" size="icon" aria-label={t('rpt.b.up')} disabled={i === 0} onClick={() => moveCol(i, -1)}><ArrowUp className="h-4 w-4" /></Button>
                  <Button variant="ghost" size="icon" aria-label={t('rpt.b.down')} disabled={i === columns.length - 1} onClick={() => moveCol(i, 1)}><ArrowDown className="h-4 w-4" /></Button>
                  <Button variant="ghost" size="icon" aria-label={t('common.delete')} onClick={() => setColumns(columns.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
                </div>
              </div>
            );
          })}
          {source && unusedFields.length > 0 && columns.length < 40 && (
            <div data-testid="builder-add-column"><Select value="" onChange={(v) => v && setColumns([...columns, { field: v }])} placeholder={t('rpt.b.addColumn')} className="max-w-xs"
              options={unusedFields.map((f) => ({ value: f.key, label: f.label }))} /></div>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title={t('rpt.b.filters')} description={t('rpt.b.filtersHint')} />
        <CardBody>
          {source ? (
            <GroupEditor group={filter} onChange={setFilter} fields={fields} depth={1} />
          ) : <p className="text-sm text-ink-500">{t('rpt.b.pickSource')}</p>}
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title={t('rpt.b.previewTitle')}
          action={
            <div className="flex items-center gap-2">
              <Select value={period} onChange={setPeriod} selectSize="sm" className="w-44" options={periods.map((p) => ({ value: p, label: t(`rpt.period.${p}` as TranslationKey) }))} />
              <Button size="sm" variant="secondary" onClick={runPreview} loading={busy === 'preview'} disabled={!source || !columns.length}>{t('rpt.b.preview')}</Button>
            </div>
          }
        />
        {preview ? (
          preview.rows.length ? <ReportTable result={preview} /> : <EmptyState title={t('rpt.noRows')} size="sm" />
        ) : <CardBody><p className="text-sm text-ink-500">{t('rpt.b.previewHint')}</p></CardBody>}
      </Card>
    </div>
  );
}

function GroupEditor({ group, onChange, fields, depth, onRemove }: {
  group: Group; onChange: (g: Group) => void; fields: ReportSource['fields']; depth: number; onRemove?: () => void;
}) {
  const { t } = useTranslation();
  const set = (i: number, n: Node) => onChange({ ...group, items: group.items.map((x, j) => (j === i ? n : x)) });
  const remove = (i: number) => onChange({ ...group, items: group.items.filter((_, j) => j !== i) });
  const first = fields[0];
  return (
    <div className={depth > 1 ? 'rounded-md border border-dashed border-ink-200 p-3' : ''} data-testid={`filter-group-${depth}`}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-sm text-ink-600">{t('rpt.b.match')}</span>
        <div className="inline-flex rounded-md bg-ink-100 p-0.5">
          {(['and', 'or'] as const).map((l) => (
            <button key={l} type="button" aria-pressed={group.logic === l} onClick={() => onChange({ ...group, logic: l })}
              className={`rounded px-3 py-1 text-xs font-semibold ${group.logic === l ? 'bg-surface text-ink-900 shadow-sm' : 'text-ink-500'}`}>
              {t(`rpt.b.${l}` as TranslationKey)}
            </button>
          ))}
        </div>
        {onRemove && <Button variant="ghost" size="sm" leadingIcon={<Trash2 className="h-4 w-4" />} onClick={onRemove}>{t('rpt.b.removeGroup')}</Button>}
      </div>
      <div className="space-y-2">
        {group.items.map((n, i) => isGroup(n) ? (
          <GroupEditor key={i} group={n} onChange={(g) => set(i, g)} fields={fields} depth={depth + 1} onRemove={() => remove(i)} />
        ) : (
          <ConditionRow key={i} cond={n} onChange={(c) => set(i, c)} onRemove={() => remove(i)} fields={fields} />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {first && group.items.length < 30 && (
          <Button variant="ghost" size="sm" leadingIcon={<Plus className="h-4 w-4" />} data-testid="filter-add"
            onClick={() => onChange({ ...group, items: [...group.items, { field: first.key, op: OPS[first.type][0]!, value: '' }] })}>{t('rpt.b.addCondition')}</Button>
        )}
        {depth < MAX_DEPTH && (
          <Button variant="ghost" size="sm" leadingIcon={<Plus className="h-4 w-4" />} data-testid="filter-add-group"
            onClick={() => onChange({ ...group, items: [...group.items, { logic: group.logic === 'and' ? 'or' : 'and', items: [] }] })}>{t('rpt.b.addGroupFilter')}</Button>
        )}
      </div>
    </div>
  );
}

function ConditionRow({ cond, onChange, onRemove, fields }: {
  cond: { field: string; op: string; value?: unknown }; onChange: (c: { field: string; op: string; value?: unknown }) => void; onRemove: () => void; fields: ReportSource['fields'];
}) {
  const { t } = useTranslation();
  const f = fields.find((x) => x.key === cond.field) ?? fields[0]!;
  const ops = OPS[f.type];
  const inputType = f.type === 'money' || f.type === 'number' ? 'number' : f.type === 'date' || f.type === 'datetime' ? 'date' : 'text';
  const pair = Array.isArray(cond.value) ? (cond.value as string[]) : ['', ''];
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="filter-condition">
      <Select value={f.key} selectSize="sm" className="min-w-[10rem] flex-1"
        onChange={(v) => { const nf = fields.find((x) => x.key === v)!; onChange({ field: v, op: OPS[nf.type][0]!, value: '' }); }}
        options={fields.map((x) => ({ value: x.key, label: x.label }))} />
      <Select value={ops.includes(cond.op) ? cond.op : ops[0]!} selectSize="sm" className="w-44"
        onChange={(v) => onChange({ ...cond, op: v, value: v === 'between' ? ['', ''] : '' })}
        options={ops.map((o) => ({ value: o, label: t(`rpt.op.${o}` as TranslationKey) }))} />
      {cond.op === 'between' ? (
        <>
          <Input type={inputType} inputSize="sm" className="w-36" value={pair[0] ?? ''} onChange={(e) => onChange({ ...cond, value: [e.target.value, pair[1] ?? ''] })} />
          <span className="text-sm text-ink-500">{t('rpt.b.and')}</span>
          <Input type={inputType} inputSize="sm" className="w-36" value={pair[1] ?? ''} onChange={(e) => onChange({ ...cond, value: [pair[0] ?? '', e.target.value] })} />
        </>
      ) : !NO_VALUE.has(cond.op) && (
        <Input type={cond.op === 'in' ? 'text' : inputType} inputSize="sm" className="min-w-[8rem] flex-1" value={String(cond.value ?? '')}
          placeholder={cond.op === 'in' ? t('rpt.b.inHint') : f.type === 'money' ? t('rpt.b.moneyHint') : ''}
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
