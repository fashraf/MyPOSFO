/**
 * The receipt as the page laid it out, for the Nazad POS app to draw straight onto a SUNMI printer.
 *
 * The app's fast print path (MyPOSAPP lib/bridge/sunmi_receipt_printer.dart, printLayout/drawLayout) takes every piece
 * of text, every rule and every image with its position, and draws them at the print head's resolution in a fraction
 * of a second. Until now POSMAIN only sent HTML, which the app had to turn into a PDF in a hidden WebView and then into
 * a picture: 18–20 s of a 23 s print on a SUNMI V2.
 *
 * Format (all in CSS px from the top-left of the receipt):
 *   { width, height,
 *     texts:  [{ text, x, y, w, h, size, bold, rtl, anchor: 'left' | 'right' | 'center' }],
 *     rules:  [{ x, y, w, dashed }],
 *     images: [{ src, x, y, w, h, crisp, qr? }] }   src is a PNG data URL (the QR is drawn crisp, a logo is dithered)
 *
 * The ZATCA QR also carries its module grid, `qr: { n, quiet, bits }` (bits = base64, row by row, 1 = black), so the
 * app (2.3.1+) can draw every module as a whole number of print dots. Defect 03 (SUNMI V2, 2026-12-15): the 80 mm
 * receipt layout was shrunk onto the 58 mm head (384 dots), leaving a ~93-module phase-2 QR under 2 dots a module, with
 * a 1-module quiet zone; a phone read it on screen but not on paper. The QR is now enlarged to the size set in Ayn /
 * the printer settings (in dots), the receipt below it moves down, and the quiet zone is 4 modules.
 */
export interface PrintLayout {
  width: number; height: number;
  texts: { text: string; x: number; y: number; w: number; h: number; size: number; bold: boolean; rtl: boolean; anchor: 'left' | 'right' | 'center' }[];
  rules: { x: number; y: number; w: number; dashed: boolean }[];
  images: { src: string; x: number; y: number; w: number; h: number; crisp: boolean; qr?: { n: number; quiet: number; bits: string } }[];
}

/** How the app will print it: the print head's width in dots, and the QR size wanted on paper in dots. */
export interface LayoutTarget { dots?: number; qrDots?: number }
const QUIET = 4;

const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const r1 = (n: number) => Math.round(n * 10) / 10;

/** Measures a receipt's HTML in a hidden frame. Rejects if the page cannot be measured (the caller then sends HTML). */
export async function measureLayout(html: string, target: LayoutTarget = {}): Promise<PrintLayout> {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  /* Off screen but laid out (a 0×0 or display:none frame has no layout). */
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:900px;height:2000px;border:0;visibility:hidden;';
  document.body.appendChild(frame);
  try {
    const doc = frame.contentDocument!;
    doc.open(); doc.write(html); doc.close();
    await new Promise((r) => (doc.readyState === 'complete' ? r(null) : frame.addEventListener('load', () => r(null), { once: true })));
    try { await (doc as Document & { fonts?: FontFaceSet }).fonts?.ready; } catch { /* fonts are best effort */ }
    await Promise.all([...doc.images].map((img) => (img.complete ? null : new Promise((r) => { img.onload = img.onerror = () => r(null); }))));
    return await walk(doc, target);
  } finally {
    frame.remove();
  }
}

async function walk(doc: Document, target: LayoutTarget = {}): Promise<PrintLayout> {
  const win = doc.defaultView!;
  const body = doc.body;
  const root = body.getBoundingClientRect();
  const width = root.width;
  if (!(width > 0)) throw new Error('layout_empty');
  const out: PrintLayout = { width: r1(width), height: r1(Math.max(body.scrollHeight, root.height)), texts: [], rules: [], images: [] };

  /* Text, line by line: each character's box, grouped into lines by where it sits. */
  const range = doc.createRange();
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const el = node.parentElement;
    if (!el || !node.data.trim() || el.closest('svg, style, script, title')) continue;
    const cs = win.getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
    const size = parseFloat(cs.fontSize) || 12;
    const bold = (parseInt(cs.fontWeight, 10) || 400) >= 600;
    const parent = el.getBoundingClientRect();
    let line: { top: number; left: number; right: number; bottom: number; text: string } | null = null;
    const flush = () => {
      if (!line) return;
      const text = line.text.replace(/\s+/g, ' ').trim();
      if (text) {
        const x = line.left - root.left, w = line.right - line.left;
        const anchor: 'left' | 'right' | 'center' = cs.textAlign === 'center' ? 'center'
          : Math.abs(parent.right - line.right) < 2 && Math.abs(parent.left - line.left) > 2 ? 'right' : 'left';
        out.texts.push({ text, x: r1(x), y: r1(line.top - root.top), w: r1(w), h: r1(line.bottom - line.top), size: r1(size), bold, rtl: RTL.test(text), anchor });
      }
      line = null;
    };
    const s = node.data;
    for (let i = 0; i < s.length; i++) {
      range.setStart(node, i); range.setEnd(node, i + 1);
      const rect = range.getClientRects()[0];
      if (!rect || (rect.width === 0 && rect.height === 0)) continue;
      if (line && Math.abs(rect.top - line.top) > rect.height / 2) flush();
      if (!line) line = { top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom, text: '' };
      line.text += s[i];
      line.left = Math.min(line.left, rect.left); line.right = Math.max(line.right, rect.right); line.bottom = Math.max(line.bottom, rect.bottom);
    }
    flush();
  }

  /* Rules: the top and bottom borders of anything (table heads, dashed separators, hr). */
  for (const el of body.querySelectorAll<HTMLElement>('*')) {
    if (el.closest('svg')) continue;
    const cs = win.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const box = el.getBoundingClientRect();
    if (box.width < 2) continue;
    for (const side of ['Top', 'Bottom'] as const) {
      const w = parseFloat(cs.getPropertyValue(`border-${side.toLowerCase()}-width`));
      const style = cs.getPropertyValue(`border-${side.toLowerCase()}-style`);
      if (!(w >= 0.5) || style === 'none' || style === 'hidden') continue;
      /* A dotted grey line between items is a hint on screen; on a thermal roll it is noise. */
      if (style === 'dotted' && w < 1.5) continue;
      out.rules.push({ x: r1(box.left - root.left), y: r1((side === 'Top' ? box.top : box.bottom - w) - root.top), w: r1(box.width), dashed: style === 'dashed' || style === 'dotted' || style === 'double' });
    }
  }

  /* Pictures: the QR (inline SVG) and any logo, turned into PNG here so the app need not fetch or decode SVG. */
  for (const el of body.querySelectorAll<SVGSVGElement | HTMLImageElement>('svg, img')) {
    if (el instanceof win.SVGSVGElement && el.parentElement?.closest('svg')) continue;
    const box = el.getBoundingClientRect();
    if (box.width < 4 || box.height < 4) continue;
    const isSvg = el instanceof win.SVGSVGElement;
    const qrText = el.closest<HTMLElement>('[data-qr]')?.dataset.qr;
    if (qrText) {
      const qr = await qrImage(qrText, box, root, out.width, target);
      if (qr) {
        /* Grow the QR to its paper size and move everything under it down by the same amount. */
        const oldBottom = box.bottom - root.top;
        const grow = qr.h - box.height;
        if (grow > 0) {
          for (const t of out.texts) if (t.y >= oldBottom - 1) t.y = r1(t.y + grow);
          for (const r of out.rules) if (r.y >= oldBottom - 1) r.y = r1(r.y + grow);
          for (const i of out.images) if (i.y >= oldBottom - 1) i.y = r1(i.y + grow);
          out.height = r1(out.height + grow);
        }
        out.images.push(qr);
        continue;
      }
    }
    const crisp = isSvg || /qr/i.test(el.className?.toString() ?? '') || !!el.closest('.qr');
    const src = await toPng(el, box.width, box.height, crisp);
    if (!src) continue;
    out.images.push({ src, x: r1(box.left - root.left), y: r1(box.top - root.top), w: r1(box.width), h: r1(box.height), crisp });
  }
  return out;
}

/**
 * The ZATCA QR for the print head: its module grid for the app, and a crisp PNG (whole pixels a module, 4-module
 * quiet zone) for apps before 2.3.1. Sized to `qrDots` on paper when the head width is known, never smaller than on
 * screen and never wider than the receipt.
 */
async function qrImage(text: string, box: DOMRect, root: DOMRect, width: number, target: LayoutTarget): Promise<PrintLayout['images'][number] | null> {
  try {
    const QRCode = (await import('qrcode')).default;
    const code = QRCode.create(text, { errorCorrectionLevel: 'M' });
    const n = code.modules.size;
    const data = code.modules.data as Uint8Array | boolean[];
    const total = n + 2 * QUIET;
    let side = box.width;
    if (target.dots && target.qrDots) {
      const scale = target.dots / width;                       // dots per CSS px in the app
      const k = Math.max(3, Math.floor(target.qrDots / total)); // whole dots per module, at least 3
      side = Math.max(side, (k * total) / scale);
    }
    side = Math.min(side, width - 4);
    /* Bits, row by row. */
    const bytes = new Uint8Array(Math.ceil((n * n) / 8));
    for (let i = 0; i < n * n; i++) if (data[i]) bytes[i >> 3] |= 0x80 >> (i & 7);
    let bin = '';
    bytes.forEach((b) => { bin += String.fromCharCode(b); });
    /* The PNG: 8 px a module, no smoothing. */
    const px = 8;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = total * px;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#000';
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (data[y * n + x]) ctx.fillRect((x + QUIET) * px, (y + QUIET) * px, px, px);
    return {
      src: canvas.toDataURL('image/png'),
      x: r1((width - side) / 2), y: r1(box.top - root.top), w: r1(side), h: r1(side), crisp: true,
      qr: { n, quiet: QUIET, bits: btoa(bin) },
    };
  } catch {
    return null;
  }
}

/** The picture as a PNG data URL, drawn large enough for a 203 dpi head (8 dots/mm ≈ 2.2 × CSS px). */
async function toPng(el: SVGSVGElement | HTMLImageElement, w: number, h: number, crisp: boolean): Promise<string | null> {
  const scale = 3;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(w * scale); canvas.height = Math.ceil(h * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = !crisp;
  let url: string | null = null;
  try {
    const img = new Image();
    if (el instanceof SVGElement || el.tagName.toLowerCase() === 'svg') {
      const svg = (el as SVGSVGElement).cloneNode(true) as SVGSVGElement;
      svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      if (!svg.getAttribute('width')) { svg.setAttribute('width', String(canvas.width)); svg.setAttribute('height', String(canvas.height)); }
      url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
      img.src = url;
    } else {
      img.crossOrigin = 'anonymous';
      img.src = (el as HTMLImageElement).currentSrc || (el as HTMLImageElement).src;
    }
    await img.decode();
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } catch {
    /* A picture from another site that will not draw: the app fetches it itself. */
    return el instanceof HTMLImageElement ? el.currentSrc || el.src : null;
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}
