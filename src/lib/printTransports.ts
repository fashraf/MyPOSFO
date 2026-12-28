import { appDeviceInfo, askApp, isNativeApp } from '@/lib/nativeApp';
import type { PrinterConfig } from '@/types/printers';
import { toHex } from './escpos';

/**
 * Getting bytes to a printer.
 *
 * Bluetooth uses Web Bluetooth (Chrome / Edge on Android, ChromeOS, Windows,
 * macOS; Bluefy on iOS). Most cheap 58/80 mm thermal printers expose a BLE
 * "serial" service that takes raw ESC/POS. Classic-only (SPP) printers need the
 * native wrapper — see the gaps document.
 */

/* Services that common BLE thermal printers expose (Xprinter, Rongta, Goojprt,
   MUNBYN, Sunmi cloud printers, Epson TM-P mobile, Star SM-L). */
const PRINTER_SERVICES = [
  '000018f0-0000-1000-8000-00805f9b34fb',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  '0000ff00-0000-1000-8000-00805f9b34fb',
  '0000fee7-0000-1000-8000-00805f9b34fb',
  '0000ae30-0000-1000-8000-00805f9b34fb',
];

/* Minimal Web Bluetooth typing — the DOM lib does not ship it. */
interface BtCharacteristic {
  properties: { write: boolean; writeWithoutResponse: boolean };
  writeValue(data: BufferSource): Promise<void>;
  writeValueWithoutResponse?(data: BufferSource): Promise<void>;
}
interface BtService {
  getCharacteristics(): Promise<BtCharacteristic[]>;
}
interface BtServer {
  connected: boolean;
  getPrimaryService(uuid: string): Promise<BtService>;
}
interface BtDevice {
  id: string;
  name?: string;
  gatt?: { connect(): Promise<BtServer>; connected: boolean };
}
interface BtApi {
  requestDevice(options: unknown): Promise<BtDevice>;
  getDevices?(): Promise<BtDevice[]>;
}

export class PrintError extends Error {
  constructor(public code: 'NEED_PAIRING' | 'BLUETOOTH_UNSUPPORTED' | 'USB_UNSUPPORTED' | 'NETWORK_UNREACHABLE' | 'MIXED_CONTENT' | 'TIMEOUT' | 'FAILED', message: string) {
    super(message);
  }
}

function bluetooth(): BtApi | null {
  return (navigator as unknown as { bluetooth?: BtApi }).bluetooth ?? null;
}

export function bluetoothSupported(): boolean {
  return !!bluetooth();
}

const known = new Map<string, BtDevice>();
const writers = new Map<string, BtCharacteristic>();

/** Ask the user to pick a printer. Must be called from a tap. */
export async function pairBluetooth(): Promise<{ id: string; name: string }> {
  const bt = bluetooth();
  if (!bt) throw new PrintError('BLUETOOTH_UNSUPPORTED', 'This browser cannot use Bluetooth. Use Chrome on Android, or the system print option.');
  const device = await bt.requestDevice({ acceptAllDevices: true, optionalServices: PRINTER_SERVICES });
  known.set(device.id, device);
  return { id: device.id, name: device.name ?? 'Bluetooth printer' };
}

async function findWriter(device: BtDevice): Promise<BtCharacteristic> {
  const cached = writers.get(device.id);
  if (cached && device.gatt?.connected) return cached;
  const server = await device.gatt!.connect();
  for (const uuid of PRINTER_SERVICES) {
    try {
      const service = await server.getPrimaryService(uuid);
      const chars = await service.getCharacteristics();
      const writable = chars.find((c) => c.properties.writeWithoutResponse || c.properties.write);
      if (writable) {
        writers.set(device.id, writable);
        return writable;
      }
    } catch {
      /* not this service */
    }
  }
  throw new PrintError('FAILED', 'Connected, but this printer does not accept data over Bluetooth LE.');
}

async function deviceFor(printer: PrinterConfig): Promise<BtDevice> {
  const bt = bluetooth();
  if (!bt) throw new PrintError('BLUETOOTH_UNSUPPORTED', 'This browser cannot use Bluetooth.');
  const id = printer.bluetoothId ?? '';
  let device = known.get(id);
  if (!device && bt.getDevices) {
    device = (await bt.getDevices()).find((d) => d.id === id);
    if (device) known.set(id, device);
  }
  if (!device) throw new PrintError('NEED_PAIRING', `Tap "Connect" to pair ${printer.bluetoothName ?? printer.name} with this device.`);
  return device;
}

export async function sendBluetooth(printer: PrinterConfig, bytes: Uint8Array): Promise<void> {
  const device = await deviceFor(printer);
  const writer = await findWriter(device);
  const size = Math.max(20, Math.min(512, printer.chunkSize ?? 180));
  for (let i = 0; i < bytes.length; i += size) {
    const chunk = bytes.slice(i, i + size);
    if (writer.properties.writeWithoutResponse && writer.writeValueWithoutResponse) await writer.writeValueWithoutResponse(chunk);
    else await writer.writeValue(chunk);
    /* Give small printer buffers time to drain. */
    if (writer.properties.writeWithoutResponse) await new Promise((r) => setTimeout(r, 12));
  }
}

/** Epson ePOS-Print over HTTP(S), raw ESC/POS in a <command> element. */
export async function sendNetwork(printer: PrinterConfig, bytes: Uint8Array): Promise<void> {
  const secure = location.protocol === 'https:';
  if (printer.protocol === 'raw_http') {
    if (!printer.url) throw new PrintError('FAILED', 'Set the print bridge URL.');
    if (secure && printer.url.startsWith('http:')) throw new PrintError('MIXED_CONTENT', 'This page is secure (https) and the printer is not. Use cloud printing, or a printer with https.');
    await post(printer.url, bytes, 'application/octet-stream');
    return;
  }
  if (!printer.host) throw new PrintError('FAILED', 'Set the printer IP address.');
  const scheme = secure ? 'https' : 'http';
  const port = printer.port ? `:${printer.port}` : '';
  const url = `${scheme}://${printer.host}${port}/cgi-bin/epos/service.cgi?devid=local_printer&timeout=10000`;
  const body =
    '<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>' +
    `<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print"><command>${toHex(bytes)}</command></epos-print>` +
    '</s:Body></s:Envelope>';
  await post(url, body, 'text/xml; charset=utf-8');
}

async function post(url: string, body: BodyInit, type: string) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, { method: 'POST', body, headers: { 'Content-Type': type }, signal: controller.signal });
    if (!res.ok) throw new PrintError('FAILED', `The printer answered ${res.status}.`);
  } catch (error) {
    if (error instanceof PrintError) throw error;
    throw new PrintError('NETWORK_UNREACHABLE', 'Could not reach the printer. Is this device on the same Wi-Fi? On mobile data, use cloud printing.');
  } finally {
    clearTimeout(timer);
  }
}

/* ──────────────────────────────────────────────────── USB ──
   A USB thermal printer, and the cash drawer plugged into it. Receipts go as ESC/POS bytes, no print dialog, no
   driver, no other app: in the Nazad POS app (2.3.6+) through the app's own USB code (UsbPrinter.kt), in Chrome or
   Edge through WebUSB. Field test 2026-12-28 (iMin Swan 1 + ProPOS PP9000 + Marvel drawer): the app could not reach
   USB at all, and Chrome stopped at "Unable to claim interface" — both fixed here. */

interface UsbEndpoint { endpointNumber: number; direction: 'in' | 'out'; type: string }
interface UsbAlternate { alternateSetting: number; interfaceClass: number; endpoints: UsbEndpoint[] }
interface UsbInterface { interfaceNumber: number; claimed: boolean; alternate: UsbAlternate; alternates: UsbAlternate[] }
interface UsbDevice {
  vendorId: number; productId: number; productName?: string; manufacturerName?: string; opened: boolean;
  configuration: { interfaces: UsbInterface[] } | null;
  open(): Promise<void>; close(): Promise<void>; selectConfiguration(n: number): Promise<void>; claimInterface(n: number): Promise<void>;
  releaseInterface(n: number): Promise<void>; selectAlternateInterface(n: number, alt: number): Promise<void>;
  transferOut(endpoint: number, data: BufferSource): Promise<{ status: string }>;
}
interface UsbApi { requestDevice(o: unknown): Promise<UsbDevice>; getDevices(): Promise<UsbDevice[]> }

/** A USB device the app can print to. */
export interface AppUsbDevice { vendorId: number; productId: number; name: string; manufacturer?: string | null; printer: boolean; permission: boolean }

function usb(): UsbApi | null {
  return (navigator as unknown as { usb?: UsbApi }).usb ?? null;
}

/** USB printing is possible here: the app (it asks Android) or a browser with WebUSB. */
export function usbSupported(): boolean {
  return isNativeApp() || !!usb();
}

/** USB devices the app sees that take print data, receipt printers first. Empty outside the app or on an old app. */
export async function appUsbDevices(): Promise<AppUsbDevice[]> {
  if (!isNativeApp()) return [];
  const dev = await appDeviceInfo();
  if (!dev?.usb) return [];
  try {
    const r = await askApp<{ devices?: AppUsbDevice[] }>('usbDevices', {}, 10_000);
    return [...(r?.devices ?? [])].sort((a, b) => Number(b.printer) - Number(a.printer));
  } catch {
    return [];
  }
}

function base64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Ask the user to pick the USB printer. Must be called from a tap. In the app: the printer plugged in (no picker). */
export async function pairUsb(): Promise<{ vendorId: number; productId: number; name: string }> {
  if (isNativeApp()) {
    const dev = await appDeviceInfo();
    if (!dev?.usb) throw new PrintError('USB_UNSUPPORTED', 'This version of the Nazad POS app cannot reach USB printers. Install the newest app.');
    const found = await appUsbDevices();
    const pick = found[0];
    if (!pick) throw new PrintError('NEED_PAIRING', 'No USB printer found. Plug the printer in, switch it on, and tap Connect again.');
    return { vendorId: pick.vendorId, productId: pick.productId, name: [pick.manufacturer, pick.name].filter(Boolean).join(' ') || 'USB printer' };
  }
  const api = usb();
  if (!api) throw new PrintError('USB_UNSUPPORTED', 'This browser cannot reach USB printers. Use Chrome or Edge on a computer, or the Nazad POS app on Android.');
  /* Class 7 = printer; many cheap thermal printers report "vendor specific" (255), so both are offered. */
  const device = await api.requestDevice({ filters: [{ classCode: 7 }, { classCode: 255 }] }).catch(() => api.requestDevice({ filters: [] }));
  return { vendorId: device.vendorId, productId: device.productId, name: device.productName ?? device.manufacturerName ?? 'USB printer' };
}

const usbOut = new Map<string, { device: UsbDevice; endpoint: number }>();

/**
 * Open the printer and claim an interface with a bulk OUT endpoint. Every interface (and alternate setting) is tried,
 * printer class first: when one is held by the system or another app ("Unable to claim interface"), the next is used.
 */
async function usbWriter(printer: PrinterConfig): Promise<{ device: UsbDevice; endpoint: number }> {
  const api = usb();
  if (!api) throw new PrintError('USB_UNSUPPORTED', 'This browser cannot reach USB printers. Use Chrome or Edge.');
  const key = `${printer.usbVendorId}:${printer.usbProductId}`;
  const cached = usbOut.get(key);
  if (cached?.device.opened) return cached;
  const device = (await api.getDevices()).find((d) => d.vendorId === printer.usbVendorId && d.productId === printer.usbProductId);
  if (!device) throw new PrintError('NEED_PAIRING', `${printer.usbName ?? printer.name} is not connected to this computer, or not allowed yet: tap "Connect" in Settings → Printers.`);
  if (!device.opened) await device.open();
  if (!device.configuration) await device.selectConfiguration(1);
  const interfaces = [...(device.configuration?.interfaces ?? [])]
    .sort((a, b) => Number(b.alternate?.interfaceClass === 7) - Number(a.alternate?.interfaceClass === 7));
  let lastError: unknown = null;
  for (const itf of interfaces) {
    for (const alt of itf.alternates?.length ? itf.alternates : [itf.alternate]) {
      const out = alt.endpoints.find((e) => e.direction === 'out' && e.type === 'bulk');
      if (!out) continue;
      try {
        if (!itf.claimed) await device.claimInterface(itf.interfaceNumber);
        if (itf.alternates?.length > 1) await device.selectAlternateInterface(itf.interfaceNumber, alt.alternateSetting).catch(() => undefined);
        const writer = { device, endpoint: out.endpointNumber };
        usbOut.set(key, writer);
        return writer;
      } catch (error) {
        lastError = error;
      }
    }
  }
  if (lastError) {
    await device.close().catch(() => undefined);
    throw new PrintError('FAILED', /claim/i.test(String(lastError))
      ? 'The printer is held by another app or Android\'s print service, so the browser cannot use it. On Android use the Nazad POS app (it prints to USB directly); on a computer close other print apps.'
      : `USB printer: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
  }
  throw new PrintError('FAILED', 'This USB device does not take print data. Is it the printer?');
}

export async function sendUsb(printer: PrinterConfig, bytes: Uint8Array): Promise<void> {
  if (printer.usbVendorId == null || printer.usbProductId == null) throw new PrintError('NEED_PAIRING', `${printer.name}: tap "Connect" in Settings → Printers.`);
  /* In the app: the app's own USB code. */
  if (isNativeApp()) {
    const dev = await appDeviceInfo();
    if (!dev?.usb) throw new PrintError('USB_UNSUPPORTED', 'This version of the Nazad POS app cannot reach USB printers. Install the newest app.');
    try {
      await askApp('usbWrite', { vendorId: printer.usbVendorId, productId: printer.usbProductId, base64: base64(bytes), timeoutMs: 5000 }, 70_000);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new PrintError(/not connected|disconnected/i.test(message) ? 'NEED_PAIRING' : 'FAILED', message === 'app_timeout' ? 'The app did not answer.' : message);
    }
  }
  try {
    const { device, endpoint } = await usbWriter(printer);
    for (let i = 0; i < bytes.length; i += 16384) {
      const r = await device.transferOut(endpoint, bytes.slice(i, i + 16384));
      if (r.status !== 'ok') throw new PrintError('FAILED', `The USB printer did not take the data (${r.status}).`);
    }
  } catch (error) {
    usbOut.delete(`${printer.usbVendorId}:${printer.usbProductId}`);   // unplugged or reset: find it again next time
    if (error instanceof PrintError) throw error;
    throw new PrintError('FAILED', `USB printer: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Fails a send that takes longer than `ms` (a printer that never answers must not hang the till). */
export function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new PrintError('TIMEOUT', `${what} did not answer within ${Math.round(ms / 1000)} s.`)), ms);
    work.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}
