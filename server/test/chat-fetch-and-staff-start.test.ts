import { describe, expect, it } from 'vitest';
import { setup } from './portal-helpers.js';

/** Live events published on the shared bus (what every open staff screen receives through the notifications stream). */
const watch = (bus: any) => { const seen: any[] = []; bus.subscribe('se:data', (d: any) => { seen.push(d); }); return seen; };
const leadOf = async (t: Awaited<ReturnType<typeof setup>>, ref: string) =>
  (await t.call('ia', 'GET', '/api/records/leads')).json().data.find((l: any) => l.leadRef === ref);

describe('chat: no event feedback loops ("Failed to fetch" flood)', () => {
  it('opening an existing lead chat, or marking a chat read twice, announces nothing new', async () => {
    const t = await setup();
    const a = await t.customer('Asha Chat', '9000000101', 'ChatCo');
    const lead = await leadOf(t, a.ref);
    const seen = watch(t.bus);
    const opened = (await t.call('ia', 'POST', `/api/leads/${lead.id}/chat`, {})).json().data;
    await new Promise((r) => setTimeout(r, 30));
    expect(opened.created).toBe(true);
    expect(seen.filter((e) => e.type === 'chat' && e.sub === 'opened')).toHaveLength(1);

    seen.length = 0;
    // The staff page opens the chat again on every visit: a read, not an announcement.
    for (let i = 0; i < 3; i++) expect((await t.call('ia', 'POST', `/api/leads/${lead.id}/chat`, {})).json().data.created).toBe(false);
    await t.call('ia', 'POST', `/api/leads/${lead.id}/chat/messages`, { content: 'hello team' });
    await new Promise((r) => setTimeout(r, 30));
    seen.length = 0;
    // First read after a new message may announce once; every later identical read must be silent.
    await t.call('ia', 'POST', `/api/chat/conversations/${opened.id}/read`, {});
    await t.call('ia', 'POST', `/api/chat/conversations/${opened.id}/read`, {});
    await t.call('ia', 'POST', `/api/chat/conversations/${opened.id}/read`, {});
    await new Promise((r) => setTimeout(r, 30));
    expect(seen.filter((e) => e.type === 'chat' && e.sub === 'read').length).toBeLessThanOrEqual(1);
    expect(seen.filter((e) => e.sub === 'opened')).toHaveLength(0);
  });

  it('customer portal stream does not relay staff chat open/read events for their lead', async () => {
    const t = await setup();
    const a = await t.customer('Asha Stream', '9000000102', 'StreamCo');
    const lead = await leadOf(t, a.ref);
    const conv = (await t.call('ia', 'POST', `/api/leads/${lead.id}/chat`, {})).json().data;
    await t.call('ia', 'POST', `/api/chat/conversations/${conv.id}/read`, {});
    const { text } = await t.sse(a.token, async () => {
      for (let i = 0; i < 4; i++) {
        await t.call('ia', 'POST', `/api/leads/${lead.id}/chat`, {});
        await t.call('ia', 'POST', `/api/chat/conversations/${conv.id}/read`, {});
      }
    });
    expect(text).not.toContain('event: change');
  });
});

describe('staff start a chat with a customer', () => {
  it('lands in that customer\'s own chat list (by authenticated customer id), notifies them, and nobody else sees it', async () => {
    const t = await setup();
    const a = await t.customer('Asha Owner', '9000000103', 'OwnerCo');
    const b = await t.customer('Bina Other', '9000000104', 'OtherCo');
    const lead = await leadOf(t, a.ref);

    // Customer A has an open stream before staff write (realtime delivery).
    const addr = await t.app.listen({ port: 0, host: '127.0.0.1' }).catch(() => `http://127.0.0.1:${(t.app.server.address() as any).port}`);
    const ac = new AbortController(); let live = '';
    const res = await fetch(`${addr}/api/portal/support/stream`, { headers: { authorization: `Bearer ${a.token}` }, signal: ac.signal });
    const rd = res.body!.getReader(), dec = new TextDecoder();
    const pump = (async () => { try { for (;;) { const { value, done } = await rd.read(); if (done) break; live += dec.decode(value); } } catch { /* aborted */ } })();
    await new Promise((r) => setTimeout(r, 150));

    const start = await t.call('ia', 'POST', '/api/chat/customer-conversations', { leadId: lead.id, message: 'Hello Asha, we have your quote ready.' });
    expect(start.statusCode).toBe(200);
    const cid = start.json().data.conversationId;
    await new Promise((r) => setTimeout(r, 200));
    ac.abort(); await pump;
    expect(live).toContain(cid); // streamed to the customer straight away, not after the 15 s refresh

    const listA = (await t.as(a.token, 'GET', '/api/portal/support/conversations')).json().data;
    expect(listA.map((c: any) => c.id)).toContain(cid);
    expect(listA.find((c: any) => c.id === cid).lastBody).toContain('quote ready');
    const convA = (await t.as(a.token, 'GET', `/api/portal/support/conversations/${cid}`)).json().data;
    expect(convA.messages.some((m: any) => /quote ready/.test(m.body ?? m.content ?? ''))).toBe(true);
    const inbox = (await t.as(a.token, 'GET', '/api/portal/notifications')).json();
    expect(JSON.stringify(inbox)).toContain('replied to your chat');

    // Ownership is the authenticated customer id: B sees nothing and cannot read it.
    expect((await t.as(b.token, 'GET', '/api/portal/support/conversations')).json().data.map((c: any) => c.id)).not.toContain(cid);
    expect((await t.as(b.token, 'GET', `/api/portal/support/conversations/${cid}`)).statusCode).toBe(404);

    // Second message reuses the same conversation; customer reply reaches the staff desk.
    const again = await t.call('ia', 'POST', '/api/chat/customer-conversations', { leadId: lead.id, message: 'Any questions?' });
    expect(again.json().data.conversationId).toBe(cid);
    expect(again.json().data.created).toBe(false);
    expect((await t.as(a.token, 'POST', `/api/portal/support/conversations/${cid}/messages`, { content: 'Yes, thanks' })).statusCode).toBe(200);
    const staffView = (await t.call('ia', 'GET', `/api/chat/conversations/${cid}`)).json().data;
    expect(JSON.stringify(staffView)).toContain('Yes, thanks');
  });

  it('is limited to desk staff, needs a message and a linked customer', async () => {
    const t = await setup();
    const a = await t.customer('Asha Perm', '9000000105', 'PermCo');
    const lead = await leadOf(t, a.ref);
    const body = { leadId: lead.id, message: 'hi' };
    expect((await t.call('cs', 'POST', '/api/chat/customer-conversations', body)).statusCode).toBe(404); // China never reaches customers
    expect((await t.call('ca', 'POST', '/api/chat/customer-conversations', body)).statusCode).toBe(404);
    expect((await t.app.inject({ method: 'POST', url: '/api/chat/customer-conversations', payload: body })).statusCode).toBe(401);
    expect((await t.as(a.token, 'POST', '/api/chat/customer-conversations', body)).statusCode).toBeGreaterThanOrEqual(401);
    expect((await t.call('ia', 'POST', '/api/chat/customer-conversations', { leadId: lead.id, message: '  ' })).statusCode).toBe(400);
    expect((await t.call('ia', 'POST', '/api/chat/customer-conversations', { message: 'x' })).statusCode).toBe(400);
    expect((await t.call('ia', 'POST', '/api/chat/customer-conversations', { customerId: '00000000-0000-0000-0000-000000000000', message: 'x' })).statusCode).toBe(404);
    // Client-supplied contact details are ignored: only the lead / customer record decides who receives it.
    const spoof = await t.call('ia', 'POST', '/api/chat/customer-conversations', { leadId: lead.id, message: 'to Asha only', email: 'bina@x.in', phone: '9000000104' });
    expect(spoof.statusCode).toBe(200);
  });
});
