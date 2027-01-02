import { useState } from 'react';
import { CheckCircle2, ScanSearch } from 'lucide-react';
import { Badge, Button, CurrencyDisplay, Modal, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '@/components/ui';
import { useToast } from '@/contexts/ToastContext';
import { useTranslation } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { formatDate } from '@/lib/format';
import { applyLedgerReconcile, ledgerBackup, planLedgerReconcile, revenueCheck, verifyLedger, type ReconcileItem } from '@/services/ledgerReconcile';

/**
 * Ledger → "Check against documents" (WEB-01, history): lists every sale, cancellation and return the ledger does not
 * reflect, and posts the corrections only after you confirm. Nothing already posted is edited; running it again finds
 * nothing to do.
 */
/** R2-05: the dry run as a CSV (every proposed link and every row held for review), to check before confirming. */
function downloadPlan(plan: ReconcileItem[] | null) {
  if (!plan) return;
  const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const rows = [['kind', 'document', 'date', 'amount', 'entry_id', 'evidence'].join(','),
    ...plan.map((i) => [i.kind, i.document, i.date, (i.amountH / 100).toFixed(2), i.entryId ?? '', i.detail].map((v) => q(String(v))).join(','))];
  const url = URL.createObjectURL(new Blob(['\ufeff' + rows.join('\n')], { type: 'text/csv' }));
  const a = document.createElement('a'); a.href = url; a.download = 'ledger-reconcile-preview.csv';
  document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
}

/* R-04: say what kind of problem it is. A link correction is a reference fix — the money is already posted — and must
   not read as "not reflected in the ledger"; only cancellations and returns never posted change the money. */
function headline(items: { kind: string }[], t: (key: TranslationKey, vars?: Record<string, string | number>) => string): string {
  const links = items.filter((i) => i.kind === 'relink').length;
  const unposted = items.filter((i) => i.kind === 'void' || i.kind === 'return').length;
  return [links > 0 ? t('reconcile.foundLinks', { count: links }) : '', unposted > 0 ? t('reconcile.foundUnposted', { count: unposted }) : ''].filter(Boolean).join(' ');
}

export function ReconcileLedger({ actor, onDone }: { actor: string; onDone: () => void }) {
  const { t, language } = useTranslation();
  const toast = useToast();
  const [plan, setPlan] = useState<ReconcileItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [totals, setTotals] = useState<Awaited<ReturnType<typeof revenueCheck>> | null>(null);
  const actionable = (plan ?? []).filter((item) => item.kind !== 'missing');
  const missing = (plan ?? []).filter((item) => item.kind === 'missing');

  async function check() {
    setBusy(true);
    try { const [p, r] = await Promise.all([planLedgerReconcile(), revenueCheck()]); setTotals(r); setPlan(p); } finally { setBusy(false); }
  }
  async function post() {
    setBusy(true);
    try {
      /* R-02: a backup of the ledger is saved to this device first; then the repair (idempotent, each change recorded
         on its entry); then the acceptance checks — nothing pending, no duplicates, still balanced. */
      const backup = await ledgerBackup();
      const url = URL.createObjectURL(new Blob([backup], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url; a.download = `ledger-backup-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`;
      document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
      const done = await applyLedgerReconcile(actor);
      const check = await verifyLedger();
      if (check.pendingLinks === 0 && check.duplicates === 0 && check.balanced) toast.success(t('reconcile.posted', { count: done.length }), t('reconcile.verified', { n: check.distinctSaleSources }));
      else toast.warning(t('reconcile.posted', { count: done.length }), t('reconcile.notClean', { pending: check.pendingLinks, dup: check.duplicates }));
      setPlan(null);
      onDone();
    } catch (error) {
      toast.error(t('reconcile.failed'), error instanceof Error ? error.message : undefined);
    } finally { setBusy(false); }
  }

  return (
    <>
      <Button variant="outline" size="sm" leadingIcon={<ScanSearch />} loading={busy && plan === null} onClick={check} data-testid="ledger-reconcile">
        {t('reconcile.check')}
      </Button>
      <Modal
        open={plan !== null}
        onClose={() => setPlan(null)}
        size="lg"
        title={t('reconcile.title')}
        description={actionable.length > 0 ? headline(actionable, t) : undefined}
        footer={actionable.length > 0 ? (
          <>
            <Button variant="outline" onClick={() => downloadPlan(plan)} data-testid="ledger-reconcile-export">{t('reconcile.exportPreview')}</Button>
            <Button variant="outline" onClick={() => setPlan(null)}>{t('common.cancel')}</Button>
            <Button onClick={post} loading={busy} data-testid="ledger-reconcile-confirm">{t('reconcile.confirm', { count: actionable.length })}</Button>
          </>
        ) : (
          <>
            {missing.length > 0 && <Button variant="outline" onClick={() => downloadPlan(plan)} data-testid="ledger-reconcile-export">{t('reconcile.exportPreview')}</Button>}
            <Button onClick={() => setPlan(null)}>{t('common.close')}</Button>
          </>
        )}
      >
        {/* R3-01: totals first — whether the ledger's sales revenue and VAT agree with the documents. */}
        {plan && totals && (
          <p className={`mb-3 text-sm ${totals.ledgerNetH === totals.documentsNetH && totals.ledgerVatH === totals.documentsVatH ? 'text-success-700' : 'text-danger-700'}`} data-testid="ledger-reconcile-totals">
            {t(totals.ledgerNetH === totals.documentsNetH && totals.ledgerVatH === totals.documentsVatH ? 'reconcile.totalsMatch' : 'reconcile.totalsDiffer', {
              ledger: (totals.ledgerNetH / 100).toFixed(2), docs: (totals.documentsNetH / 100).toFixed(2),
              ledgerVat: (totals.ledgerVatH / 100).toFixed(2), docsVat: (totals.documentsVatH / 100).toFixed(2) })}
          </p>
        )}
        {plan && actionable.length === 0 && missing.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-success-700" data-testid="ledger-reconcile-clean"><CheckCircle2 className="h-5 w-5" /> {t('reconcile.clean')}</p>
        ) : plan && actionable.length === 0 ? (
          /* NQA-02: "matches every sale" was shown next to "9 documents have no entry": never both. */
          <div className="space-y-2" data-testid="ledger-reconcile-review">
            <p className="text-sm font-medium text-warning-700">{t('reconcile.review', { count: missing.length })}</p>
            <p className="text-xs text-ink-500">{t('reconcile.missingNote', { count: missing.length })}</p>
            <Table>
              <TableHead>
                <TableRow>
                  <TableHeaderCell>{t('reconcile.document')}</TableHeaderCell>
                  <TableHeaderCell>{t('reconcile.date')}</TableHeaderCell>
                  <TableHeaderCell numeric>{t('reconcile.amount')}</TableHeaderCell>
                  <TableHeaderCell>{t('reconcile.why')}</TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {missing.map((item, i) => (
                  <TableRow key={`m-${item.document}-${i}`}>
                    <TableCell className="numeric">{item.document}</TableCell>
                    <TableCell>{formatDate(item.date, { language })}</TableCell>
                    <TableCell numeric><CurrencyDisplay amount={item.amountH} /></TableCell>
                    <TableCell className="text-xs text-ink-500">{item.detail}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : plan ? (
          <div className="space-y-3">
            <p className="text-sm text-ink-500">{t('reconcile.explain')}</p>
            <Table>
              <TableHead>
                <TableRow>
                  <TableHeaderCell>{t('reconcile.what')}</TableHeaderCell>
                  <TableHeaderCell>{t('reconcile.document')}</TableHeaderCell>
                  <TableHeaderCell>{t('reconcile.date')}</TableHeaderCell>
                  <TableHeaderCell numeric>{t('reconcile.amount')}</TableHeaderCell>
                  <TableHeaderCell>{t('reconcile.why')}</TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {actionable.map((item, i) => (
                  <TableRow key={`${item.kind}-${item.document}-${i}`}>
                    <TableCell><Badge tone={item.kind === 'relink' ? 'neutral' : item.kind === 'return' || item.kind === 'void' ? 'warning' : 'info'}>{t(`reconcile.kinds.${item.kind}` as TranslationKey)}</Badge></TableCell>
                    <TableCell className="numeric">{item.document}</TableCell>
                    <TableCell>{formatDate(item.date, { language })}</TableCell>
                    <TableCell numeric><CurrencyDisplay amount={item.amountH} /></TableCell>
                    <TableCell className="text-xs text-ink-500">{item.detail}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {missing.length > 0 && (
              <div className="space-y-1" data-testid="ledger-reconcile-review">
                <p className="text-xs text-ink-500">{t('reconcile.missingNote', { count: missing.length })}</p>
                <Table>
                  <TableBody>
                    {missing.map((item, i) => (
                      <TableRow key={`m-${item.document}-${i}`}>
                        <TableCell className="numeric">{item.document}</TableCell>
                        <TableCell>{formatDate(item.date, { language })}</TableCell>
                        <TableCell numeric><CurrencyDisplay amount={item.amountH} /></TableCell>
                        <TableCell className="text-xs text-ink-500">{item.detail}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        ) : null}
      </Modal>
    </>
  );
}
