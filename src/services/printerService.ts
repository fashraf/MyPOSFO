import { SERVER_CORE, USE_MOCKS } from '@/config/env';
import { receiptQrSize } from './printDefaults';
import { orderTimelineApi } from './api/orderTimelineApi';
import { api } from './apiClient';
import { clone, delay, nextId, timestamp } from './mock/store';
import { registerSlice, schedulePersist } from './mock/db';
import { seedFor } from './mock/seed';
import { companyService } from './companyService';
import { buildReceiptModel, renderReceipt, testModel, toBase64, type ReceiptModel } from '@/lib/escpos';
import { PrintError, appUsbDevices, sendBluetooth, sendNetwork, sendUsb, withTimeout } from '@/lib/printTransports';
import { DRAWER_KICK } from '@/lib/escpos';
import { askApp, isNativeApp, appDeviceInfo } from '@/lib/nativeApp';
import { deviceId } from '@/lib/deviceInfo';
import { logActivity } from '@/lib/appActivity';
import { printHtml, renderDocument } from '@/lib/receipt';
import { IN_APP } from '@/config/appMode';
import type { Customer, Sale } from '@/types/sales';
import type { PrintDocKind, PrintJob, PrintOutcome, PrinterConfig } from '@/types/printers';

/**
 * Printers and print jobs.
 *
 * Printer settings live with the business (per branch). A Bluetooth pairing
 * belongs to the device that made it — another phone pairs again with one tap.
 */

let printers: PrinterConfig[] = [];
let jobs: PrintJob[] = [];

function seedPrinters(tenantId: string): PrinterConfig[] {
  const branches = seedFor(tenantId).branches;
  return branches.flatMap((b) => [
    {
      id: `prn_${b.id}_screen`, name: 'Screen preview', branchId: b.id, connection: 'preview' as const, paperWidth: 80 as const,
      mode: 'auto' as const, dataSaver: false, copies: 1, documents: ['receipt', 'gift', 'kitchen'] as PrintDocKind[],
      defaultFor: ['receipt'] as PrintDocKind[], status: 'active' as const,
    },
    {
      id: `prn_${b.id}_system`, name: 'Device print dialog (A4 / AirPrint / Sunmi)', branchId: b.id, connection: 'system' as const, paperWidth: 80 as const,
      mode: 'auto' as const, dataSaver: false, copies: 1, documents: ['receipt', 'gift', 'kitchen', 'a4'] as PrintDocKind[],
      defaultFor: ['a4'] as PrintDocKind[], status: 'active' as const,
    },
  ]);
}

registerSlice('printers', {
  capture: () => ({ printers, jobs }),
  restore: (snap: { printers: PrinterConfig[]; jobs: PrintJob[] }) => {
    if (!Array.isArray(snap.printers)) throw new Error('printers snapshot is malformed');
    printers = snap.printers;
    jobs = snap.jobs ?? [];
  },
  seed: (tenantId) => {
    printers = seedPrinters(tenantId);
    jobs = [];
  },
});

export interface PrintSaleInput {
  sale: Sale;
  kind: PrintDocKind;
  printerId?: string | null;
  branchName: string;
  customer?: Customer | null;
  language: 'ar' | 'en';
  /** How long saving the sale took before printing began (shown in Ayn as the "save" step). */
  saveMs?: number;
}

const forBranch = (branchId: string | null) => printers.filter((p) => !branchId || p.branchId === branchId || p.branchId === null);

/** Step timer: steps.render = ms since the last mark. */
function stopwatch() {
  const start = performance.now();
  let last = start;
  const steps: Record<string, number> = {};
  return {
    steps,
    mark(name: string) { const now = performance.now(); steps[name] = Math.round(now - last); last = now; },
    total: () => Math.round(performance.now() - start),
  };
}

/* A printer that never answers must not hang the till: Bluetooth/USB/LAN sends give up after 8 s. */
const SEND_LIMIT_MS = 8000;

/** Send a rendered model to a printer. */
async function deliver(printer: PrinterConfig, model: ReceiptModel, reference: string, kind: PrintDocKind, clock = stopwatch()): Promise<PrintOutcome> {
  const rendered = await renderReceipt(model, printer.paperWidth, printer.dataSaver && printer.connection === 'cloud' && printer.mode === 'auto' ? 'text' : printer.mode);
  clock.mark('render');
  const copies = Math.max(1, Math.min(5, printer.copies || 1));
  try {
    if (printer.connection === 'preview') {
      const previewUrl = (rendered.canvas ?? (await renderReceipt(model, printer.paperWidth, 'image')).canvas)!.toDataURL('image/png');
      clock.mark('send');
      return { ok: true, printer, bytes: rendered.bytes.length, previewUrl, ms: clock.total(), steps: clock.steps };
    }
    if (printer.connection === 'usb') {
      for (let i = 0; i < copies; i++) await withTimeout(sendUsb(printer, rendered.bytes), isNativeApp() ? 70_000 : SEND_LIMIT_MS, printer.name);
      clock.mark('send');
    } else if (printer.connection === 'bluetooth') {
      for (let i = 0; i < copies; i++) await withTimeout(sendBluetooth(printer, rendered.bytes), SEND_LIMIT_MS, printer.name);
      clock.mark('send');
    } else if (printer.connection === 'network') {
      for (let i = 0; i < copies; i++) await withTimeout(sendNetwork(printer, rendered.bytes), SEND_LIMIT_MS, printer.name);
      clock.mark('send');
    } else if (printer.connection === 'cloud') {
      const job: PrintJob = {
        id: nextId('pjb'), printerId: printer.id, printerName: printer.name, document: kind, reference,
        bytes: rendered.bytes.length * copies, status: 'queued', createdAt: timestamp(),
      };
      if (!USE_MOCKS) {
        await api.post('/api/print-jobs', { printerId: printer.id, document: kind, reference, copies, payloadBase64: toBase64(rendered.bytes) });
      } else {
        jobs = [job, ...jobs].slice(0, 100);
        /* Demo: the printer picks the job up on its next poll. */
        setTimeout(() => {
          jobs = jobs.map((j) => (j.id === job.id ? { ...j, status: 'printed', printedAt: timestamp() } : j));
          schedulePersist();
        }, 2500);
      }
      clock.mark('queue');
      touch(printer.id);
      return { ok: true, printer, bytes: job.bytes, jobId: job.id, ms: clock.total(), steps: clock.steps };
    }
    touch(printer.id);
    return { ok: true, printer, bytes: rendered.bytes.length * copies, ms: clock.total(), steps: clock.steps };
  } catch (error) {
    clock.mark('send');
    const code = error instanceof PrintError ? error.code : 'FAILED';
    const message = error instanceof Error ? error.message : String(error);
    printers = printers.map((p) => (p.id === printer.id ? { ...p, lastError: message } : p));
    schedulePersist();
    return { ok: false, printer, bytes: rendered.bytes.length, error: message, errorCode: code, ms: clock.total(), steps: clock.steps };
  }
}

function touch(id: string) {
  printers = printers.map((p) => (p.id === id ? { ...p, lastUsedAt: timestamp(), lastError: undefined } : p));
  schedulePersist();
}

async function printSaleNow(input: PrintSaleInput, clock = stopwatch()): Promise<PrintOutcome> {
  const branchId = input.sale.branchId;
  const list = forBranch(branchId);
  const chosen =
    (input.printerId ? list.find((p) => p.id === input.printerId) : undefined) ??
    list.find((p) => p.status === 'active' && p.defaultFor.includes(input.kind)) ??
    null;
  /* In the Nazad POS app the till has a printer of its own (the SUNMI's, or the phone's print service): a receipt set
     to "Screen preview" prints there instead of only showing on screen. */
  const printer = IN_APP && chosen?.connection === 'preview'
    ? list.find((p) => p.status === 'active' && p.connection === 'system') ?? chosen
    : chosen;
  if (!printer) return { ok: false, printer: null, bytes: 0, error: 'No printer is set for this document.', errorCode: 'NO_PRINTER', ms: clock.total(), steps: clock.steps };

  /* Saved details, not a server round trip: the print starts at once even on a slow or dropped connection. */
  const company = await companyService.cached();
  const qrSizePx = await receiptQrSize(printer.qrSizePx);
  clock.mark('lookup');

  /* A4 and the device dialog use the HTML layouts. */
  if (input.kind === 'a4' || printer.connection === 'system') {
    const html = await renderDocument(input.kind === 'a4' ? 'a4' : input.kind, {
      sale: input.sale, company, branchName: input.branchName, customer: input.customer ?? null, language: input.language, copies: printer.copies,
      qrSizePx, paperWidth: printer.paperWidth,
    });
    clock.mark('render');
    try {
      const app = await printHtml(html, printer.copies);
      clock.mark(isNativeApp() ? 'app' : 'dialog');
      /* The app says how long each of its steps took (printer check, drawing, printing). */
      if (app && typeof app === 'object') for (const [k, v] of Object.entries(app)) if (typeof v === 'number' && k !== 'ms') clock.steps[`app.${k}`] = v;
    } catch (error) {
      clock.mark(isNativeApp() ? 'app' : 'dialog');
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, printer, bytes: html.length, error: message === 'app_timeout' ? 'The app did not answer within 2 minutes.' : message,
        errorCode: message === 'print_cancelled' ? 'CANCELLED' : message === 'app_timeout' ? 'TIMEOUT' : 'FAILED', ms: clock.total(), steps: clock.steps };
    }
    touch(printer.id);
    return { ok: true, printer, bytes: html.length, ms: clock.total(), steps: clock.steps };
  }

  const model = buildReceiptModel({
    sale: input.sale, company, branchName: input.branchName, language: input.language,
    kind: input.kind, dataSaver: printer.dataSaver, qrSizePx,
  });
  return deliver(printer, model, input.sale.invoiceNumber, input.kind, clock);
}

function via(printer: PrinterConfig | null): string | null {
  if (!printer) return null;
  if (printer.connection === 'system' && isNativeApp()) return 'app';
  return printer.connection;
}

let usbSetup: Promise<PrinterConfig | null> | null = null;

/* ──────────────────────────────────────────────── cash drawer ── */

export interface DrawerOutcome { ok: boolean; ms: number; via: string | null; printer: string | null; error?: string; errorCode?: string }

/**
 * Open the cash drawer: on a SUNMI till through the app (its built-in drawer port), otherwise through the printer the
 * drawer is plugged into (Settings → Printers → "A cash drawer is plugged into this printer"), with the ESC/POS
 * drawer command. Never throws; always logged (Ayn → Order & print speed shows each opening, red when it failed).
 */
async function openDrawerNow(branchId: string | null, clock = stopwatch()): Promise<DrawerOutcome> {
  try {
    /* The printer the drawer is plugged into first (USB, Bluetooth, LAN); else a SUNMI till's own drawer port. */
    const printer = forBranch(branchId).find((p) => p.status === 'active' && p.opensDrawer && ['usb', 'bluetooth', 'network'].includes(p.connection));
    if (!printer && isNativeApp()) {
      const dev = await appDeviceInfo();
      if (dev?.sunmi) {
        const answer = await askApp<{ ms?: number } | null>('openDrawer', {}, 5000);
        clock.mark('app');
        if (answer?.ms != null) clock.steps['app.drawer'] = answer.ms;
        return { ok: true, ms: clock.total(), via: 'app-sunmi', printer: dev.model ?? 'SUNMI' };
      }
    }
    if (!printer) return { ok: false, ms: clock.total(), via: null, printer: null, error: 'No printer has a cash drawer: Settings → Printers → "A cash drawer is plugged into this printer".', errorCode: 'NO_DRAWER' };
    const send = printer.connection === 'usb' ? sendUsb : printer.connection === 'bluetooth' ? sendBluetooth : sendNetwork;
    /* 70 s in the app: the first time Android asks the cashier to allow the USB printer. */
    await withTimeout(send(printer, DRAWER_KICK), printer.connection === 'usb' && isNativeApp() ? 70_000 : 5000, printer.name);
    clock.mark('send');
    return { ok: true, ms: clock.total(), via: printer.connection === 'usb' && isNativeApp() ? 'app-usb' : printer.connection, printer: printer.name };
  } catch (error) {
    clock.mark('failed');
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, ms: clock.total(), via: isNativeApp() ? 'app-sunmi' : null, printer: null, error: message === 'app_timeout' ? 'The app did not answer.' : message,
      errorCode: error instanceof PrintError ? error.code : message === 'app_timeout' ? 'TIMEOUT' : 'FAILED' };
  }
}

export const printerService = {
  async list(branchId: string | null): Promise<PrinterConfig[]> {
    if (!USE_MOCKS) return api.get('/api/printers', { query: { branchId: branchId ?? undefined } });
    await delay(60);
    return clone(forBranch(branchId));
  },

  /** The default printer for a document at a branch, if one is set. */
  async defaultFor(kind: PrintDocKind, branchId: string | null): Promise<PrinterConfig | null> {
    const list = await printerService.list(branchId);
    return list.find((p) => p.status === 'active' && p.defaultFor.includes(kind)) ?? null;
  },

  async save(printer: Omit<PrinterConfig, 'id'> & { id?: string }): Promise<PrinterConfig> {
    if (!printer.name.trim()) throw new Error('Give the printer a name.');
    if (printer.documents.length === 0) throw new Error('Pick at least one document this printer prints.');
    if (!USE_MOCKS) return api.put('/api/printers', printer);
    await delay(120);
    const saved: PrinterConfig = { ...clone(printer), id: printer.id ?? nextId('prn'), defaultFor: printer.defaultFor.filter((k) => printer.documents.includes(k)) };
    /* One default per document per branch. */
    printers = printers.map((p) =>
      p.id !== saved.id && p.branchId === saved.branchId ? { ...p, defaultFor: p.defaultFor.filter((k) => !saved.defaultFor.includes(k)) } : p,
    );
    printers = printers.some((p) => p.id === saved.id) ? printers.map((p) => (p.id === saved.id ? saved : p)) : [...printers, saved];
    return clone(saved);
  },

  async setDefault(printerId: string, kind: PrintDocKind): Promise<void> {
    await delay(60);
    const target = printers.find((p) => p.id === printerId);
    if (!target) return;
    printers = printers.map((p) => {
      if (p.branchId !== target.branchId) return p;
      if (p.id === printerId) return { ...p, defaultFor: [...new Set([...p.defaultFor, kind])], documents: [...new Set([...p.documents, kind])] };
      return { ...p, defaultFor: p.defaultFor.filter((k) => k !== kind) };
    });
  },

  async remove(id: string): Promise<void> {
    await delay(80);
    printers = printers.filter((p) => p.id !== id);
  },

  async jobs(): Promise<PrintJob[]> {
    await delay(40);
    return clone(jobs);
  },

  /**
   * Print an order on a printer (or the document's default). Never throws: a problem comes back as ok = false with a
   * plain reason. Every print — done or failed — is recorded with how long each step took (Ayn → Order & print speed).
   */
  async printSale(input: PrintSaleInput): Promise<PrintOutcome> {
    const clock = stopwatch();
    let outcome: PrintOutcome;
    if (input.saveMs != null) clock.steps.save = Math.round(input.saveMs);
    try {
      outcome = await printSaleNow(input, clock);
    } catch (error) {
      outcome = { ok: false, printer: null, bytes: 0, error: error instanceof Error ? error.message : String(error), errorCode: 'FAILED', ms: clock.total(), steps: clock.steps };
    }
    const invoiceNo = input.sale?.invoiceNumber ?? '';
    logActivity('print', outcome.ok ? `Printed ${input.kind} ${invoiceNo}` : `Print failed: ${input.kind} ${invoiceNo}`,
      { ok: outcome.ok, ms: outcome.ms, detail: outcome.error ?? Object.entries(outcome.steps ?? {}).map(([k, v]) => `${k} ${v} ms`).join(' · ') });
    /* Recorded on the server for the order timeline and Ayn. */
    if (SERVER_CORE) orderTimelineApi.logPrint(invoiceNo, input.kind, outcome.printer?.name, {
      ok: outcome.ok, ms: outcome.ms ?? 0, steps: outcome.steps, error: outcome.error ?? null, errorCode: outcome.errorCode ?? null,
      via: via(outcome.printer), deviceId: deviceId(), source: isNativeApp() ? 'app' : 'web',
    });
    return outcome;
  },

  /**
   * Open the cash drawer, for an order (cash paid) or on its own ("no sale", with a reason). Recorded either way.
   */
  async openDrawer(input: { branchId: string | null; invoiceNo?: string | null; reason?: string | null }): Promise<DrawerOutcome> {
    const outcome = await openDrawerNow(input.branchId);
    logActivity('drawer', outcome.ok ? 'Cash drawer opened' : 'Cash drawer did not open', { ok: outcome.ok, ms: outcome.ms, detail: outcome.error ?? outcome.via ?? undefined });
    if (SERVER_CORE) orderTimelineApi.logDrawer(input.invoiceNo ?? null, outcome.printer, {
      ok: outcome.ok, ms: outcome.ms, error: outcome.error ?? null, errorCode: outcome.errorCode ?? null, via: outcome.via,
      reason: input.reason ?? null, deviceId: deviceId(), source: isNativeApp() ? 'app' : 'web',
    });
    return outcome;
  },

  /**
   * In the app: a USB receipt printer plugged into this till is set up by itself — receipts and the cash drawer go
   * to it, no settings to fill in. Runs when the till opens; does nothing when that printer is already saved.
   * Answers the printer it added, if any.
   */
  autoSetupUsb(branchId: string | null): Promise<PrinterConfig | null> {
    /* One at a time: the till can ask twice as it opens, which must not add the printer twice. */
    usbSetup ??= printerService.autoSetupUsbNow(branchId).finally(() => { usbSetup = null; });
    return usbSetup;
  },

  /** @internal autoSetupUsb's work. */
  async autoSetupUsbNow(branchId: string | null): Promise<PrinterConfig | null> {
    if (!isNativeApp()) return null;
    const found = (await appUsbDevices()).find((d) => d.printer);
    if (!found) return null;
    const mine = forBranch(branchId);
    if (mine.some((p) => p.connection === 'usb' && p.usbVendorId === found.vendorId && p.usbProductId === found.productId)) return null;
    /* It takes the receipt unless a real printer (not the screen preview / print dialog) already has it. */
    const receiptTaken = mine.some((p) => p.status === 'active' && p.defaultFor?.includes('receipt') && !['preview', 'system'].includes(p.connection));
    const name = [found.manufacturer, found.name].filter(Boolean).join(' ') || 'USB printer';
    const saved = await printerService.save({
      name: `${name} (USB)`, branchId, connection: 'usb', paperWidth: 80, mode: 'auto', dataSaver: false, copies: 1,
      documents: ['receipt', 'kitchen'], defaultFor: receiptTaken ? [] : ['receipt'], status: 'active',
      usbVendorId: found.vendorId, usbProductId: found.productId, usbName: name, opensDrawer: true,
    } as Omit<PrinterConfig, 'id'>);
    logActivity('print', `USB printer set up by itself: ${name}`, { ok: true });
    return saved;
  },

  /** Is there a drawer this till can open? (SUNMI app, or a printer marked with a drawer.) */
  async canOpenDrawer(branchId: string | null): Promise<boolean> {
    if (isNativeApp() && (await appDeviceInfo())?.sunmi) return true;
    return forBranch(branchId).some((p) => p.status === 'active' && p.opensDrawer && ['usb', 'bluetooth', 'network'].includes(p.connection));
  },

  /** Warm up before the first sale: business details and QR size, so the first receipt does not wait either. */
  warm(): void {
    void companyService.cached().catch(() => undefined);
    void receiptQrSize(null).catch(() => undefined);
    if (isNativeApp()) void appDeviceInfo();
  },

  /** Settings → Printers → "Test drawer". */
  async testDrawer(printer: PrinterConfig): Promise<DrawerOutcome> {
    const clock = stopwatch();
    try {
      const send = printer.connection === 'usb' ? sendUsb : printer.connection === 'bluetooth' ? sendBluetooth : sendNetwork;
      await withTimeout(send(printer, DRAWER_KICK), 5000, printer.name);
      return { ok: true, ms: clock.total(), via: printer.connection, printer: printer.name };
    } catch (error) {
      return { ok: false, ms: clock.total(), via: printer.connection, printer: printer.name, error: error instanceof Error ? error.message : String(error) };
    }
  },

  async testPrint(printer: PrinterConfig, language: 'ar' | 'en'): Promise<PrintOutcome> {
    if (printer.connection === 'system') {
      await printHtml(`<!doctype html><html><body style="font-family:sans-serif;text-align:center"><h2>TEST PRINT</h2><p>${printer.name}</p></body></html>`);
      return { ok: true, printer, bytes: 0 };
    }
    return deliver(printer, testModel(printer.name, printer.paperWidth, language, await receiptQrSize(printer.qrSizePx)), 'TEST', 'receipt');
  },
};
