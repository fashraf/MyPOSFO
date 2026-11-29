import { useEffect, useState } from 'react';
import { cn } from '@/lib/cn';
import { businessName, logoService } from '@/services/logoService';
import { useTranslation } from '@/i18n';

export interface BusinessMarkProps {
  initials?: string;
  size?: number;
  /** Show "Powered by Nazad" beneath the logo. Off by default: it normally sits under the name (see BusinessBadge). */
  powered?: boolean;
  className?: string;
  fallback?: React.ReactNode;
}

export function useBusinessLogo(): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void logoService.get().then((value) => alive && setUrl(value));
    const off = logoService.subscribe(setUrl);
    return () => {
      alive = false;
      off();
    };
  }, []);
  return url;
}

/** The restaurant's own logo (or its initials), with "Powered by Nazad" in small type underneath. */
export function BusinessMark({ initials, size = 32, powered = false, className, fallback }: BusinessMarkProps) {
  const url = useBusinessLogo();
  return (
    <span className={cn('inline-flex shrink-0 flex-col items-center', className)} style={{ minWidth: size }}>
      <span
        className="grid place-items-center overflow-hidden rounded-md border border-ink-200 bg-surface"
        style={{ width: size, height: size }}
      >
        {url ? (
          <img src={url} alt="" className="h-full w-full object-contain" />
        ) : (
          fallback ?? (
            <span className="grid h-full w-full place-items-center bg-ink-900 text-2xs font-bold tracking-wide text-ink-50">
              {initials ?? '•'}
            </span>
          )
        )}
      </span>
      {powered && (
        <span dir="ltr" className="mt-0.5 whitespace-nowrap leading-none text-ink-400" style={{ fontSize: '8.5px' }}>
          Powered by Nazad
        </span>
      )}
    </span>
  );
}

export const twoLetters = (name?: string | null) => {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return undefined;
  return (words.length > 1 ? words[0][0] + words[1][0] : words[0].slice(0, 2)).toUpperCase();
};

export function PoweredBy() {
  return (
    <span dir="ltr" className="block whitespace-nowrap leading-none text-ink-400" style={{ fontSize: '8.5px' }}>
      Powered by Nazad
    </span>
  );
}

/** Logo (or two letters of the name), then the name with "Powered by Nazad" under it. */
export function BusinessBadge({ name, size = 32, initials }: { name: string; size?: number; initials?: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <BusinessMark size={size} initials={initials ?? twoLetters(name)} />
      <span className="min-w-0">
        <span className="block truncate text-md font-semibold tracking-tight text-ink-900">{name}</span>
        <PoweredBy />
      </span>
    </span>
  );
}

/** Sign-in screens: the business's logo and name when known, otherwise the product mark. */
export function AuthBrand({ brand }: { brand: React.ReactNode }) {
  const url = useBusinessLogo();
  const { language } = useTranslation();
  const [name, setName] = useState<{ nameEn: string; nameAr: string } | null>(null);
  useEffect(() => {
    void businessName().then(setName);
  }, []);
  const shown = name ? (language === 'ar' ? name.nameAr || name.nameEn : name.nameEn || name.nameAr) : '';
  if (!url && !shown) return <>{brand}</>;
  return <BusinessBadge name={shown} size={40} />;
}
