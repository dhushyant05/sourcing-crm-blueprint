import { describe, expect, it } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { setup } from './portal-helpers.ts';
import { issueSupportChallenge } from '../src/support-chat.ts';
import { PushStore } from '../src/push.ts';
import { parseGoogleServices, parseServiceAccount } from '../src/push-settings.ts';

const SECRET = 'x'.repeat(40);
const challenge = () => issueSupportChallenge(SECRET, Date.now() - 5000);
const cookieHeader = (res: { headers: Record<string, any> }) => {
  const raw = res.headers['set-cookie'];
  for (const c of Array.isArray(raw) ? raw : raw ? [String(raw)] : []) { const m = /se_support_vid=([^;]+)/.exec(c); if (m) return { cookie: `se_support_vid=${m[1]}` }; }
  return {};
};
let ipN = 40;
async function guest(app: any, name: string) {
  const started = await app.inject({ method: 'POST', url: '/api/support/start', remoteAddress: `10.31.0.${ipN++}`,
    payload: { challenge: challenge(), name, email: `${name.replace(/\W/g, '').toLowerCase()}@test.example`, consent: true, message: 'Hello, need valves' } });
  expect(started.statusCode).toBeLessThan(300);
  return { cid: started.json().data.id as string, h: cookieHeader(started) };
}
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const SA = { type: 'service_account', project_id: 'se-test-proj', client_email: 'fcm@se-test-proj.iam.gserviceaccount.com', private_key: PEM, private_key_id: 'k1' };
const GS = { project_info: { project_number: '123456789', project_id: 'se-test-proj' }, client: [
  { client_info: { mobilesdk_app_id: '1:123456789:android:abc', android_client_info: { package_name: 'com.sourceeasy.customer' } }, api_key: [{ current_key: 'AIza-other' }] },
  { client_info: { mobilesdk_app_id: '1:123456789:android:staff', android_client_info: { package_name: 'com.sourceeasy.app' } }, api_key: [{ current_key: 'AIza-staff' }] },
] };

describe('support desk extras (claim, mute, waiting time, push settings)', () => {
  it('claim: a desk user picks up a chat, others see who has it and get 409; China cannot; release frees it', async () => {
    const { app, call } = await setup();
    const { cid } = await guest(app, 'Claim Guest');
    const c1 = await call('is', 'POST', `/api/chat/conversations/${cid}/claim`, {});
    expect(c1.statusCode).toBe(200);
    expect(c1.json().data.assignedToName).toBe('Staff is');
    const other = await call('ia', 'GET', `/api/chat/conversations/${cid}`);
    expect(other.json().data.assignedToName).toBe('Staff is');
    const row = (await call('ia', 'GET', '/api/chat/inboxes/inbox-customer-support/conversations')).json().data.find((c: any) => c.id === cid);
    expect(row.assignedToName).toBe('Staff is');
    const taken = await call('ia', 'POST', `/api/chat/conversations/${cid}/claim`, {});
    expect(taken.statusCode).toBe(409);
    expect(taken.json().assignedToName).toBe('Staff is');
    expect([403, 404]).toContain((await call('cs', 'POST', `/api/chat/conversations/${cid}/claim`, {})).statusCode);
    expect([403, 404]).toContain((await call('ca', 'POST', `/api/chat/conversations/${cid}/claim`, {})).statusCode);
    const rel = await call('is', 'POST', `/api/chat/conversations/${cid}/claim`, { release: true });
    expect(rel.json().data.assignedTo).toBeNull();
    expect((await call('ia', 'POST', `/api/chat/conversations/${cid}/claim`, {})).statusCode).toBe(200);
    // the claim history is a staff-only note, never shown to the customer
    const full = (await call('sa', 'GET', `/api/chat/conversations/${cid}`)).json().data.messages;
    expect(full.some((m: any) => /picked up this chat/.test(m.content) && m.visibility === 'staff_only')).toBe(true);
  });

  it('waitingSince: set by the visitor, cleared by a customer-visible reply (not by an internal note)', async () => {
    const { app, call } = await setup();
    const { cid, h } = await guest(app, 'Wait Guest');
    const get = async () => (await call('is', 'GET', `/api/chat/conversations/${cid}`)).json().data.waitingSince;
    expect(await get()).toBeTruthy();
    await call('is', 'POST', `/api/chat/conversations/${cid}/messages`, { content: 'checking stock', internal: true });
    expect(await get()).toBeTruthy();
    await call('is', 'POST', `/api/chat/conversations/${cid}/messages`, { content: 'Hi, we can help' });
    expect(await get()).toBeNull();
    await app.inject({ method: 'POST', url: '/api/support/messages', headers: h, payload: { content: 'Great, price?' } });
    const w = await get();
    expect(w).toBeTruthy();
    const row = (await call('is', 'GET', '/api/chat/inboxes/inbox-customer-support/conversations')).json().data.find((c: any) => c.id === cid);
    expect(row.waitingSince).toBe(w);
  });

  it('mute: a muted chat raises no notification for that user; unmute restores; assignment still notifies', async () => {
    const { app, call } = await setup();
    const { cid, h } = await guest(app, 'Mute Guest');
    const count = async (who: string) => ((await call(who, 'GET', '/api/notifications')).json().data as any[]).filter((n) => n.conversationId === cid).length;
    const m = await call('is', 'POST', `/api/chat/conversations/${cid}/mute`, { muted: true });
    expect(m.json().data.muted).toBe(true);
    expect((await call('is', 'GET', `/api/chat/conversations/${cid}`)).json().data.muted).toBe(true);
    const [is0, ia0] = [await count('is'), await count('ia')];
    await app.inject({ method: 'POST', url: '/api/support/messages', headers: h, payload: { content: 'Anyone?' } });
    expect(await count('is')).toBe(is0);
    expect(await count('ia')).toBe(ia0 + 1);
    await call('sa', 'POST', `/api/chat/conversations/${cid}/assign`, { userId: (await call('is', 'GET', '/api/me')).json().id });
    expect(await count('is')).toBe(is0 + 1);
    await call('is', 'POST', `/api/chat/conversations/${cid}/mute`, { muted: false });
    await app.inject({ method: 'POST', url: '/api/support/messages', headers: h, payload: { content: 'Hello again' } });
    expect(await count('is')).toBe(is0 + 2);
    expect([403, 404]).toContain((await call('cs', 'POST', `/api/chat/conversations/${cid}/mute`, { muted: true })).statusCode);
  });

  it('push settings: super admin only, validated, encrypted (private key never returned), app config, per-chat tag, China privacy', async () => {
    const calls: { url: string; body: string }[] = [];
    const http = (async (url: string, init: any) => {
      calls.push({ url, body: String(init.body) });
      if (url.includes('oauth2')) return new Response(JSON.stringify({ access_token: 'at', expires_in: 3600 }));
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    const env = await import('./fixtures.js').then((m) => m.testEnv(false));
    const push = new PushStore(env.db, undefined, http);
    const { buildApp } = await import('../src/app.js');
    const a2 = await buildApp({ ...env, push, jwtSecret: SECRET });
    const ids: Record<string, string> = {};
    for (const [e, r] of [['sa', 'SUPER_ADMIN'], ['is', 'INDIA_STAFF'], ['cs', 'CHINA_STAFF']] as const) ids[e] = (await env.users.create(`${e}@p.in`, `P ${e}`, r, 'correct-horse-battery')).id;
    const tok: Record<string, string> = {};
    for (const e of Object.keys(ids)) tok[e] = (await a2.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${e}@p.in`, password: 'correct-horse-battery' } })).json().token;
    const c2 = (who: string, method: any, url: string, payload?: any) => a2.inject({ method, url, payload, headers: { authorization: `Bearer ${tok[who]}` } });
    expect((await c2('is', 'GET', '/api/push/config')).json().data).toEqual({ enabled: false });
    expect((await c2('is', 'GET', '/api/settings/push')).statusCode).toBe(403);
    expect((await c2('is', 'PUT', '/api/settings/push', { serviceAccountJson: JSON.stringify(SA) })).statusCode).toBe(403);
    expect((await c2('sa', 'PUT', '/api/settings/push', { serviceAccountJson: '{nope' })).statusCode).toBe(400);
    expect((await c2('sa', 'PUT', '/api/settings/push', { serviceAccountJson: JSON.stringify({ type: 'x' }) })).json().code).toBe('serviceAccount');
    const mism = await c2('sa', 'PUT', '/api/settings/push', { serviceAccountJson: JSON.stringify(SA), googleServicesJson: JSON.stringify({ ...GS, project_info: { project_number: '1', project_id: 'other' } }) });
    expect(mism.json().code).toBe('project');
    const saved = await c2('sa', 'PUT', '/api/settings/push', { serviceAccountJson: JSON.stringify(SA), googleServicesJson: JSON.stringify(GS) });
    expect(saved.statusCode).toBe(200);
    const text = saved.body;
    expect(text).not.toContain('PRIVATE KEY');
    expect(text).not.toContain(PEM.slice(40, 80));
    expect(saved.json().data).toMatchObject({ configured: true, source: 'settings', projectId: 'se-test-proj', serviceAccountEmail: SA.client_email, clientConfigured: true });
    const row = await env.db.get<any>("SELECT secret_enc, webhook_enc FROM payment_gateway_settings WHERE provider = 'firebase'");
    expect(String(row.secret_enc)).toMatch(/^v1:/);
    expect(String(row.secret_enc)).not.toContain('PRIVATE');
    const cfg = (await c2('is', 'GET', '/api/push/config')).json().data;
    expect(cfg).toEqual({ enabled: true, apiKey: 'AIza-staff', appId: '1:123456789:android:staff', projectId: 'se-test-proj', messagingSenderId: '123456789' });
    const t = await c2('sa', 'POST', '/api/settings/push/test', {});
    expect(t.json().data.ok).toBe(true);
    // a chat alert goes out tagged per conversation; China gets ref + product only
    await c2('is', 'POST', '/api/devices', { token: 'tok-india' });
    await c2('cs', 'POST', '/api/devices', { token: 'tok-china' });
    calls.length = 0;
    const started = await a2.inject({ method: 'POST', url: '/api/support/start', remoteAddress: '10.31.9.1',
      payload: { challenge: challenge(), name: 'Push Guest', email: 'pg@test.example', consent: true, message: 'Secret message text' } });
    const cid = started.json().data.id;
    await new Promise((r) => setTimeout(r, 300));
    const sends = calls.filter((c) => c.url.includes('messages:send')).map((c) => JSON.parse(c.body).message);
    const india = sends.find((m) => m.token === 'tok-india');
    expect(india.android.notification.tag).toBe(`se-chat-${cid}`);
    expect(india.data.conversationId).toBe(cid);
    expect(sends.some((m) => m.token === 'tok-china')).toBe(false); // China never gets website-chat alerts
    // DELETE requires confirm; then off again
    expect((await c2('sa', 'DELETE', '/api/settings/push')).statusCode).toBe(400);
    expect((await c2('sa', 'DELETE', '/api/settings/push?confirm=1')).json().data.configured).toBe(false);
    expect((await c2('is', 'GET', '/api/push/config')).json().data.enabled).toBe(false);
    await a2.close();
  });

  it('parsers pick the staff app entry and reject the wrong files', () => {
    expect(parseGoogleServices(GS)?.appId).toBe('1:123456789:android:staff');
    expect(() => parseGoogleServices({ ...GS, client: [GS.client[0]] })).toThrow(/com\.sourceeasy\.app/);
    expect(parseServiceAccount(SA)?.project_id).toBe('se-test-proj');
    expect(() => parseServiceAccount({ ...SA, private_key: 'x' })).toThrow();
    expect(parseServiceAccount('')).toBeNull();
  });
});
