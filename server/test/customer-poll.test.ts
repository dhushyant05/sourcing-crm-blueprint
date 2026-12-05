import { describe, expect, it } from 'vitest';
import { setup, PW, SUP } from './portal-helpers.js';

/** A customer with one alert already in the inbox (quote sent) and the ability to trigger more (manufacturer shared). */
async function env() {
  const e = await setup();
  const cust = await e.customer('Meera Buyer', '9822233344', 'MeeraCo');
  const lead = (await e.call('ia', 'GET', '/api/records/leads')).json().data.find((l: any) => l.leadRef === cust.ref);
  await e.call('ia', 'POST', `/api/leads/${lead.id}/assign`, { office: 'CHINA', assignedTo: e.ids.cs });
  const q = (await e.call('cs', 'POST', `/api/leads/${lead.id}/quotes`, { newSupplier: SUP, product: 'Thing', unitPrice: '3', currency: 'CNY' })).json().data;
  await e.call('cs', 'POST', `/api/leads/${lead.id}/assign`, { office: 'INDIA' });
  await e.call('ia', 'PUT', `/api/quotes/${q.id}/customer`, { qty: 100, unitPrice: 50 });
  await e.call('ia', 'POST', `/api/quotes/${q.id}/status`, { status: 'SENT' });
  const poll = async (token: string, since?: string) => (await e.as(token, 'GET', `/api/portal/notifications/poll${since ? `?since=${encodeURIComponent(since)}` : ''}`));
  const share = async () => {
    const url = `/api/leads/${lead.id}/manufacturer-share`;
    const sup = (await e.call('sa', 'GET', url)).json().data.candidates.find((c: any) => c.name === SUP.name);
    return e.call('sa', 'PUT', url, { enabled: true, supplierId: sup.id, fields: ['name', 'city'] });
  };
  return { ...e, cust, lead, poll, share };
}

describe('customer background poll', () => {
  it('first call only returns a starting cursor (no backlog); later calls return only newer unread alerts', async () => {
    const e = await env();
    const first = (await e.poll(e.cust.token)).json().data;
    expect(first.data).toEqual([]);
    expect(first.unread).toBeGreaterThan(0);
    expect(first.push).toBe(true);
    expect(Date.parse(first.cursor)).not.toBeNaN();
    // Nothing is newer than the cursor.
    expect((await e.poll(e.cust.token, first.cursor)).json().data.data).toEqual([]);
    await new Promise((r) => setTimeout(r, 15));
    expect((await e.share()).statusCode).toBe(200);
    const next = (await e.poll(e.cust.token, first.cursor)).json().data;
    expect(next.data).toHaveLength(1);
    expect(next.data[0]).toMatchObject({ template: 'MANUFACTURER_SHARED', target: { kind: 'request', id: e.lead.id } });
    expect(Date.parse(next.cursor)).toBeGreaterThan(Date.parse(first.cursor));
    // Following the new cursor yields nothing more; the unread count includes both alerts.
    expect((await e.poll(e.cust.token, next.cursor)).json().data.data).toEqual([]);
    expect(next.unread).toBe(first.unread + 1);
    // Alerts the customer has already read are not returned.
    await e.as(e.cust.token, 'POST', '/api/portal/notifications/read-all');
    expect((await e.poll(e.cust.token, first.cursor)).json().data.data).toEqual([]);
  });

  it('respects the customer\'s App notifications choice (cursor still advances so turning it on never rings the backlog)', async () => {
    const e = await env();
    const first = (await e.poll(e.cust.token)).json().data;
    await e.as(e.cust.token, 'PUT', '/api/portal/me/notifications', { push: false });
    await new Promise((r) => setTimeout(r, 15));
    await e.share();
    const off = (await e.poll(e.cust.token, first.cursor)).json().data;
    expect(off.push).toBe(false);
    expect(off.data).toEqual([]);
    expect(Date.parse(off.cursor)).toBeGreaterThan(Date.parse(first.cursor));
  });

  it('is scoped to the authenticated customer, carries no supplier identity or prices, and ignores a bad cursor', async () => {
    const e = await env();
    const other = await e.customer('Other Buyer', '9800000055', 'OtherCo');
    const since = '2020-01-01T00:00:00.000Z';
    const mine = (await e.poll(e.cust.token, since)).json().data;
    expect(mine.data.length).toBeGreaterThan(0);
    const theirs = (await e.poll(other.token, since)).json().data;
    expect(theirs.data.every((n: any) => !mine.data.some((m: any) => m.id === n.id))).toBe(true);
    await e.share();
    const after = JSON.stringify((await e.poll(e.cust.token, since)).json().data);
    expect(after).not.toContain(SUP.name); // the supplier name is only in the reveal card, never in an alert
    expect(after).not.toContain('CNY');
    expect(after).not.toContain(SUP.wechat);
    // Garbage cursors are treated as "no cursor": nothing returned, no error.
    for (const bad of ['yesterday', "2020-01-01T00:00:00Z'; DROP TABLE x;--", '9999']) {
      const r = await e.poll(e.cust.token, bad); expect(r.statusCode).toBe(200); expect(r.json().data.data).toEqual([]);
    }
    // Staff tokens and anonymous callers are rejected.
    expect((await e.call('ia', 'GET', '/api/portal/notifications/poll')).statusCode).toBe(401);
    expect((await e.app.inject({ method: 'GET', url: '/api/portal/notifications/poll' })).statusCode).toBe(401);
    void PW;
  });
});
