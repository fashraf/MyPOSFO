import { ServerCrash } from 'lucide-react';
import { EmptyState } from '@/components/ui';
import { useTranslation } from '@/i18n';

/** Reports run on the server; the browser-only demo has none. */
export function ServerOnly() {
  const { t } = useTranslation();
  return (
    <EmptyState
      icon={<ServerCrash className="h-6 w-6" />}
      title={t('rpt.serverOnlyTitle')}
      description={t('rpt.serverOnly')}
      className="mt-10"
    />
  );
}
