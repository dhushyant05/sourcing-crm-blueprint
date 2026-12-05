import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { setup, PW, SUP, form } from './portal-helpers.js';
import { customerQuotePdf, preparePhotos } from '../src/pdf.js';

const HAS_TXT = spawnSync('pdftotext', ['-v']).error === undefined;
const text = (buf: Buffer) => { const f = join(mkdtempSync(join(tmpdir(), 'qpdf-')), 'q.pdf'); writeFileSync(f, buf); return execFileSync('pdftotext', ['-layout', f, '-']).toString(); };
const cq = { qty: 100, unitPrice: 50, gstPct: 18, shipCost: 500, shipTerm: 'FOB', shipMode: 'SEA', port: 'Nhava Sheva', transit: '30 days', otherCharges: 0, otherLabel: '', validity: '30 days', terms: 'Payment 50% advance' } as any;

async function env() {
  const e = await setup();
  await e.call('sa', 'POST', '/api/users', { email: 'mt@x.in', name: 'Market', role: 'MARKETPLACE_TEAM', password: PW });
  const mtTok = (await e.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'mt@x.in', password: PW } })).json().token;
  const mt = (method: any, url: string, payload?: any) => e.as(mtTok, method, url, payload);
  const cust = await e.customer('Meera Buyer', '9822233344', 'MeeraCo');
  const lead = (await e.call('ia', 'GET', '/api/records/leads')).json().data.find((l: any) => l.leadRef === cust.ref);
  await e.call('ia', 'POST', `/api/leads/${lead.id}/assign`, { office: 'CHINA', assignedTo: e.ids.cs });
  const q = (await e.call('cs', 'POST', `/api/leads/${lead.id}/quotes`, { newSupplier: SUP, product: 'Steel Bracket', unitPrice: '3', currency: 'CNY' })).json().data;
  await e.call('cs', 'POST', `/api/leads/${lead.id}/assign`, { office: 'INDIA' });
  await e.call('ia', 'PUT', `/api/quotes/${q.id}/customer`, { qty: 100, unitPrice: 50 });
  await e.call('ia', 'POST', `/api/quotes/${q.id}/status`, { status: 'SENT' });
  const pdfUrl = (await e.call('ia', 'POST', `/api/quotes/${q.id}/pdf`)).json().data.pdfUrl as string;
  return { ...e, mt, cust, lead, q, pdfUrl };
}

describe.skipIf(!HAS_TXT)('customer quote PDF: product details + manufacturer sharing', () => {
  it('shows product, price and Source Easy contacts always; supplier identity only when shared, only the ticked fields, and drops again on revoke', async () => {
    const e = await env();
    const share = `/api/leads/${e.lead.id}/manufacturer-share`;
    const portal = async () => text((await e.as(e.cust.token, 'GET', `/api/portal/quotes/${e.q.id}/pdf`)).rawPayload);
    const pub = async () => text((await e.app.inject({ method: 'GET', url: e.pdfUrl })).rawPayload);
    const staff = async (who: string) => { const r = await e.call(who, 'GET', `/api/quotes/${e.q.id}/pdf`); expect(r.statusCode).toBe(200); expect(r.headers['content-type']).toBe('application/pdf'); expect(r.headers['cache-control']).toContain('no-store'); return text(r.rawPayload); };
    const mtPdf = async () => { const r = await e.mt('GET', `/api/quotes/${e.q.id}/pdf`); expect(r.statusCode).toBe(200); return text(r.rawPayload); };

    // OFF: nothing about the supplier, not even a heading.
    for (const t of [await portal(), await pub(), await staff('ia'), await staff('sa'), await mtPdf()]) {
      expect(t).toContain('Steel Bracket'); expect(t).toContain('QUOTATION'); expect(t).toContain('Page 1 of'); expect(t).toContain('SOURCE EASY CONTACTS'); expect(t).toContain('72995');
      expect(t).not.toContain(SUP.name); expect(t).not.toContain(SUP.city); expect(t.toUpperCase()).not.toContain('MANUFACTURER');
    }
    // China never gets the customer quote (identity + prices).
    for (const who of ['cs', 'ca']) expect((await e.call(who, 'GET', `/api/quotes/${e.q.id}/pdf`)).statusCode).toBe(403);
    // Another customer cannot fetch it.
    const other = await e.customer('Other', '9800000011', 'OtherCo');
    expect((await e.as(other.token, 'GET', `/api/portal/quotes/${e.q.id}/pdf`)).statusCode).toBe(404);

    // ON with two ticked fields.
    const sup = (await e.call('sa', 'GET', share)).json().data.candidates.find((c: any) => c.name === SUP.name);
    await e.call('sa', 'PUT', share, { enabled: true, supplierId: sup.id, fields: ['name', 'city'] });
    for (const t of [await portal(), await pub(), await staff('sa'), await mtPdf()]) {
      expect(t.toUpperCase()).toContain('MANUFACTURER DETAILS'); expect(t).toContain(SUP.name); expect(t).toContain(SUP.city);
      expect(t).not.toContain(SUP.wechat); expect(t).not.toContain(SUP.phone); expect(t).not.toContain(SUP.contact);
    }
    // Other India roles never see the supplier in a staff PDF, even while the customer does.
    for (const who of ['ia', 'is']) { const t = await staff(who); expect(t).not.toContain(SUP.name); expect(t.toUpperCase()).not.toContain('MANUFACTURER'); expect(t).toContain('Steel Bracket'); }

    // Changing the ticked fields is reflected immediately (PDFs are rendered per request, never cached).
    await e.call('sa', 'PUT', share, { enabled: true, supplierId: sup.id, fields: ['phone', 'contact'] });
    const swapped = await portal(); expect(swapped).toContain(SUP.phone); expect(swapped).toContain(SUP.contact); expect(swapped).not.toContain(SUP.name);
    // Revoke: gone again from the customer's PDF and from the already-issued link.
    await e.mt('PUT', share, { enabled: false });
    for (const t of [await portal(), await pub(), await staff('sa')]) { expect(t).not.toContain(SUP.phone); expect(t).not.toContain(SUP.contact); expect(t.toUpperCase()).not.toContain('MANUFACTURER'); }
  });
});

describe.skipIf(!HAS_TXT)('quote PDF renderer', () => {
  it('lays out multi-page content with photos (webp/png, broken file skipped), specs, Chinese text and ₹', async () => {
    const png = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#3377cc' } }).png().toBuffer();
    const webp = await sharp({ create: { width: 300, height: 500, channels: 3, background: '#cc7733' } }).webp().toBuffer();
    const photos = await preparePhotos([png, webp, Buffer.from('not an image')]);
    expect(photos).toHaveLength(2); expect(photos[0].subarray(0, 2).toString('hex')).toBe('ffd8');
    const pdf = await customerQuotePdf({ ref: 'SE-1', label: 'SE-1-Q1', product: '不锈钢支架 Steel Bracket', customer: 'Meera', cq, moq: '500 pcs', leadTime: '25 days', date: '05 Dec 2026', photos: [png, webp],
      description: 'Heavy duty bracket. '.repeat(40), category: 'Hardware', hsCode: '7326', requestedQty: '100 pcs',
      specs: Array.from({ length: 18 }, (_, i) => ({ k: `Spec ${i + 1}`, v: i === 0 ? '材质 304 不锈钢' : `Value ${i + 1}` })),
      manufacturer: [{ label: 'Manufacturer', value: '宁波工厂 Ningbo Works' }, { label: 'Phone', value: '+86 138' }], accountManager: { name: 'Asha', email: 'asha@x.in' } });
    const t = text(pdf);
    expect(t).toContain('不锈钢支架'); expect(t).toContain('304 不锈钢'); expect(t).toContain('宁波工厂'); expect(t).toContain('₹'); expect(t).toContain('HS code'); expect(t).toContain('7326');
    expect(t).toContain('Hardware'); expect(t).toContain('MOQ'); expect(t).toContain('asha@x.in'); expect(t).toMatch(/Page 2 of [2-9]/);
    // Without manufacturer: no block at all.
    const t2 = text(await customerQuotePdf({ ref: 'SE-1', label: 'SE-1-Q1', product: 'Plain', customer: null, cq, moq: null, leadTime: null, date: 'x', photos: [], manufacturer: [] }));
    expect(t2.toUpperCase()).not.toContain('MANUFACTURER'); expect(t2).toContain('Plain');
  });
});

describe.skipIf(!HAS_TXT)('quote PDF with a catalogue product linked to the request', () => {
  it('adds the product description, specs, HS code and photos; falls back gracefully without them', async () => {
    const e = await env();
    const out = process.env.QP_OUT;
    const pr = (await e.call('sa', 'POST', '/api/products', { title: 'Steel Bracket', summary: 'Heavy duty stainless steel bracket for shelving.', moq: 500, unit: 'pcs', leadTime: '25 days',
      specs: { material: '304 Stainless steel', finish: 'Powder coated', hs_code: '7326 9099' } })).json().data;
    const png = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#2f6fb0' } }).png().toBuffer();
    for (let i = 0; i < 2; i++) { const f = form({}, [{ name: 'p.png', data: png, type: 'image/png' }]); expect((await e.app.inject({ method: 'POST', url: `/api/products/${pr.id}/images`, ...f, headers: { ...f.headers, authorization: `Bearer ${e.tok.sa}` } })).statusCode).toBe(201); }
    await e.db.run('UPDATE leads SET catalog_product_id = ? WHERE id = ?', pr.id, e.lead.id);
    const r = await e.as(e.cust.token, 'GET', `/api/portal/quotes/${e.q.id}/pdf`);
    const t = text(r.rawPayload);
    expect(t).toContain('Heavy duty stainless steel bracket'); expect(t).toContain('Material'); expect(t).toContain('304 Stainless steel'); expect(t).toContain('7326 9099'); expect(t).toContain('HS code'); expect(t).toContain('500 pcs');
    expect(t).not.toContain(SUP.name);
    // Photos are embedded (two JPEGs from the product gallery).
    expect((r.rawPayload.toString('latin1').match(/\/Subtype \/Image/g) ?? []).length).toBeGreaterThanOrEqual(3); // logo + 2 product photos
    if (out) {
      const share = `/api/leads/${e.lead.id}/manufacturer-share`, sup = (await e.call('sa', 'GET', share)).json().data.candidates.find((c: any) => c.name === SUP.name);
      const { writeFileSync } = await import('node:fs');
      writeFileSync(join(out, 'quote-sharing-off.pdf'), r.rawPayload);
      await e.call('sa', 'PUT', share, { enabled: true, supplierId: sup.id, fields: ['name', 'contact', 'city', 'website'], extra: { website: 'https://ningbo.example' } });
      writeFileSync(join(out, 'quote-sharing-on.pdf'), (await e.as(e.cust.token, 'GET', `/api/portal/quotes/${e.q.id}/pdf`)).rawPayload);
      writeFileSync(join(out, 'quote-staff-india-sharing-on.pdf'), (await e.call('ia', 'GET', `/api/quotes/${e.q.id}/pdf`)).rawPayload);
    }
  });
});
