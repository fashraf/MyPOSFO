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
 *     images: [{ src, x, y, w, h, crisp }] }   src is a PNG data URL (the QR is drawn crisp, a logo is dithered)
 */
export interface PrintLayout {
  width: number; height: number;
  texts: { text: string; x: number; y: number; w: number; h: number; size: number; bold: boolean; rtl: boolean; anchor: 'left' | 'right' | 'center' }[];
  rules: { x: number; y: number; w: number; dashed: boolean }[];
  images: { src: string; x: number; y: number; w: number; h: number; crisp: boolean }[];
}

const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const r1 = (n: number) => Math.round(n * 10) / 10;

/** Measures a receipt's HTML in a hidden frame. Rejects if the page cannot be measured (the caller then sends HTML). */
export async function measureLayout(html: string): Promise<PrintLayout> {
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
    return await walk(doc);
  } finally {
    frame.remove();
  }
}

async function walk(doc: Document): Promise<PrintLayout> {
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
    const crisp = isSvg || /qr/i.test(el.className?.toString() ?? '') || !!el.closest('.qr');
    const src = await toPng(el, box.width, box.height, crisp);
    if (!src) continue;
    out.images.push({ src, x: r1(box.left - root.left), y: r1(box.top - root.top), w: r1(box.width), h: r1(box.height), crisp });
  }
  return out;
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
