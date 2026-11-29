import { useEffect, useState } from 'react';
import { cn } from '@/lib/cn';
import { logoService } from '@/services/logoService';

export interface BusinessMarkProps {
  initials?: string;
  size?: number;
  /** Show "Powered by Nazad" beneath (8.5px). On by default: it goes wherever the business appears. */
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
export function BusinessMark({ initials, size = 32, powered = true, className, fallback }: BusinessMarkProps) {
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

/** Sign-in screens: the restaurant's logo when one is uploaded, otherwise the product mark. */
export function AuthBrand({ brand }: { brand: React.ReactNode }) {
  const url = useBusinessLogo();
  return url ? <BusinessMark size={44} /> : <>{brand}</>;
}
