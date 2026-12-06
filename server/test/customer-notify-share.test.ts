import { describe, expect, it } from 'vitest';
import { setup, PW, SUP } from './portal-helpers.js';

async function env() {
  const e = await setup();
  await e.call('sa', 'POST', '/api/users', { email: 'mt@x.in', name: 'Market', role: 'MARKETPLACE_TEAM', password: PW });
  const mtTok = (await e.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'mt@x.in', password: PW } })).json().token;
  const mt = (method: any, url: string, payload?: any) => e.as(mtTok, method, url, payload);
  const cust = await e.customer('Meera Buyer', '9822233344', 'MeeraCo');
  const lead = (await e.call('ia', 'GET', '/api/records/leads')).json().data.find((l: any) => l.leadRef === cust.ref);
  // China quotes with a supplier; India prices it and sends it to the customer.
  await e.call('ia', 'POST', `/api/leads/${lead.id}/assign`, { office: 'CHINA', assignedTo: e.ids.cs });
  const q = (await e.call('cs', 'POST', `/api/leads/${lead.id}/quotes`, { newSupplier: SUP, product: 'Thing', unitPrice: '3', currency: 'CNY' })).json().data;
  await e.call('cs', 'POST', `/api/leads/${lead.id}/assign`, { office: 'INDIA' });
  await e.call('ia', 'PUT', `/api/quotes/${q.id}/customer`, { qty: 100, unitPrice: 50 });
  await e.call('ia', 'POST', `/api/quotes/${q.id}/status`, { status: 'SENT' });
  return { ...e, mt, cust, lead, q };
}

describe('customer notification centre', () => {
  it('a quote sent back to the customer lands in their inbox with a deep link, and the dashboard asks them to review it', async () => {
    const e = await env();
    const inbox = (await e.as(e.cust.token, 'GET', '/api/portal/notifications')).json().data;
    const n = inbox.data.find((x: any) => x.template === 'QUOTE_READY');
    expect(n).toMatchObject({ reference: e.cust.ref, read: false, target: { kind: 'request', id: e.lead.id }, link: `#/r/${e.lead.id}` });
    expect((await e.as(e.cust.token, 'GET', '/api/portal/notifications/unread')).json().data.unread).toBe(inbox.unread);
    const dash = (await e.as(e.cust.token, 'GET', '/api/portal/dashboard')).json().data;
    expect(dash.summary.quotesToReview).toBe(1);
    expect(dash.actionNeeded.some((a: any) => a.kind === 'QUOTE' && a.target.id === e.lead.id)).toBe(true);
    expect(dash.cardLinks.quotesToReview).toEqual({ filter: 'quotes', target: { kind: 'request', id: e.lead.id } });
    expect(dash.cardLinks.awaitingAction).toEqual({ filter: 'action', target: { kind: 'request', id: e.lead.id } });
    // A second quote waiting → cards go to the filtered list, not a single request.
    await e.call('ia', 'POST', `/api/leads/${e.lead.id}/assign`, { office: 'CHINA', assignedTo: e.ids.cs });
    const q2 = (await e.call('cs', 'POST', `/api/leads/${e.lead.id}/quotes`, { newSupplier: { ...SUP, name: 'Other Mill' }, product: 'Thing 2', unitPrice: '4', currency: 'CNY' })).json().data;
    await e.call('cs', 'POST', `/api/leads/${e.lead.id}/assign`, { office: 'INDIA' });
    await e.call('ia', 'PUT', `/api/quotes/${q2.id}/customer`, { qty: 80, unitPrice: 60 });
    await e.call('ia', 'POST', `/api/quotes/${q2.id}/status`, { status: 'SENT' });
    const dash2 = (await e.as(e.cust.token, 'GET', '/api/portal/dashboard')).json().data;
    expect(dash2.summary.quotesToReview).toBe(2);
    expect(dash2.cardLinks.quotesToReview).toEqual({ filter: 'quotes', target: null });
    // The customer-facing payloads never carry supplier identity or China prices.
    expect(JSON.stringify(inbox)).not.toContain(SUP.name);
    expect(JSON.stringify(dash)).not.toContain(SUP.name);
    expect(JSON.stringify(dash)).not.toContain('CNY');
    // Staff tokens cannot read the customer inbox.
    expect((await e.call('ia', 'GET', '/api/portal/notifications')).statusCode).toBe(401);
  });
});

describe('manufacturer details reveal', () => {
  it('off by default; only super admin / Marketplace Team toggle it; snapshot of chosen fields; audit + revoke; customer notified; never public', async () => {
    const e = await env();
    const url = `/api/leads/${e.lead.id}/manufacturer-share`;
    // Default: off, customer sees nothing.
    expect((await e.as(e.cust.token, 'GET', `/api/portal/requests/${e.lead.id}`)).json().data.manufacturer).toBeNull();
    // India staff: status only (no supplier identity); China: no details either; neither may toggle.
    const ind = (await e.call('ia', 'GET', url)).json().data;
    expect(ind).toMatchObject({ enabled: false, canToggle: false });
    expect(ind).not.toHaveProperty('candidates');
    expect(JSON.stringify(ind)).not.toContain(SUP.name);
    for (const who of ['ia', 'is', 'cs', 'ca']) expect((await e.call(who, 'PUT', url, { enabled: true })).statusCode).toBe(403);
    // Super admin sees candidates and shares two fields.
    const sa = (await e.call('sa', 'GET', url)).json().data;
    expect(sa.canToggle).toBe(true);
    const sup = sa.candidates.find((c: any) => c.name === SUP.name);
    expect(sup).toBeTruthy();
    expect((await e.call('sa', 'PUT', url, { enabled: true, supplierId: sup.id, fields: [] })).statusCode).toBe(400);
    const on = (await e.call('sa', 'PUT', url, { enabled: true, supplierId: sup.id, fields: ['name', 'city', 'website'], extra: { website: 'https://ningbo.example' } })).json().data;
    expect(on).toMatchObject({ enabled: true, fields: ['name', 'city', 'website'] });
    const cv = (await e.as(e.cust.token, 'GET', `/api/portal/requests/${e.lead.id}`)).json().data.manufacturer;
    expect(cv.details.map((d: any) => d.field)).toEqual(['name', 'city', 'website']);
    expect(JSON.stringify(cv)).toContain(SUP.name);
    expect(JSON.stringify(cv)).not.toContain(SUP.wechat); // only the chosen fields
    expect(JSON.stringify(cv)).not.toContain(SUP.phone);
    const inbox = (await e.as(e.cust.token, 'GET', '/api/portal/notifications')).json().data.data;
    expect(inbox.filter((n: any) => n.template === 'MANUFACTURER_SHARED')).toHaveLength(1);
    // Re-saving the same share does not notify again.
    await e.call('sa', 'PUT', url, { enabled: true, supplierId: sup.id, fields: ['name', 'city', 'website'], extra: { website: 'https://ningbo.example' } });
    expect((await e.as(e.cust.token, 'GET', '/api/portal/notifications')).json().data.data.filter((n: any) => n.template === 'MANUFACTURER_SHARED')).toHaveLength(1);
    // Another customer cannot see it; public catalog/search never carries it.
    const other = await e.customer('Other', '9800000011', 'OtherCo');
    expect((await e.as(other.token, 'GET', `/api/portal/requests/${e.lead.id}`)).statusCode).toBe(404);
    const pub = await e.app.inject({ method: 'GET', url: '/api/public/catalog/products' });
    expect(pub.body).not.toContain(SUP.name);
    // India still never sees the supplier through the share endpoint.
    expect(JSON.stringify((await e.call('is', 'GET', url)).json().data)).not.toContain(SUP.name);
    // Marketplace Team may update and revoke; audit trail records every change.
    const off = (await e.mt('PUT', url, { enabled: false })).json().data;
    expect(off).toMatchObject({ enabled: false, details: null });
    expect(off.audit.map((a: any) => a.action)).toEqual(['REVOKED', 'SHARED']);
    expect(off.audit[0].by).toBe('Market');
    expect((await e.as(e.cust.token, 'GET', `/api/portal/requests/${e.lead.id}`)).json().data.manufacturer).toBeNull();
  });
});

describe('Marketplace Team visibility', () => {
  it('sees customer and supplier details read-only; China still never sees customers, India never suppliers', async () => {
    const e = await env();
    const cust = await e.mt('GET', `/api/leads/${e.lead.id}/customer`);
    expect(cust.statusCode).toBe(200);
    expect(JSON.stringify(cust.json())).toContain('9822233344');
    const sups = await e.mt('GET', '/api/suppliers');
    expect(sups.statusCode).toBe(200);
    expect(JSON.stringify(sups.json())).toContain(SUP.name);
    const quotes = (await e.mt('GET', `/api/leads/${e.lead.id}/quotes`)).json().data;
    expect(JSON.stringify(quotes)).toContain(SUP.name);
    // Read-only: no lead/quote/order writes.
    expect((await e.mt('POST', `/api/quotes/${e.q.id}/status`, { status: 'ACCEPTED' })).statusCode).toBe(403);
    expect((await e.mt('POST', `/api/leads/${e.lead.id}/assign`, { office: 'CHINA' })).statusCode).toBe(403);
    expect((await e.mt('PUT', `/api/quotes/${e.q.id}/customer`, { qty: 1, unitPrice: 1 })).statusCode).toBe(403);
    // Unchanged walls for the office roles.
    expect((await e.call('cs', 'GET', `/api/leads/${e.lead.id}/customer`)).statusCode).toBe(403);
    expect(JSON.stringify((await e.call('cs', 'GET', `/api/leads/${e.lead.id}/quotes`)).json())).not.toContain('9822233344');
    expect((await e.call('is', 'GET', '/api/suppliers')).statusCode).toBe(403);
    expect(JSON.stringify((await e.call('is', 'GET', `/api/leads/${e.lead.id}/quotes`)).json())).not.toContain(SUP.name);
  });
});
