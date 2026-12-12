import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Copy, Globe, ShoppingCart } from 'lucide-react';
import { Button, Card, CardBody } from '@/components/ui';
import { useTranslation, type TranslationKey } from '@/i18n';

/** Inside the Android app: this page is done on the web (same sign-in, same data). */
export function WebOnly() {
  const { t } = useTranslation();
  const tk = (k: string) => t(`appMode.${k}` as TranslationKey);
  const [copied, setCopied] = useState(false);
  const url = window.location.origin + window.location.pathname;
  return (
    <div className="mx-auto max-w-md py-10" data-testid="web-only">
      <Card><CardBody className="space-y-4 text-center">
        <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-brand-50 text-brand-700"><Globe className="h-6 w-6" /></span>
        <h1 className="text-lg font-semibold text-ink-900">{tk('title')}</h1>
        <p className="text-sm text-ink-600">{tk('text')}</p>
        <p dir="ltr" className="break-all rounded-lg bg-ink-50 p-2 font-mono text-xs text-ink-700">{url}</p>
        <div className="flex flex-col gap-2">
          <Button variant="outline" leadingIcon={<Copy />} onClick={() => { void navigator.clipboard?.writeText(url).then(() => setCopied(true)).catch(() => undefined); }}>
            {copied ? tk('copied') : tk('copy')}
          </Button>
          <Link to="/pos"><Button className="w-full" leadingIcon={<ShoppingCart />}>{tk('backToPos')}</Button></Link>
        </div>
      </CardBody></Card>
    </div>
  );
}
