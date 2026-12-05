/**
 * Customer quote PDF: Source Easy branded, INR only, never China cost. Contains the product (photos, description, specs),
 * the quote, shipping, Source Easy contacts and, ONLY when manufacturer sharing is on for the request, exactly the ticked
 * manufacturer fields. With sharing off nothing about the supplier is rendered (no heading, no hint).
 */
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cqTotals, type CustomerQuote } from './quotes.js';

const ASSETS = [join(dirname(fileURLToPath(import.meta.url)), '..', 'assets'), join(process.cwd(), 'assets')].find((d) => existsSync(join(d, 'NotoSans-Regular.ttf')));
export const TERM_LABEL: Record<string, string> = { EXW: 'EXW (Ex Works)', FOB: 'FOB (Free On Board)', CIF: 'CIF (Cost, Insurance & Freight)', CFR: 'CFR (Cost & Freight)',
  DDP: 'DDP (Delivered Duty Paid)', DAP: 'DAP (Delivered At Place)', DOOR: 'Door to door' };
export const MODE_LABEL: Record<string, string> = { AIR: 'Air', SEA: 'Sea', EXPRESS: 'Express / Courier', ROAD: 'Road' };
const inr = (n: number) => '₹ ' + n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const BLUE = '#1b7aab', BLUE_L = '#e6f6fc', INK = '#1f2937', MUTE = '#6b7280', LINE = '#e5e7eb';
const CJK = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;

/** Decodes any supported photo (jpeg/png/webp/gif/heic if available), fixes orientation, caps size and returns a JPEG. Unreadable files are skipped. */
export async function preparePhotos(paths: (string | Buffer)[], max = 6): Promise<Buffer[]> {
  const out: Buffer[] = [];
  for (const p of paths) {
    if (out.length >= max) break;
    try { out.push(await sharp(p, { failOn: 'none' }).rotate().resize({ width: 1000, height: 1000, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 82 }).toBuffer()); } catch { /* missing or corrupt image */ }
  }
  return out;
}

export interface PdfInput { ref: string; label: string; product: string; customer: string | null; cq: CustomerQuote; moq: string | null; leadTime: string | null;
  date: string; photos: (string | Buffer)[];
  description?: string | null; category?: string | null; specs?: { k: string; v: string }[]; hsCode?: string | null; requestedQty?: string | null;
  /** Manufacturer fields to show, exactly as ticked in the share. null/empty = sharing off: nothing about the supplier is drawn. */
  manufacturer?: { label: string; value: string }[] | null; manufacturerSharedAt?: string | null;
  accountManager?: { name: string; email: string | null } | null; company?: { phone: string; email: string; web: string } }
export async function customerQuotePdf(x: PdfInput): Promise<Buffer> {
  const photos = await preparePhotos(x.photos);
  return new Promise((resolve, reject) => {
    const M = 48;
    const doc = new PDFDocument({ size: 'A4', margin: M, bufferPages: true, info: { Title: `Quotation ${x.label}`, Author: 'Source Easy', Subject: x.product } });
    const chunks: Buffer[] = []; doc.on('data', (c) => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject);
    const R = ASSETS ? join(ASSETS, 'NotoSans-Regular.ttf') : 'Helvetica', B = ASSETS ? join(ASSETS, 'NotoSans-Bold.ttf') : 'Helvetica-Bold';
    const CJKF = ASSETS && existsSync(join(ASSETS, 'NotoSansSC-GB2312.ttf')) ? join(ASSETS, 'NotoSansSC-GB2312.ttf') : null;
    const W = doc.page.width - M * 2, BOTTOM = doc.page.height - 64, HEADER_H = 88;
    /** Picks the Chinese-capable font only for strings that contain CJK characters. */
    const font = (s: string, bold = false) => doc.font(CJKF && CJK.test(s) ? CJKF : bold ? B : R);
    const T = (s: string, x0: number, y0: number | undefined, o: { size?: number; bold?: boolean; color?: string; width?: number; align?: 'left' | 'right' | 'center' } = {}) => {
      font(s, o.bold).fontSize(o.size ?? 9.5).fillColor(o.color ?? INK);
      // The Chinese font has one weight: fake bold with a thin outline.
      const fake = !!o.bold && !!CJKF && CJK.test(s); if (fake) doc.lineWidth((o.size ?? 9.5) * 0.035).strokeColor(o.color ?? INK);
      const opt = { width: o.width, align: o.align, ...(fake ? { fill: true, stroke: true } : {}) };
      if (y0 === undefined) doc.text(s, x0, undefined as never, opt); else doc.text(s, x0, y0, opt);
      return doc.y;
    };
    const heightOf = (s: string, width: number, size: number, bold = false) => { font(s, bold).fontSize(size); return doc.heightOfString(s, { width }); };
    const header = () => {
      if (ASSETS && existsSync(join(ASSETS, 'lockup.png'))) doc.image(join(ASSETS, 'lockup.png'), M, 30, { height: 44 });
      T('QUOTATION', M, 32, { size: 18, bold: true, width: W, align: 'right' });
      T(x.label, M, 55, { size: 9, color: MUTE, width: W, align: 'right' });
      doc.moveTo(M, 80).lineTo(M + W, 80).strokeColor(BLUE).lineWidth(2).stroke();
    };
    doc.on('pageAdded', header); header();
    let y = HEADER_H + 4;
    const ensure = (h: number) => { if (y + h > BOTTOM) { doc.addPage(); y = HEADER_H + 4; } };
    const section = (title: string) => { ensure(40); T(title.toUpperCase(), M, y, { size: 8.5, bold: true, color: BLUE }); y += 13; doc.moveTo(M, y).lineTo(M + W, y).strokeColor(LINE).lineWidth(0.6).stroke(); y += 6; };
    const kv = (k: string, v: string, x0: number, y0: number, w = W / 2 - 10) => { T(k.toUpperCase(), x0, y0, { size: 7.5, color: MUTE }); return T(v, x0, y0 + 10, { size: 10, bold: true, width: w }); };

    // --- Quote facts
    const colW = W / 3 - 8; let yy = y;
    kv('Quote no.', x.label, M, yy, colW); kv('Date', x.date, M + W / 3, yy, colW); kv('Valid until / validity', x.cq.validity || '—', M + (2 * W) / 3, yy, colW); yy += 32;
    if (x.customer) kv('Prepared for', x.customer, M, yy, colW);
    kv('Request ref.', x.ref, M + W / 3, yy, colW);
    if (x.requestedQty) kv('Quantity requested', x.requestedQty, M + (2 * W) / 3, yy, colW);
    y = yy + 36;

    // --- Product
    section('Product');
    ensure(40); T(x.product, M, y, { size: 14, bold: true, width: W }); y = doc.y + 4;
    const facts: [string, string][] = ([['Category', x.category], ['MOQ', x.moq], ['Production lead time', x.leadTime], ['HS code', x.hsCode]] as [string, string | null | undefined][]).filter((r): r is [string, string] => !!r[1]);
    for (const [k, v] of facts) { ensure(14); T(`${k}: `, M, y, { size: 9, color: MUTE, width: 120 }); T(v, M + 120, y, { size: 9.5, bold: true, width: W - 120 }); y = Math.max(doc.y, y + 13) + 1; }
    if (x.description) { y += 4; const h = heightOf(x.description, W, 9.5); ensure(Math.min(h, 120) + 6); T(x.description, M, y, { size: 9.5, width: W, color: INK }); y = doc.y + 4; }
    if (x.specs?.length) {
      y += 4;
      for (const [i, sp] of x.specs.entries()) {
        const h = Math.max(heightOf(sp.v, W - 150, 9), heightOf(sp.k, 134, 9, true)) + 8; ensure(h);
        if (i % 2 === 0) doc.rect(M, y - 2, W, h).fill('#f8fafc');
        T(sp.k, M + 6, y + 2, { size: 9, bold: true, color: MUTE, width: 134 }); T(sp.v, M + 150, y + 2, { size: 9, width: W - 156 }); y += h;
      }
    }
    if (photos.length) {
      y += 8; const cols = Math.min(3, photos.length), gap = 8, pw = (W - gap * (cols - 1)) / cols, ph = photos.length === 1 ? 240 : 150;
      for (let i = 0; i < photos.length; i += cols) {
        ensure(ph + 8);
        for (let j = 0; j < cols && i + j < photos.length; j++) {
          const px = M + j * (pw + gap);
          doc.roundedRect(px, y, pw, ph, 4).lineWidth(0.6).strokeColor(LINE).stroke();
          try { doc.image(photos[i + j], px + 3, y + 3, { fit: [pw - 6, ph - 6], align: 'center', valign: 'center' }); } catch { /* skip undecodable */ }
        }
        y += ph + 8;
      }
    }

    // --- Pricing
    y += 6; section('Quotation');
    const t = cqTotals(x.cq);
    const cols = [M + 8, M + W * 0.5, M + W * 0.68, M + W * 0.84];
    ensure(60); doc.rect(M, y, W, 20).fill(BLUE);
    doc.font(B).fontSize(9).fillColor('#ffffff').text('Description', cols[0], y + 5).text('Qty', cols[1], y + 5, { width: W * 0.16, align: 'right' })
      .text('Rate', cols[2], y + 5, { width: W * 0.15, align: 'right' }).text('Amount', cols[3], y + 5, { width: W * 0.16 - 8, align: 'right' });
    y += 26;
    const row = (d: string, q: string, r: string, a: string, bold = false) => {
      const h = Math.max(heightOf(d, W * 0.44, 9.5, bold), 12); ensure(h + 8);
      T(d, cols[0], y, { size: 9.5, bold, width: W * 0.44 });
      T(q, cols[1], y, { size: 9.5, width: W * 0.16, align: 'right' }); T(r, cols[2], y, { size: 9.5, width: W * 0.15, align: 'right' }); T(a, cols[3], y, { size: 9.5, width: W * 0.16 - 8, align: 'right' });
      y += h + 6; doc.moveTo(M, y - 3).lineTo(M + W, y - 3).strokeColor(LINE).lineWidth(0.5).stroke();
    };
    row(x.product, x.cq.qty.toLocaleString('en-IN'), inr(x.cq.unitPrice), inr(t.subtotal));
    const shipDesc = ['Shipping', x.cq.shipMode && MODE_LABEL[x.cq.shipMode], x.cq.shipTerm && TERM_LABEL[x.cq.shipTerm]].filter(Boolean).join(' · ');
    row(shipDesc, '', '', inr(x.cq.shipCost));
    if (x.cq.otherCharges) row(x.cq.otherLabel || 'Other charges', '', '', inr(x.cq.otherCharges));
    const tot = (k: string, v: string, bold = false) => { ensure(18); T(k, M + W * 0.45, y, { size: bold ? 11 : 9.5, bold, color: bold ? BLUE : INK, width: W * 0.35, align: 'right' }); T(v, cols[3] - 20, y, { size: bold ? 11 : 9.5, bold, color: bold ? BLUE : INK, width: W * 0.16 + 12, align: 'right' }); y += bold ? 18 : 14; };
    y += 4; tot('Product subtotal', inr(t.subtotal)); tot('Shipping', inr(x.cq.shipCost)); if (x.cq.otherCharges) tot(x.cq.otherLabel || 'Other charges', inr(x.cq.otherCharges));
    tot(`GST @ ${x.cq.gstPct}%`, inr(t.gst)); doc.rect(M + W * 0.45, y - 2, W * 0.55, 22).fill(BLUE_L); tot('Total (INR)', inr(t.total), true); y += 4;

    // --- Shipping & terms
    const ship = [['Shipping term', x.cq.shipTerm ? TERM_LABEL[x.cq.shipTerm] : null], ['Shipping mode', x.cq.shipMode ? MODE_LABEL[x.cq.shipMode] : null],
      ['Port / destination', x.cq.port], ['Transit time', x.cq.transit], ['Quote validity', x.cq.validity]].filter((r) => r[1]) as string[][];
    if (ship.length) { y += 6; section('Shipping'); for (const [k, v] of ship) { ensure(14); T(`${k}: `, M, y, { size: 9, color: MUTE, width: 120 }); T(v, M + 120, y, { size: 9.5, width: W - 120 }); y = Math.max(doc.y, y + 12) + 1; } }
    if (x.cq.terms) { y += 6; section('Terms & notes'); const h = heightOf(x.cq.terms, W, 9); ensure(Math.min(h, 80) + 4); T(x.cq.terms, M, y, { size: 9, width: W }); y = doc.y + 4; }

    // --- Manufacturer (only when shared; exactly the ticked fields)
    if (x.manufacturer?.length) {
      y += 8; const rows = x.manufacturer, rh = rows.map((r) => Math.max(heightOf(r.value, W - 170, 9.5, true), 12) + 4), bh = rh.reduce((a, b) => a + b, 0) + 34;
      ensure(bh + 4); doc.roundedRect(M, y, W, bh, 6).fill('#f0fdf4'); doc.roundedRect(M, y, W, bh, 6).lineWidth(0.8).strokeColor('#86efac').stroke();
      T('MANUFACTURER DETAILS', M + 12, y + 9, { size: 8.5, bold: true, color: '#166534' });
      let ry = y + 25;
      rows.forEach((r, i) => { T(r.label, M + 12, ry, { size: 9, color: MUTE, width: 140 }); T(r.value, M + 160, ry, { size: 9.5, bold: true, width: W - 172 }); ry += rh[i]; });
      y += bh + 6;
    }

    // --- Contacts
    y += 8; const co = x.company ?? { phone: '+91 72995 41489', email: 'fortuneengineering05@gmail.com', web: 'sourceeasy.in' };
    const am = x.accountManager;
    ensure(80); doc.roundedRect(M, y, W, am ? 66 : 50, 6).fill(BLUE_L);
    T('YOUR SOURCE EASY CONTACTS', M + 12, y + 9, { size: 8.5, bold: true, color: BLUE });
    const half = W / 2;
    T('Source Easy', M + 12, y + 24, { size: 9, bold: true, width: half - 20 });
    T(`${co.phone}  ·  ${co.email}`, M + 12, y + 36, { size: 8.5, color: INK, width: half - 20 }); T(co.web, M + 12, doc.y + 1, { size: 8.5, color: INK, width: half - 20 });
    if (am) { T('Your account manager', M + half, y + 24, { size: 9, bold: true, width: half - 12 }); T(am.name, M + half, y + 36, { size: 8.5, width: half - 12 }); if (am.email) T(am.email, M + half, doc.y + 1, { size: 8.5, width: half - 12 }); }
    y += (am ? 66 : 50) + 6;

    // --- Footer + page numbers on every page
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i); doc.page.margins.bottom = 0;
      doc.moveTo(M, doc.page.height - 50).lineTo(M + W, doc.page.height - 50).strokeColor(LINE).lineWidth(0.6).stroke();
      T('Prices in Indian Rupees. Source Easy · Sourcing made easy · sourceeasy.in', M, doc.page.height - 42, { size: 8, color: MUTE, width: W - 80, align: 'left' });
      T(`Page ${i + 1} of ${range.count}`, M, doc.page.height - 42, { size: 8, color: MUTE, width: W, align: 'right' });
    }
    doc.end();
  });
}

/** Freight quote PDF (freight-only Shipping Request): same branding; INR amount only, never our internal cost. */
export interface FreightPdfInput { label: string; ref: string; customer: string | null; goods: string; quantity: string | null; packages: number | null; weightKg: number | null; cbm: number | null;
  from: string | null; to: string | null; amount: number; mode: string | null; incoterm: string | null; transit: string | null; validUntil: string | null; note: string | null; date: string }
export function freightQuotePdf(x: FreightPdfInput): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Freight quotation ${x.label}`, Author: 'Source Easy' } });
    const chunks: Buffer[] = []; doc.on('data', (c) => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject);
    const R = ASSETS ? join(ASSETS, 'NotoSans-Regular.ttf') : 'Helvetica', B = ASSETS ? join(ASSETS, 'NotoSans-Bold.ttf') : 'Helvetica-Bold';
    const W = doc.page.width - 96, green = '#3d8b2f', ink = '#1f2937', mute = '#6b7280';
    if (ASSETS && existsSync(join(ASSETS, 'lockup.png'))) doc.image(join(ASSETS, 'lockup.png'), 48, 40, { height: 56 });
    doc.font(B).fontSize(18).fillColor(ink).text('FREIGHT QUOTATION', 48, 44, { width: W, align: 'right' });
    doc.font(R).fontSize(9).fillColor(mute).text('sourceeasy.in', { width: W, align: 'right' });
    doc.moveTo(48, 112).lineTo(48 + W, 112).strokeColor(green).lineWidth(1.5).stroke();
    let y = 120;
    const kv = (k: string, v: string, xx: number, yy: number) => { doc.font(R).fontSize(8).fillColor(mute).text(k.toUpperCase(), xx, yy); doc.font(B).fontSize(10).fillColor(ink).text(v, xx, yy + 10, { width: W / 2 - 10 }); };
    kv('Quote no.', x.label, 48, y); kv('Date', x.date, 48 + W / 2, y); y += 32;
    kv('Shipping request', x.ref, 48, y); kv('Valid until', x.validUntil ?? '—', 48 + W / 2, y); y += 32;
    if (x.customer) { kv('Prepared for', x.customer, 48, y); y += 32; }
    doc.font(B).fontSize(13).fillColor(ink).text(x.goods, 48, y, { width: W }); y = doc.y + 8;
    const facts = [['Quantity', x.quantity], ['Packages', x.packages != null ? String(x.packages) : null], ['Weight', x.weightKg != null ? `${x.weightKg} kg` : null], ['Volume', x.cbm != null ? `${x.cbm} CBM` : null],
      ['From', x.from], ['To', x.to], ['Mode', x.mode ? MODE_LABEL[x.mode] ?? x.mode : null], ['Term', x.incoterm ? TERM_LABEL[x.incoterm] ?? x.incoterm : null], ['Transit time', x.transit]].filter((r) => r[1]) as string[][];
    for (const [k, v] of facts) { doc.font(R).fontSize(9.5).fillColor(mute).text(`${k}: `, 48, y, { continued: true }).fillColor(ink).text(v); y = doc.y + 2; }
    y += 10; doc.rect(48, y, W, 34).fill('#eef6ea');
    doc.font(B).fontSize(12).fillColor(ink).text('Freight charges (INR)', 56, y + 10).fillColor(green).text(inr(x.amount), 48, y + 10, { width: W - 8, align: 'right' });
    y += 50;
    if (x.note) { doc.font(B).fontSize(10).fillColor(ink).text('Notes', 48, y); doc.font(R).fontSize(9).fillColor(ink).text(x.note, 48, doc.y + 2, { width: W }); y = doc.y + 8; }
    doc.font(R).fontSize(9).fillColor(mute).text('Please accept this quote in the Source Easy customer portal before we book your shipment. Duties and taxes are extra unless stated.', 48, y + 4, { width: W });
    doc.page.margins.bottom = 0;
    doc.font(R).fontSize(8).fillColor(mute).text('Source Easy · Sourcing made easy · sourceeasy.in', 48, doc.page.height - 64, { width: W, align: 'center' });
    doc.end();
  });
}
