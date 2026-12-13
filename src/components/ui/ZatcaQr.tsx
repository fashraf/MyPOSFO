import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { cn } from '@/lib/cn';

export interface ZatcaQrProps {
  /** Base64 TLV payload, exactly as ZATCA readers expect it. */
  payload: string;
  /** Rendered size in CSS pixels. */
  size?: number;
  className?: string;
  /** Tap to show it full screen, so a customer can scan it from the cashier's screen. */
  zoomLabel?: string;
  closeLabel?: string;
}

/**
 * The receipt QR.
 *
 * Generated locally as SVG (no image service), so it works offline and prints
 * crisply on a 58mm thermal head. Error-correction M is what ZATCA's own
 * samples use: enough redundancy for a creased receipt, small enough to fit.
 */
export function ZatcaQr({ payload, size = 132, className, zoomLabel, closeLabel }: ZatcaQrProps) {
  const [svg, setSvg] = useState<string | null>(null);
  const [zoom, setZoom] = useState(false);

  useEffect(() => {
    let cancelled = false;
    QRCode.toString(payload, { type: 'svg', errorCorrectionLevel: 'M', margin: 1, color: { dark: '#111113', light: '#ffffff' } })
      .then((markup) => {
        if (!cancelled) setSvg(markup);
      })
      .catch(() => {
        if (!cancelled) setSvg(null);
      });
    return () => {
      cancelled = true;
    };
  }, [payload]);

  const box = (
    <div
      role="img"
      aria-label="ZATCA QR code"
      className={cn('overflow-hidden rounded-md bg-white [&>svg]:h-full [&>svg]:w-full', className)}
      style={{ width: size, height: size }}
      // The markup comes from the qrcode library, built from our own payload.
      dangerouslySetInnerHTML={svg ? { __html: svg } : undefined}
    />
  );
  if (!zoomLabel) return box;
  return (
    <>
      <button type="button" onClick={() => setZoom(true)} title={zoomLabel} aria-label={zoomLabel} className="shrink-0 cursor-zoom-in" data-testid="qr-zoom">{box}</button>
      {zoom && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-[80] flex flex-col items-center justify-center gap-4 bg-black/80 p-4"
          onClick={() => setZoom(false)} data-testid="qr-zoomed">
          <div className="rounded-xl bg-white p-4 [&>svg]:h-full [&>svg]:w-full" style={{ width: 'min(86vw, 70vh, 460px)', height: 'min(86vw, 70vh, 460px)' }}
            dangerouslySetInnerHTML={svg ? { __html: svg } : undefined} />
          <button type="button" className="rounded-lg bg-white px-4 py-2 text-sm font-medium text-ink-900">{closeLabel ?? '×'}</button>
        </div>
      )}
    </>
  );
}
