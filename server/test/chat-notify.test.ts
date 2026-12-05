import { describe, expect, it } from 'vitest';
import { setup } from './portal-helpers.js';

const leadOf = async (t: Awaited<ReturnType<typeof setup>>, ref: string) =>
  (await t.call('ia', 'GET', '/api/records/leads')).json().data.find((l: any) => l.leadRef === ref);
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));

describe('customer chat alerts: every staff message rings the bell', () => {
  it('each staff message / reply makes its own bell row, the poll returns them, only email/push are throttled', async () => {
    const t = await setup();
    const a = await t.customer('Asha Bell', '9000000301', 'BellCo');
    const lead = await leadOf(t, a.ref);
    const start0 = (await t.as(a.token, 'GET', '/api/portal/notifications/poll')).json().data; // fresh sign-in: cursor only
    expect(start0.data).toEqual([]);
    const inbox0 = (await t.as(a.token, 'GET', '/api/portal/notifications')).json().data;
    const base = inbox0.unread;
    await wait(20);

    const first = (await t.call('ia', 'POST', '/api/chat/customer-conversations', { leadId: lead.id, message: 'One: quote is ready' })).json().data;
    const cid = first.conversationId;
    await t.call('ia', 'POST', '/api/chat/customer-conversations', { leadId: lead.id, message: 'Two: any questions?' });
    await t.call('ia', 'POST', `/api/chat/conversations/${cid}/messages`, { content: 'Three: replying from the desk' });
    await t.call('ia', 'POST', `/api/chat/conversations/${cid}/messages`, { content: 'Four: and one more' });
    await wait();

    const inbox = (await t.as(a.token, 'GET', '/api/portal/notifications')).json().data;
    const chat = inbox.data.filter((n: any) => n.template === 'SUPPORT_REPLY');
    expect(chat).toHaveLength(4); // not one per 15 minutes
    expect(inbox.unread).toBe(base + 4);
    expect(chat.every((n: any) => n.target.kind === 'support' && n.target.id === cid)).toBe(true);
    expect(chat.map((n: any) => n.body).join(' ')).toContain('Four');

    // The app's background poll gets them too (with the same customer-safe fields).
    const poll = (await t.as(a.token, 'GET', `/api/portal/notifications/poll?since=${encodeURIComponent(start0.cursor)}`)).json().data;
    const pc = poll.data.filter((n: any) => n.template === 'SUPPORT_REPLY');
    expect(pc).toHaveLength(4);
    expect(pc[0].target).toEqual({ kind: 'support', id: cid });
    expect(poll.unread).toBe(base + 4);

    // Email / app-push rows stay throttled to one per chat per window.
    const out = await t.db.all("SELECT channel FROM notification_outbox WHERE template = 'SUPPORT_REPLY'");
    expect(out.filter((r: any) => r.channel === 'EMAIL')).toHaveLength(1);
    expect(out.filter((r: any) => r.channel === 'PUSH')).toHaveLength(1);

    // Opening that conversation reads its chat alerts (the bell no longer counts what they have seen).
    expect((await t.as(a.token, 'GET', `/api/portal/support/conversations/${cid}`)).statusCode).toBe(200);
    const after = (await t.as(a.token, 'GET', '/api/portal/notifications')).json().data;
    expect(after.unread).toBe(base);
  });

  it("the customer's own message never makes a customer alert, and another customer's chat never rings theirs", async () => {
    const t = await setup();
    const a = await t.customer('Asha Own', '9000000302', 'OwnCo');
    const b = await t.customer('Bina Own', '9000000303', 'BinaCo');
    const lead = await leadOf(t, a.ref);
    const cid = (await t.call('ia', 'POST', '/api/chat/customer-conversations', { leadId: lead.id, message: 'Hi Asha' })).json().data.conversationId;
    await wait();
    const bBefore = (await t.as(b.token, 'GET', '/api/portal/notifications')).json().data.unread;
    const aBefore = (await t.as(a.token, 'GET', '/api/portal/notifications')).json().data.unread;
    expect((await t.as(a.token, 'POST', `/api/portal/support/conversations/${cid}/messages`, { content: 'my own reply' })).statusCode).toBe(200);
    await wait();
    expect((await t.as(a.token, 'GET', '/api/portal/notifications')).json().data.unread).toBe(aBefore);
    expect((await t.as(b.token, 'GET', '/api/portal/notifications')).json().data.unread).toBe(bBefore);
    expect((await t.as(b.token, 'GET', `/api/portal/support/conversations/${cid}`)).statusCode).toBe(404);
  });

  it('the live stream tells the portal which chat events are from staff (they ring), never the customer\'s own', async () => {
    const t = await setup();
    const a = await t.customer('Asha Live', '9000000304', 'LiveCo');
    const lead = await leadOf(t, a.ref);
    const cid = (await t.call('ia', 'POST', '/api/chat/customer-conversations', { leadId: lead.id, message: 'Hello' })).json().data.conversationId;
    const addr = await t.app.listen({ port: 0, host: '127.0.0.1' }).catch(() => `http://127.0.0.1:${(t.app.server.address() as any).port}`);
    const ac = new AbortController(); let live = '';
    const res = await fetch(`${addr}/api/portal/support/stream`, { headers: { authorization: `Bearer ${a.token}` }, signal: ac.signal });
    const rd = res.body!.getReader(), dec = new TextDecoder();
    const pump = (async () => { try { for (;;) { const { value, done } = await rd.read(); if (done) break; live += dec.decode(value); } } catch { /* aborted */ } })();
    await wait(150);
    await t.call('ia', 'POST', `/api/chat/conversations/${cid}/messages`, { content: 'from staff' });
    await wait(150);
    await t.as(a.token, 'POST', `/api/portal/support/conversations/${cid}/messages`, { content: 'from me' });
    await wait(200); ac.abort(); await pump;
    const evs = live.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5))).filter((e) => e.sub === 'message');
    expect(evs.map((e) => e.staff)).toEqual([true, false]);
  });

  it('the chat unread endpoint counts only unread staff replies, survives a reload, and clears when the chat is opened', async () => {
    const t = await setup();
    const a = await t.customer('Asha Badge', '9000000305', 'BadgeCo');
    const b = await t.customer('Bina Badge', '9000000306', 'BinaBadge');
    const lead = await leadOf(t, a.ref);
    expect((await t.app.inject({ method: 'GET', url: '/api/portal/support/unread' })).statusCode).toBe(401);
    expect((await t.as(a.token, 'GET', '/api/portal/support/unread')).json().data.unread).toBe(0);

    const cid = (await t.call('ia', 'POST', '/api/chat/customer-conversations', { leadId: lead.id, message: 'First for the badge' })).json().data.conversationId;
    await t.call('ia', 'POST', `/api/chat/conversations/${cid}/messages`, { content: 'Second for the badge' });
    await wait();
    expect((await t.as(a.token, 'GET', '/api/portal/support/unread')).json().data).toEqual({ unread: 2 });
    // The inbox lists them too, and chatUnread is separate from the total (which can include quotes later).
    const inbox = (await t.as(a.token, 'GET', '/api/portal/notifications')).json().data;
    expect(inbox.chatUnread).toBe(2);
    expect((await t.as(b.token, 'GET', '/api/portal/support/unread')).json().data.unread).toBe(0); // another customer never sees this

    expect((await t.as(a.token, 'GET', `/api/portal/support/conversations/${cid}`)).statusCode).toBe(200);
    expect((await t.as(a.token, 'GET', '/api/portal/support/unread')).json().data.unread).toBe(0);
  });
});
