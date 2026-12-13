import { DATA_SOURCE } from '@/config/env';
import { api } from './apiClient';

/**
 * Receipt defaults set once for every client in Ayn → Settings → QR code. A printer's own QR size wins; this is the
 * size for printers without one. Kept in the browser too, so receipts printed offline (SUNMI) use the same size.
 */
const KEY = 'pos.printDefaults';
type PrintDefaults = { qrSizePx: number | null };
let current: PrintDefaults = read();
let loaded = 0;

function read(): PrintDefaults {
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? 'null'); return { qrSizePx: typeof v?.qrSizePx === 'number' ? v.qrSizePx : null }; }
  catch { return { qrSizePx: null }; }
}

/** The platform QR size in px, or null for each paper's default. Refreshes from the server at most once a minute. */
export async function platformQrSize(): Promise<number | null> {
  if (DATA_SOURCE !== 'mock' && Date.now() - loaded > 60_000) {
    try {
      const r = await api.get<{ qrSizePx?: number | null }>('/api/business/print-defaults');
      current = { qrSizePx: typeof r?.qrSizePx === 'number' ? r.qrSizePx : null };
      loaded = Date.now();
      try { localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* storage full or blocked: memory copy is enough */ }
    } catch { /* offline: keep the last known size */ }
  }
  return current.qrSizePx;
}

/**
 * The QR size a receipt prints with. Ayn's size (Ayn → Settings → QR code) wins whenever it is set, so one change there
 * reaches every bill; a printer's own size only applies while Ayn has none. (A printer saved with an old size used to
 * override Ayn, so raising the size in Ayn changed nothing on those printers.)
 */
export async function receiptQrSize(printerPx?: number | null): Promise<number | null> {
  return (await platformQrSize()) ?? printerPx ?? null;
}
