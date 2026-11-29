// Screenshot/dev server: the real app on in-memory PostgreSQL with sample products and a MOCKED OpenRouter (no network, no key).
import { buildApp } from '../src/app.js';
import { testEnv } from '../test/fixtures.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const embed = (t: string, dims = 64) => { const v = new Array(dims).fill(0); for (const w of t.toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length > 2)) { let h = 0; for (const c of w) h = (h * 31 + c.charCodeAt(0)) >>> 0; v[h % dims] += 1; } if (v.every((x) => x === 0)) v[0] = 1; return v; };
const delay = Number(process.env.MOCK_DELAY_MS ?? 0);
const fetchMock = async (url: string, init: { body: string }) => {
  if (delay) await new Promise((r) => setTimeout(r, delay));
  const body = JSON.parse(init.body);
  if (url.endsWith('/embeddings')) return { ok: true, status: 200, text: async () => JSON.stringify({ data: (Array.isArray(body.input) ? body.input : [body.input]).map((t: string, index: number) => ({ index, embedding: embed(t) })) }) };
  const sys = body.messages[0].content as string, user = body.messages[1].content as string;
  if (user === 'ping') return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }) }; // admin "Test connection"
  if (sys.includes('convert a shopper')) {
    const q = (user.split('Shopper query (data): ')[1] ?? '').replace(/^"|"$/g, '');
    const hindi = /[\u0900-\u097f]/.test(q);
    const price = /(?:under|below|₹)\s*₹?\s*(\d+)/i.exec(q) ?? /₹\s*(\d+)/.exec(q); const moq = /moq\s*(\d+)/i.exec(q);
    const eng = hindi ? 'stainless steel mixing bowls' : q.replace(/\s*(under|below)\s*₹?\s*\d+/i, '').replace(/moq\s*\d+/i, '').replace(/[,]/g, '').trim();
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify({
      language: hindi ? 'Hindi' : 'English', englishQuery: eng, keywords: eng.split(/\s+/).filter((w) => w.length > 2).slice(0, 4), attributes: [], category: /bowl|kitchen/i.test(eng) ? 'Kitchenware' : null,
      priceMin: null, priceMax: price ? Number(price[1]) : null, currency: price ? 'INR' : null, moqMax: moq ? Number(moq[1]) : null, refinements: ['silicone spatula set', 'cast iron skillet', 'glass storage jars'] }) } }] }) };
  }
  const ctx = JSON.parse(user);
  return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify({ ranked: ctx.products.map((p: any) => p.id), summary: `${ctx.englishQuery}, ranked by how closely each product matches`, refinements: ['silicone spatula set', 'cast iron skillet', 'glass storage jars'] }) } }] }) };
};

// Integrations demo (INTEG=1): nothing is pre-configured; AI/email/SMS/support settings are entered through the admin UI.
// Outgoing mail and SMS are mocked (nothing leaves this process); the fake SMTP server just records messages.
const INTEG = process.env.INTEG === '1';
const okFetch = async () => ({ ok: true, status: 200, text: async () => '{}', json: async () => ({}) });
const fakeSmtp = () => ({ sendMail: async () => ({}) });

const env = await testEnv(false);
await env.users.create('super@sourceeasy.in', 'Super Admin', 'SUPER_ADMIN', 'demo-password-1');
const uploadsDir = mkdtempSync(join(tmpdir(), 'se-ai-demo-'));
const app = await buildApp({ db: env.db, bus: env.bus, users: env.users, uploadsDir, jwtSecret: 'd'.repeat(40), webDir: new URL('../../web/dist', import.meta.url).pathname,
  ...(INTEG ? { aiSearch: { env: {}, config: { indexIntervalSec: 0, ratePerMin: 200 }, fetch: fetchMock as any }, integrations: { fetch: okFetch as any, smtp: fakeSmtp as any } }
    : { aiSearch: { config: { enabled: process.env.AI_ON !== '0', apiKey: 'demo', indexIntervalSec: 0, ratePerMin: 200 }, fetch: fetchMock as any } }) });
const tok = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'super@sourceeasy.in', password: 'demo-password-1' } })).json().token;
const h = { authorization: `Bearer ${tok}` };
await app.inject({ method: 'POST', url: '/api/catalog/samples/seed', headers: h });
await app.inject({ method: 'PATCH', url: '/api/catalog/settings', headers: h, payload: { homepageEnabled: true } });
if (process.env.AI_ON !== '0' && !INTEG) { await app.inject({ method: 'POST', url: '/api/ai-search/rebuild', headers: h }); await new Promise((r) => setTimeout(r, 1500)); }
await app.listen({ port: Number(process.env.PORT ?? 8098), host: '127.0.0.1' });
console.log('ai demo ready');
