import { useEffect, useState } from 'react';
import { Gift } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { formatDate } from '@/lib/format';
import { loyaltyService, type LoyaltyAccount } from '@/services/loyaltyService';

/** K-04: a customer's points — balance and where each change came from (earn only; no redemption yet). */
export function LoyaltyPanel({ customerId }: { customerId: string }) {
  const { t, language } = useTranslation();
  const [account, setAccount] = useState<LoyaltyAccount | null>(null);
  const [failed, setFailed] = useState(false);
  const on = loyaltyService.settings().enabled;
  useEffect(() => {
    if (!on) return;
    let live = true;
    setAccount(null); setFailed(false);
    loyaltyService.account(customerId).then((a) => { if (live) setAccount(a); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [customerId, on]);
  if (!on) return null;
  return (
    <section className="space-y-2" data-testid="loyalty-panel">
      <h3 className="flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wider text-ink-400">
        <Gift className="h-3.5 w-3.5" /> {t('loyalty.title')}
      </h3>
      {failed ? <p className="text-sm text-danger-600">{t('loyalty.loadFailed')}</p> : !account ? <p className="text-sm text-ink-500">…</p> : (
        <>
          <p className="text-sm text-ink-700"><span className="numeric text-xl font-semibold text-ink-900" data-testid="loyalty-balance">{account.balance}</span> {t('loyalty.points')}</p>
          {account.history.length === 0 ? <p className="text-xs text-ink-500">{t('loyalty.none')}</p> : (
            <ul className="divide-y divide-ink-100 rounded-md border border-ink-200 text-sm" data-testid="loyalty-history">
              {account.history.map((row, i) => (
                <li key={`${row.kind}-${row.document}-${i}`} className="flex items-center justify-between gap-2 px-3 py-1.5">
                  <span className="text-ink-700">{t(`loyalty.kinds.${row.kind}`, { doc: row.document, invoice: String(row.invoiceNo) })}</span>
                  <span className="flex items-center gap-3">
                    <span className="text-xs text-ink-500">{row.at ? formatDate(row.at, { language }) : ''}</span>
                    <span className={`numeric font-semibold ${row.points >= 0 ? 'text-success-700' : 'text-danger-600'}`}>{row.points > 0 ? `+${row.points}` : row.points}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="text-2xs text-ink-500">{t('loyalty.phaseNote')}</p>
        </>
      )}
    </section>
  );
}
