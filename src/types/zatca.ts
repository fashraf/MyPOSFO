import type { ID } from './common';

/**
 * ZATCA Phase 2 (Fatoora) e-invoice metadata attached to every sale.
 *
 * A simplified tax invoice (B2C) is generated and stamped on the device, shown
 * to the customer as a QR, and reported to ZATCA within 24 hours. The fields
 * below are what an auditor asks for: the invoice's identity (UUID), its place
 * in the device's sequence (ICV), and the hash chain that proves no invoice was
 * removed or edited after the fact (each invoice carries its predecessor's hash).
 */

export type ZatcaReportingStatus =
  | 'reported' | 'pending' | 'warning' | 'rejected'
  /* From the server (phase 2): */
  | 'queued' | 'sending' | 'retrying' | 'cleared' | 'blocked' | 'unsigned' | 'not_connected';

export interface ZatcaInvoiceMeta {
  /** RFC 4122 v4, unique per invoice. */
  uuid: string;
  /** Invoice Counter Value — monotonic per device/EGS unit, never reset. */
  icv: number;
  /** Base64 SHA-256 of this invoice's canonical content. */
  invoiceHash: string;
  /** Hash of the previous invoice from the same EGS unit (PIH). */
  previousInvoiceHash: string;
  /** Base64 TLV payload rendered as the receipt QR code. */
  qrBase64: string;
  /** Simplified tax invoice (B2C, reported) or standard (B2B, cleared). */
  invoiceType: 'simplified' | 'standard';
  /** Which EGS unit (device) stamped it (older documents). */
  egsUnitId?: string;
  reportingStatus: ZatcaReportingStatus;
  reportedAt: string | null;
  /** Validation messages returned by the reporting API, if any. */
  messages: string[];
  /** 2 = signed by the branch's ZATCA device; 1 = the simple QR (branch not connected yet). */
  phase?: 1 | 2;
  /** The ZATCA document on the server (for "ZATCA Detail"). */
  documentId?: number | null;
  /** A cancelled invoice: the credit note ZATCA got for it. */
  cancelNoteNo?: number;
  cancelNoteQr?: string;
}

export interface ZatcaLogEntry {
  saleId: ID;
  invoiceNumber: string;
  branchId: ID | null;
  totalH: number;
  taxH: number;
  issuedAt: string;
  zatca: ZatcaInvoiceMeta;
}

/* -------------------------------------------------------------------------- */
/* Phase 2 on the server: per-branch devices, documents and the ZATCA log      */
/* -------------------------------------------------------------------------- */

export type ZatcaState = 'opted_out' | 'not_started' | 'in_progress' | 'live' | 'attention';
export type ZatcaEnvironment = 'sandbox' | 'simulation' | 'production';
export type ZatcaInvoiceTypes = '0100' | '1100' | '1000';
export type ZatcaUnitStep = 'details' | 'compliance' | 'checks' | 'live';
export type ZatcaDocStatus = 'unsigned' | 'queued' | 'sending' | 'retrying' | 'reported' | 'cleared' | 'warning' | 'rejected' | 'blocked';
/** Whose side a problem is on: ours (data or setup here), ZATCA's system, the internet, or the certificate. */
export type ZatcaSide = 'ours' | 'zatca' | 'network' | 'setup';

export interface ZatcaStatusSummary {
  state: ZatcaState;
  optedOut: boolean;
  branchesTotal: number;
  branchesLive: number;
  environments: ZatcaEnvironment[];
  pending: number;
  unsigned: number;
  rejected: number;
  blocked: number;
  warnings: number;
  reported: number;
  failedSteps: number;
  expiringCertificates: number;
  oldestPendingHours: number | null;
}

export interface ZatcaProfile {
  sellerNameAr: string;
  sellerNameEn: string;
  vatNumber: string;
  crNumber: string;
  industry: string;
  zeroReasonCode: string;
  zeroReason: string;
}

export interface ZatcaUnitDetails {
  branchName: string;
  street: string;
  buildingNumber: string;
  additionalNumber: string;
  district: string;
  city: string;
  postalCode: string;
  deviceName: string;
  deviceSerial?: string;
}

export interface ZatcaCheck {
  name: string;
  labelEn: string;
  labelAr: string;
  ok: boolean;
  warning?: boolean;
  messageEn: string;
  messageAr: string;
  logId?: number;
}

export interface ZatcaUnit {
  environment: ZatcaEnvironment;
  invoiceTypes: ZatcaInvoiceTypes;
  details: ZatcaUnitDetails;
  step: ZatcaUnitStep;
  failedStep: string | null;
  lastErrorEn: string | null;
  lastErrorAr: string | null;
  certExpiresAtUtc: string | null;
  liveSinceUtc: string | null;
  icv: number;
  checks: ZatcaCheck[] | null;
  updatedAtUtc: string | null;
  updatedBy: string | null;
  hasCompliance: boolean;
  hasProduction: boolean;
  steps: { details: boolean; certificate: boolean; checks: boolean; live: boolean };
}

export interface ZatcaBranch {
  branchId: string;
  code: string | null;
  nameEn: string | null;
  nameAr: string | null;
  isActive: boolean;
  unit: ZatcaUnit | null;
  suggested: ZatcaUnitDetails | null;
  counts: Partial<Record<ZatcaDocStatus, number>>;
  lastAnsweredAtUtc: string | null;
}

export interface ZatcaOverview {
  profile: ZatcaProfile;
  profileSaved: boolean;
  optedOut: boolean;
  profileErrors: Record<string, { en: string; ar: string }>;
  environments: ZatcaEnvironment[];
  invoiceTypeOptions: ZatcaInvoiceTypes[];
  summary: ZatcaStatusSummary;
  branches: ZatcaBranch[];
}

export interface ZatcaStepResult {
  step: string;
  ok: boolean;
  messageEn: string;
  messageAr: string;
  logId?: number | null;
}

export interface ZatcaDocument {
  docId: string;
  docType: 'invoice' | 'credit_note';
  docNo: string;
  saleId: string;
  branchId: string;
  environment: ZatcaEnvironment | null;
  invoiceKind: 'simplified' | 'standard' | null;
  uuid: string | null;
  icv: number | null;
  hash: string | null;
  status: ZatcaDocStatus;
  /** 0 not signed · 2 waiting to send · 3 being sent · 4 ZATCA answered. */
  stage: number;
  /** The step it stopped at: sign, send or zatca. */
  stuckAt: 'sign' | 'send' | 'zatca' | null;
  attempts: number;
  nextAttemptAtUtc: string | null;
  issuedAtUtc: string;
  signedAtUtc: string | null;
  sentAtUtc: string | null;
  answeredAtUtc: string | null;
  zatcaStatus: string | null;
  side: ZatcaSide | null;
  messageEn: string | null;
  messageAr: string | null;
  warnings: string[] | null;
  errors: string[] | null;
  overdue: boolean;
}

export interface ZatcaLog {
  logId: string;
  atUtc: string;
  branchId: string | null;
  docId: string | null;
  docRef: string | null;
  action: string;
  environment: string | null;
  method: string | null;
  url: string | null;
  httpStatus: number | null;
  durationMs: number | null;
  outcome: 'ok' | 'warning' | 'error';
  side: ZatcaSide | null;
  messageEn: string | null;
  messageAr: string | null;
  actor: string | null;
}

export interface ZatcaQrFields {
  phase: 1 | 2;
  seller: string;
  vatNumber: string;
  timestamp: string;
  total: string;
  vat: string;
  hash: string;
  hasSignature: boolean;
  hasPublicKey: boolean;
  hasCertificateSignature: boolean;
}

export interface ZatcaDocumentDetail {
  document: ZatcaDocument;
  xml: string | null;
  clearedXml: string | null;
  qr: string | null;
  qrFields: ZatcaQrFields | null;
  logs: ZatcaLog[];
}

export interface ZatcaPage<T> {
  total: number;
  page: number;
  pageSize: number;
  items: T[];
}
