import { api } from '@/services/apiClient';

export type TimelineKind =
  | 'placed' | 'print_receipt' | 'print_kitchen' | 'print_a4' | 'print_other'
  | 'kitchen_sent' | 'kitchen_started' | 'kitchen_ready' | 'collected' | 'kitchen_cancelled' | 'cancelled' | 'edited' | 'drawer_open';

export interface TimelineStep {
  kind: TimelineKind;
  atUtc: string;
  detail: string | null;
  actor: string | null;
  secondsFromPrevious: number | null;
  /** R2-08: the device action did not happen (drawer did not open, receipt did not print). */
  failed?: boolean;
}

export interface OrderTimeline {
  invoiceNo: string;
  orderNo: number | null;
  totalH: number;
  status: string;
  kitchenStatus: string | null;
  steps: TimelineStep[];
  totalSeconds: number;
}

/** How a print or drawer opening went, step by step, for Ayn → Order & print speed. */
export interface DeviceReport {
  ok: boolean;
  /** From the moment it was asked for until the device answered. */
  ms: number;
  /** Each step in ms, e.g. { lookup: 3, render: 41, send: 380, printer: 210 }. */
  steps?: Record<string, number>;
  /** Why it failed, in words (paper out, not connected…), and a short code. */
  error?: string | null;
  errorCode?: string | null;
  /** usb, bluetooth, network, cloud, system, app-sunmi… */
  via?: string | null;
  /** Why the drawer was opened without a sale. */
  reason?: string | null;
  /** This till (device id) and whether it is the app or a browser. */
  deviceId?: string | null;
  source?: 'app' | 'web';
}

export const orderTimelineApi = {
  get: (invoiceNo: string) => api.get<OrderTimeline>(`/api/orders/${encodeURIComponent(invoiceNo)}/timeline`),
  /** Fire and forget: a print that worked is recorded; a failure to record never bothers the cashier. */
  logPrint(invoiceNo: string, kind: string, printer?: string | null, report?: DeviceReport): void {
    if (!/^\d+$/.test(invoiceNo)) return;
    const mapped = kind === 'receipt' || kind === 'kitchen' || kind === 'a4' ? `print_${kind}` : 'print_other';
    void api.post(`/api/orders/${invoiceNo}/events`, { kind: mapped, detail: printer ?? null, ...report }).catch(() => undefined);
  },
  /** The cash drawer opened (or did not): with the order when there is one, else as a "no sale" opening. */
  logDrawer(invoiceNo: string | null, printer: string | null, report: DeviceReport): void {
    const body = { kind: 'drawer_open', detail: printer, ...report };
    const path = invoiceNo && /^\d+$/.test(invoiceNo) ? `/api/orders/${invoiceNo}/events` : '/api/orders/device-events';
    void api.post(path, body).catch(() => undefined);
  },
};
