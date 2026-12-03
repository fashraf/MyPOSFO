/**
 * ZATCA Phase 2 helpers that run entirely in the browser.
 *
 *  - `buildQrTlv`  — the Base64 TLV payload a simplified-invoice QR carries.
 *  - `sha256Base64` — invoice hashing for the PIH chain.
 *  - `uuidV4`      — invoice UUIDs.
 *
 * Everything is synchronous and dependency-free on purpose. `crypto.subtle`
 * and `crypto.randomUUID` only exist in a *secure context*, and a Sunmi
 * terminal opening the dev server at http://192.168.x.x:5173 is not one — the
 * receipt would fail on exactly the device it is printed on.
 *
 * Phase 2 tags 6–9 (XML hash, ECDSA signature, public key, CSID signature)
 * need the branch's private key and ZATCA-issued certificate; the server signs
 * every invoice once the branch is connected (ZATCA setup). On this device the
 * QR is phase 1 (tags 1–5), until the server's signed QR replaces it.
 */

/* -------------------------------------------------------------------------- */
/* TLV                                                                         */
/* -------------------------------------------------------------------------- */

export interface QrFields {
  sellerName: string;
  vatNumber: string;
  /** ISO 8601 timestamp of issue. */
  timestamp: string;
  /** Invoice total with VAT, in halalas. */
  totalH: number;
  /** VAT total, in halalas. */
  vatH: number;
  /** Optional tag 6: Base64 SHA-256 of the invoice. */
  invoiceHash?: string;
}

const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

function utf8(value: string): Uint8Array {
  if (encoder) return encoder.encode(value);
  /* Fallback for very old WebViews. */
  const escaped = unescape(encodeURIComponent(value));
  const bytes = new Uint8Array(escaped.length);
  for (let index = 0; index < escaped.length; index += 1) bytes[index] = escaped.charCodeAt(index);
  return bytes;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

const amount = (halalas: number) => (halalas / 100).toFixed(2);

/** Tag–length–value, one byte each for tag and length, UTF-8 values. */
export function buildQrTlv(fields: QrFields): string {
  const entries: [number, string][] = [
    [1, fields.sellerName],
    [2, fields.vatNumber],
    [3, fields.timestamp],
    [4, amount(fields.totalH)],
    [5, amount(fields.vatH)],
  ];
  if (fields.invoiceHash) entries.push([6, fields.invoiceHash]);

  const parts: number[] = [];
  for (const [tag, value] of entries) {
    const bytes = utf8(value).slice(0, 255);
    parts.push(tag, bytes.length, ...bytes);
  }
  return toBase64(new Uint8Array(parts));
}

/** Decode a TLV QR payload back into its tags — used by the receipt preview and tests. */
export function decodeQrTlv(base64: string): Record<number, string> {
  const bytes = fromBase64(base64);
  const decoder = new TextDecoder();
  const result: Record<number, string> = {};
  let index = 0;
  while (index + 2 <= bytes.length) {
    const tag = bytes[index];
    const length = bytes[index + 1];
    result[tag] = decoder.decode(bytes.slice(index + 2, index + 2 + length));
    index += 2 + length;
  }
  return result;
}

/* -------------------------------------------------------------------------- */
/* SHA-256 (FIPS 180-4), synchronous                                           */
/* -------------------------------------------------------------------------- */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (value: number, bits: number) => (value >>> bits) | (value << (32 - bits));

export function sha256Bytes(message: Uint8Array): Uint8Array {
  const hash = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  const bitLength = message.length * 8;
  const paddedLength = (((message.length + 9) >> 6) + 1) << 6;
  const padded = new Uint8Array(paddedLength);
  padded.set(message);
  padded[message.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(paddedLength - 4, bitLength >>> 0);

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }

    hash[0] = (hash[0] + a) >>> 0; hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0; hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0; hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0; hash[7] = (hash[7] + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  hash.forEach((word, index) => outView.setUint32(index * 4, word));
  return out;
}

export function sha256Hex(text: string): string {
  return Array.from(sha256Bytes(utf8(text)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** ZATCA convention: Base64 of the SHA-256 digest. */
export function sha256Base64(text: string): string {
  return toBase64(sha256Bytes(utf8(text)));
}

/**
 * The PIH of the very first invoice an EGS unit issues: Base64 of the hex
 * SHA-256 of "0", exactly as the ZATCA developer guide specifies.
 */
export const GENESIS_PIH = btoa(sha256Hex('0'));

/* -------------------------------------------------------------------------- */
/* UUID v4                                                                     */
/* -------------------------------------------------------------------------- */

/** RFC 4122 v4. Uses getRandomValues (available outside secure contexts), or a supplied PRNG. */
export function uuidV4(random?: () => number): string {
  const bytes = new Uint8Array(16);
  if (random) {
    for (let index = 0; index < 16; index += 1) bytes[index] = Math.floor(random() * 256);
  } else if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < 16; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** ZATCA's timestamp form, in Saudi time (no daylight saving): 2026-12-03T17:41:08. */
export function riyadhTimestamp(iso: string): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return iso;
  return new Date(t + 3 * 3600_000).toISOString().slice(0, 19);
}

/** How many QR tags a payload carries: 9 (or 8) is phase 2, 5 is phase 1. */
export function qrPhase(base64: string): 1 | 2 {
  try {
    const tags = decodeQrTlv(base64);
    return tags[7] !== undefined && tags[8] !== undefined ? 2 : 1;
  } catch {
    return 1;
  }
}

/* -------------------------------------------------------------------------- */
/* Stamping                                                                    */
/* -------------------------------------------------------------------------- */

export interface StampInput {
  sellerName: string;
  vatNumber: string;
  invoiceNumber: string;
  issuedAt: string;
  totalH: number;
  vatH: number;
  /** Canonical line content, so the hash changes if any line changes. */
  lines: { itemId: string; quantity: number; unitPriceH: number; discountH: number }[];
  previousInvoiceHash: string;
  icv: number;
  egsUnitId: string;
  uuid: string;
}

/**
 * Stamp an invoice: hash its canonical content (which includes the previous
 * hash, forming the chain) and build the QR. A real EGS unit signs the UBL XML;
 * this hashes a canonical JSON of the same facts, which is what the mock needs
 * to demonstrate tamper-evidence end to end.
 */
export function stampInvoice(input: StampInput) {
  const canonical = JSON.stringify({
    uuid: input.uuid,
    icv: input.icv,
    pih: input.previousInvoiceHash,
    number: input.invoiceNumber,
    issuedAt: input.issuedAt,
    seller: input.vatNumber,
    totalH: input.totalH,
    vatH: input.vatH,
    lines: input.lines,
  });

  const invoiceHash = sha256Base64(canonical);

  /* Phase 1 tags only (1–5): a QR with a hash but no signature is what scanners flag as "not compatible with
     Phase 2". The signed phase 2 QR comes from the server once the branch is connected to ZATCA. */
  const qrBase64 = buildQrTlv({
    sellerName: input.sellerName,
    vatNumber: input.vatNumber,
    timestamp: riyadhTimestamp(input.issuedAt),
    totalH: input.totalH,
    vatH: input.vatH,
  });

  return { invoiceHash, qrBase64 };
}
