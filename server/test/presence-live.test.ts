import { describe, expect, it } from 'vitest';
import { setup } from './portal-helpers.js';
import { MemoryBus } from '../src/bus.js';
import { CustomerPresence } from '../src/presence.js';

const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));

/** Opens a stream on a real socket and collects its text while `during` runs. */
async function stream(t: Awaited<ReturnType<typeof setup>>, path: string, token: string, during: () => Promise<void>) {
  const addr = await t.app.listen({ port: 0, host: '127.0.0.1' }).catch(() => `http://127.0.0.1:${(t.app.server.address() as any).port}`);
  const ac = new AbortController(); let text = '';
  const res = await fetch(`${addr}${path}`, { headers: { authorization: `Bearer ${token}` }, signal: ac.signal });
  const rd = res.body!.getReader(), dec = new TextDecoder();
  const pump = (async () => { try { for (;;) { const { value, done } = await rd.read(); if (done) break; text += dec.decode(value); } } catch { /* aborted */ } })();
  await wait(150); await during(); await wait(300); ac.abort(); await pump;
  return text;
}

describe('staff Online/Offline reaches the customer within seconds (pushed, not polled)', () => {
  it('the portal stream and the chat stream get a presence event the moment the desk flips', async () => {
    const t = await setup();
    const a = await t.customer('Asha Pres', '9000000401', 'PresCo');
    const portal = await stream(t, '/api/portal/stream', a.token, async () => {
      await t.call('ia', 'POST', '/api/chat/presence/heartbeat', {});            // desk comes online
      await t.call('ia', 'PUT', '/api/chat/presence', { status: 'away' });        // …goes away
      await t.call('ia', 'PUT', '/api/chat/presence', { status: 'available' });   // …and back
    });
    const evs = [...portal.matchAll(/event: presence\ndata: (.*)\n/g)].map((m) => JSON.parse(m[1]).online);
    expect(evs).toEqual([true, false, true]);
    const chat = await stream(t, '/api/portal/support/stream', a.token, async () => { await t.call('ia', 'PUT', '/api/chat/presence', { status: 'away' }); });
    expect(chat).toContain('"type":"presence","online":false');
    // No identity in it, and the public answer is never cached.
    expect((await t.app.inject({ method: 'GET', url: '/api/support/presence' })).headers['cache-control']).toBe('no-cache');
  });
});

describe('the support desk can see whether a customer is online', () => {
  it('a heartbeat makes the customer Online with a last-seen time; only the desk can read it; China never', async () => {
    const t = await setup();
    const a = await t.customer('Asha Seen', '9000000402', 'SeenCo');
    const b = await t.customer('Bina Seen', '9000000403', 'BinaSeen');
    const q = (who: string, ids: string[]) => t.call(who, 'GET', `/api/chat/customer-presence?ids=${ids.join(',')}`);

    let r = (await q('ia', [a.customerId, b.customerId])).json().data;
    expect(r[a.customerId]).toMatchObject({ online: false });

    const staffEvents = await stream(t, '/api/notifications/stream', t.tok.ia, async () => {
      expect((await t.as(a.token, 'POST', '/api/portal/presence/heartbeat')).statusCode).toBe(200);
    });
    expect(staffEvents).toContain(`"type":"cpresence","customerId":"${a.customerId}","online":true`);

    r = (await q('ia', [a.customerId, b.customerId])).json().data;
    expect(r[a.customerId].online).toBe(true);
    expect(Date.now() - Date.parse(r[a.customerId].lastSeenAt)).toBeLessThan(10_000);
    expect(r[b.customerId]).toMatchObject({ online: false, lastSeenAt: null }); // another customer is unaffected

    expect((await q('sa', [a.customerId])).json().data[a.customerId].online).toBe(true);
    expect((await q('ca', [a.customerId])).statusCode).toBe(404);   // China: never
    expect((await q('cs', [a.customerId])).statusCode).toBe(404);
    expect((await t.app.inject({ method: 'GET', url: `/api/chat/customer-presence?ids=${a.customerId}` })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'POST', url: '/api/portal/presence/heartbeat' })).statusCode).toBe(401);

    // China's live stream never receives the customer's presence events.
    const china = await stream(t, '/api/notifications/stream', t.tok.cs, async () => { await t.as(b.token, 'POST', '/api/portal/presence/heartbeat'); });
    expect(china).not.toContain('cpresence');
  });

  it('drops to Offline when the heartbeat stops (TTL) and announces it, keeping last seen', async () => {
    const t = await setup();
    const a = await t.customer('Asha Gone', '9000000404', 'GoneCo');
    const bus = new MemoryBus();
    const cp = new CustomerPresence(bus, t.db);
    const seen: Array<[string, boolean]> = [];
    cp.onChange = (id, on) => seen.push([id, on]);
    const user = (await t.db.get('SELECT id FROM customer_users WHERE customer_id = ?', a.customerId)) as any;
    await cp.beat(a.customerId, user.id); await cp.beat(a.customerId, user.id);
    expect(seen).toEqual([[a.customerId, true]]);                 // announced once, not on every beat
    expect((await cp.statuses([a.customerId]))[a.customerId].online).toBe(true);
    await bus.del(`se:presence:customer:${a.customerId}`);          // what the 75 s TTL does
    await cp.sweep();
    expect(seen).toEqual([[a.customerId, true], [a.customerId, false]]);
    const s = (await cp.statuses([a.customerId]))[a.customerId];
    expect(s.online).toBe(false);
    expect(s.lastSeenAt).not.toBeNull();
  });
});
