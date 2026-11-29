import { describe, expect, it } from 'vitest';
import { setup } from './portal-helpers.js';
import {
  AiSearch, loadAiConfig, normaliseQuery, parseIntent, parseRerank, rrf, packVec, unpackVec, normalise, productDoc, cleanText, DEFAULT_AI_MODEL, DEFAULT_EMBED_MODEL, DEFAULT_BASE_URL,
} from '../src/ai-search.js';

const SECRET = 'Ningbo Secret Factory';

/** Tiny deterministic "embedding": hashed bag of words, so similar texts have a high cosine. */
function embedText(t: string, dims = 64) {
  const v = new Array(dims).fill(0);
  for (const w of t.toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length > 2)) { let h = 0; for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) >>> 0; v[h % dims] += 1; }
  if (v.every((x) => x === 0)) v[0] = 1;
  return v;
}

interface Mock { calls: { url: string; body: any; headers: Record<string, string> }[]; chatReply: (system: string, user: any) => string | Error; embedFail: boolean; hang: boolean }
function mockFetch(m: Mock) {
  return async (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => {
    const body = JSON.parse(init.body);
    m.calls.push({ url, body, headers: init.headers });
    if (m.hang) await new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))));
    if (url.endsWith('/embeddings')) {
      if (m.embedFail) return { ok: false, status: 500, text: async () => '{}' };
      const inputs: string[] = Array.isArray(body.input) ? body.input : [body.input];
      return { ok: true, status: 200, text: async () => JSON.stringify({ data: inputs.map((t, index) => ({ index, embedding: embedText(t) })) }) };
    }
    const system = body.messages[0].content as string; const user = body.messages[1].content as string;
    const r = m.chatReply(system, user.startsWith('{') ? JSON.parse(user) : user);
    if (r instanceof Error) return { ok: false, status: 502, text: async () => 'bad gateway' };
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: r } }] }) };
  };
}
const isIntent = (system: string) => system.includes('convert a shopper');
const intentJson = (o: object = {}) => JSON.stringify({ language: 'English', englishQuery: 'stainless steel water bottle', keywords: ['bottle', 'steel'], attributes: [], category: null, priceMin: null, priceMax: 200, currency: 'INR', moqMax: 500, refinements: ['insulated bottle'], ...o });

async function env(extra: Partial<Mock> = {}, cfg: Record<string, unknown> = {}) {
  const mock: Mock = { calls: [], embedFail: false, hang: false,
    chatReply: (system, user) => isIntent(system) ? intentJson() : JSON.stringify({ ranked: user.products.map((p: any) => p.id), summary: 'Stainless steel water bottles under INR 200, MOQ up to 500', refinements: ['insulated bottle'] }), ...extra };
  const e = await setup({ aiSearch: { config: { enabled: true, apiKey: 'test-key', timeoutMs: 700, ratePerMin: 50, indexIntervalSec: 0, ...cfg }, fetch: mockFetch(mock) as any } });
  const mk = async (title: string, summary: string, patch: Record<string, unknown> = {}, publish = true) => {
    const p = (await e.call('sa', 'POST', '/api/products', { title, summary, moq: 100, unit: 'pcs', priceMode: 'RANGE', priceMin: 100, priceMax: 150, baseCurrency: 'INR', ...patch })).json().data;
    if (publish) expect((await e.call('sa', 'POST', `/api/products/${p.id}/publish`)).statusCode).toBe(200);
    return p as { id: string; slug: string };
  };
  const ai = (q: string, ip = '10.9.0.1', extraBody: object = {}) => e.app.inject({ method: 'POST', url: '/api/search/ai', remoteAddress: ip, payload: { q, ...extraBody } });
  const idx = async () => (await e.call('sa', 'POST', '/api/ai-search/rebuild')).statusCode;
  const waitIndexed = async (n: number, tries = 100) => { for (let i = 0; i < tries; i++) { const s = (await e.call('sa', 'GET', '/api/ai-search/index')).json().data; if (!s.running && s.indexed >= n) return s; await new Promise((r) => setTimeout(r, 30)); } throw new Error('index timeout'); };
  return { ...e, mock, mk, ai, idx, waitIndexed };
}

describe('pure helpers', () => {
  it('config: disabled without a key; defaults; env read only', () => {
    expect(loadAiConfig({ AI_SEARCH_ENABLED: 'true' }).enabled).toBe(false);
    expect(loadAiConfig({ OPENROUTER_API_KEY: 'k' }).enabled).toBe(false);
    const c = loadAiConfig({ AI_SEARCH_ENABLED: 'true', OPENROUTER_API_KEY: 'k' });
    expect(c).toMatchObject({ enabled: true, baseUrl: DEFAULT_BASE_URL, model: DEFAULT_AI_MODEL, embedModel: DEFAULT_EMBED_MODEL, embedBaseUrl: DEFAULT_BASE_URL, embedApiKey: 'k' });
    const d = loadAiConfig({ AI_SEARCH_ENABLED: '1', OPENROUTER_API_KEY: 'k', OPENROUTER_BASE_URL: 'https://x.test/v1/', EMBEDDINGS_BASE_URL: 'https://emb.test/v1', EMBEDDINGS_API_KEY: 'e', OPENROUTER_MODEL: 'm', OPENROUTER_EMBED_MODEL: 'em', AI_SEARCH_RATE_PER_MIN: '3' });
    expect(d).toMatchObject({ baseUrl: 'https://x.test/v1', embedBaseUrl: 'https://emb.test/v1', embedApiKey: 'e', model: 'm', embedModel: 'em', ratePerMin: 3 });
    expect(loadAiConfig({ AI_SEARCH_ENABLED: 'true', OPENROUTER_API_KEY: 'k', OPENROUTER_BASE_URL: 'javascript:alert(1)' }).baseUrl).toBe(DEFAULT_BASE_URL);
  });
  it('normalises queries', () => { expect(normaliseQuery('  Steel   BOTTLES\u0000  ')).toBe('steel bottles'); expect(normaliseQuery(42)).toBe(''); expect(normaliseQuery('x'.repeat(500))).toHaveLength(200); });
  it('parses and validates intent; rejects junk; strips URLs/markup', () => {
    const i = parseIntent('```json\n' + intentJson({ category: 'Kitchenware', keywords: ['bottle', '<b>steel</b>', 'https://evil.test/x', 'bottle'] }) + '\n```')!;
    expect(i.keywords).toEqual(['bottle', 'steel']); expect(i.priceMax).toBe(200); expect(i.currency).toBe('INR'); expect(i.moqMax).toBe(500); expect(i.category).toBe('Kitchenware');
    expect(parseIntent('not json')).toBeNull(); expect(parseIntent('[]')).toBeNull(); expect(parseIntent('{"keywords":[]}')).toBeNull();
    expect(parseIntent(JSON.stringify({ keywords: ['x1'], priceMax: -5, currency: 'EUR', moqMax: 'abc' }))).toMatchObject({ priceMax: null, currency: null, moqMax: null });
    expect(parseIntent(JSON.stringify({ keywords: ['a'], priceMin: 300, priceMax: 100 }))).toMatchObject({ priceMin: 100, priceMax: 300 });
    expect(parseIntent('{"keywords":["a"],"x":"' + 'y'.repeat(30000) + '"}')).toBeNull();
    expect(parseIntent(JSON.stringify({ keywords: ["'; DROP TABLE products;--"] }))!.keywords[0]).toContain('DROP'); // kept as plain text: only ever a bound parameter
  });
  it('rerank may only cite retrieved ids', () => {
    const allowed = new Set(['a', 'b', 'c']);
    const r = parseRerank(JSON.stringify({ ranked: ['b', 'zzz', 'a', 'b', { id: 'c' }, { id: 'evil' }, 7], summary: 'ok <script>', refinements: ['x'] }), allowed)!;
    expect(r.ranked).toEqual(['b', 'a', 'c']); expect(r.dropped).toBe(4); expect(r.summary).toBe('ok');
    expect(parseRerank('{"summary":"no ranked"}', allowed)).toBeNull(); expect(parseRerank('nope', allowed)).toBeNull();
  });
  it('RRF fuses ranked lists; vectors round-trip', () => {
    expect(rrf([['a', 'b', 'c'], ['c', 'a']])).toEqual(['a', 'c', 'b']);
    expect(rrf([[], ['x']])).toEqual(['x']);
    const v = normalise([3, 4, 0, 1.5]); const back = unpackVec(packVec(v)); expect(Array.from(back)).toEqual(Array.from(v));
  });
  it('the embedded document has public fields only', () => {
    const doc = productDoc({ title: 'Bottle', summary: 'Steel', specs: { Capacity: '750ml' }, moq: 100, unit: 'pcs', price_mode: 'RANGE', base_currency: 'INR', price_min: 100, price_max: 150, supplier_id: 's1', created_by: 'u1', cost_cny: 9 }, 'Kitchenware > Bottles', ['steel']);
    expect(doc).toContain('Capacity: 750ml'); expect(doc).toContain('Category: Kitchenware > Bottles'); expect(doc).toContain('INR 100-150'); expect(doc).not.toMatch(/s1|u1|supplier|cost/i);
    expect(cleanText('a\u0000b http://x.y <i>c</i>', 50)).toBe('a b c');
  });
});

describe('AI search (mocked OpenRouter)', () => {
  it('disabled: status reports disabled, search is plain keyword search, no model call', async () => {
    const e = await setup();
    const st = (await e.app.inject({ method: 'GET', url: '/api/search/ai/status' })).json();
    expect(st).toMatchObject({ enabled: false, rag: false });
    const p = (await e.call('sa', 'POST', '/api/products', { title: 'Steel bottle', summary: 'x', priceMode: 'GET_QUOTE' })).json().data;
    await e.call('sa', 'POST', `/api/products/${p.id}/publish`);
    const r = (await e.app.inject({ method: 'POST', url: '/api/search/ai', payload: { q: 'steel' } })).json();
    expect(r).toMatchObject({ enabled: false, aiUsed: false, fallback: 'disabled' }); expect(r.data).toHaveLength(1);
    expect((await e.app.inject({ method: 'GET', url: '/api/search/ai/suggest?q=ste' })).json()).toMatchObject({ enabled: false, data: [] });
    expect((await e.call('sa', 'POST', '/api/ai-search/rebuild')).statusCode).toBe(409);
  });
  it('enabled flag needs a key (config override cannot force it on)', async () => {
    const e = await setup({ aiSearch: { config: { enabled: true, apiKey: '' }, env: {} } });
    expect((await e.app.inject({ method: 'GET', url: '/api/search/ai/status' })).json().enabled).toBe(false);
  });

  it('RAG: indexes published products, hybrid retrieval, rerank, validated citations, public fields only', async () => {
    const t = await env();
    const cheap = await t.mk('Stainless steel water bottle 750ml', 'Vacuum insulated steel bottle', { priceMin: 120, priceMax: 150, moq: 300 });
    const pricey = await t.mk('Stainless steel water bottle premium', 'Gift grade steel bottle', { priceMin: 900, priceMax: 950, moq: 300 });
    const bigMoq = await t.mk('Steel water bottle bulk', 'Steel bottle for resale', { priceMin: 100, priceMax: 100, moq: 5000 });
    const other = await t.mk('Bamboo cutting board', 'Kitchen chopping board', { priceMin: 80, priceMax: 90 });
    const draft = await t.mk('Steel bottle draft', 'unpublished steel bottle', {}, false);
    // supplier identity lives in the DB but must never be embedded, prompted or returned
    await t.db.run(`INSERT INTO suppliers (id, name, catalog_consent, created_at) VALUES ('s-secret', ?, false, now())`, SECRET);
    await t.db.run(`UPDATE products SET supplier_id = 's-secret', created_by = 'creator-secret' WHERE id = ?`, cheap.id);
    expect((await t.app.inject({ method: 'GET', url: '/api/search/ai/status' })).json()).toMatchObject({ enabled: true, rag: false });
    expect(await t.idx()).toBe(202);
    const s = await t.waitIndexed(4);
    expect(s).toMatchObject({ published: 4, indexed: 4 });
    expect((await t.app.inject({ method: 'GET', url: '/api/search/ai/status' })).json()).toMatchObject({ enabled: true, rag: true });
    // unpublished products have no vector
    expect(await t.db.get('SELECT 1 FROM product_embeddings WHERE product_id = ?', draft.id)).toBeUndefined();
    // embedding calls carried only public text
    const embedCalls = t.mock.calls.filter((c) => c.url.endsWith('/embeddings'));
    expect(embedCalls.length).toBeGreaterThan(0);
    expect(JSON.stringify(embedCalls.map((c) => c.body))).not.toMatch(/Ningbo|secret|supplier/i);
    expect(embedCalls[0]!.body).toMatchObject({ model: DEFAULT_EMBED_MODEL, dimensions: 256 });

    t.mock.calls.length = 0;
    const res = await t.ai('Stainless steel water bottles under ₹200 MOQ 500');
    expect(res.statusCode).toBe(200);
    const j = res.json();
    expect(j).toMatchObject({ enabled: true, aiUsed: true, fallback: null });
    expect(j.understood).toContain('Stainless steel water bottles');
    const titles = j.data.map((p: any) => p.title);
    expect(titles).toEqual(['Stainless steel water bottle 750ml']); // premium (price), bulk (MOQ), board (not steel) are filtered; draft is unpublished
    expect(j.retrieval).toMatchObject({ mode: 'hybrid', rerank: 'llm' });
    expect(j.chips.map((c: any) => c.label)).toEqual(expect.arrayContaining(['bottle', 'under ₹200', 'MOQ ≤ 500']));
    expect(j.refinements).toEqual(['insulated bottle']);
    // privacy: nothing supplier-related in any prompt or in the response
    const wire = JSON.stringify(t.mock.calls.map((c) => c.body)) + res.body;
    expect(wire).not.toMatch(/Ningbo|secret|supplier_id|created_by|wx_secret/i);
    expect(j.data[0]).not.toHaveProperty('supplier'); expect(j.data[0]).not.toHaveProperty('supplierAvailable');
    // chat call carries only retrieved product texts + auth header goes to the configured base URL
    const chatCalls = t.mock.calls.filter((c) => c.url.endsWith('/chat/completions'));
    expect(chatCalls).toHaveLength(2); expect(chatCalls[0]!.url).toBe(`${DEFAULT_BASE_URL}/chat/completions`);
    expect(chatCalls[0]!.headers.authorization).toBe('Bearer test-key');
    expect(JSON.stringify(chatCalls[1]!.body)).not.toContain('Bamboo'); // not retrieved for this query (filtered / below similarity)
    void pricey; void bigMoq; void other;
  });

  it('drops product ids the model invents; only retrieved ids can be returned', async () => {
    const t = await env({ chatReply: (system, user) => isIntent(system) ? intentJson({ priceMax: null, moqMax: null }) : JSON.stringify({ ranked: ['not-a-real-id', ...(user.products as any[]).map((p) => p.id).reverse()], summary: 'x' }) });
    const a = await t.mk('Steel flask one', 'steel flask'); const b = await t.mk('Steel flask two', 'steel flask');
    const draft = await t.mk('Steel flask draft', 'steel flask', {}, false);
    await t.idx(); await t.waitIndexed(2);
    // a stale vector for an unpublished product must not leak either
    await t.db.run(`INSERT INTO product_embeddings (product_id, content_hash, model, dims, vec) SELECT ?, 'x', model, dims, vec FROM product_embeddings LIMIT 1`, draft.id);
    const j = (await t.ai('steel flask')).json();
    expect(j.data.map((p: any) => p.id).sort()).toEqual([a.id, b.id].sort());
    expect(j.retrieval.dropped).toBe(1);
  });

  it('caches the intent and rerank per normalised query (second search makes no model call)', async () => {
    const t = await env();
    await t.mk('Steel bottle', 'steel bottle'); await t.idx(); await t.waitIndexed(1);
    t.mock.calls.length = 0;
    expect((await t.ai('Steel  Bottle')).json().aiUsed).toBe(true);
    const first = t.mock.calls.length; expect(first).toBeGreaterThan(0);
    const again = (await t.ai('  steel bottle ')).json();
    expect(t.mock.calls.length).toBe(first); expect(again.retrieval.rerank).toBe('cache');
  });

  it('falls back to normal keyword search on model errors / bad output / timeout', async () => {
    for (const [name, extra] of [
      ['http error', { chatReply: () => new Error('502') }],
      ['bad json', { chatReply: () => 'sorry, I cannot do that' }],
      ['timeout', { hang: true }],
    ] as const) {
      const t = await env(extra as Partial<Mock>);
      await t.mk('Steel bottle', 'steel bottle');
      const j = (await t.ai('steel bottle')).json();
      expect(j, name).toMatchObject({ aiUsed: false, fallback: 'error' });
      expect(j.data.map((p: any) => p.title), name).toEqual(['Steel bottle']);
    }
  });

  it('degrades to keyword retrieval when embeddings fail, and to fused order when the rerank fails', async () => {
    let n = 0;
    const t = await env({ embedFail: true, chatReply: (system, user) => isIntent(system) ? intentJson({ priceMax: null, moqMax: null }) : (n++, new Error('x')) });
    await t.mk('Steel bottle', 'steel bottle'); await t.mk('Steel flask', 'steel flask');
    const j = (await t.ai('steel')).json();
    expect(j).toMatchObject({ aiUsed: true }); expect(j.retrieval).toMatchObject({ mode: 'keyword', rerank: 'fused' });
    expect(j.data).toHaveLength(2); expect(j.understood).toBeTruthy(); expect(n).toBe(1);
  });

  it('relaxes filters when nothing matches strictly, and reports it', async () => {
    const t = await env({ chatReply: (s, u) => isIntent(s) ? intentJson({ priceMax: 10, moqMax: null }) : JSON.stringify({ ranked: (u.products as any[]).map((p) => p.id) }) });
    await t.mk('Steel bottle', 'steel bottle', { priceMin: 100, priceMax: 120 });
    const j = (await t.ai('steel bottle under 10')).json();
    expect(j.data).toHaveLength(1); expect(j.retrieval.relaxed).toContain('price');
  });

  it('rate limits per IP (429), and caps uncached model calls (falls back)', async () => {
    const t = await env({}, { ratePerMin: 3 });
    await t.mk('Steel bottle', 'steel bottle');
    for (let i = 0; i < 3; i++) expect((await t.ai('steel bottle', '10.7.0.1')).statusCode).toBe(200);
    const blocked = await t.ai('steel bottle', '10.7.0.1');
    expect(blocked.statusCode).toBe(429); expect(blocked.json().code).toBe('rate');
    expect((await t.ai('steel bottle', '10.7.0.2')).statusCode).toBe(200); // another IP is unaffected
    const t2 = await env({}, { llmPerHour: 1 });
    await t2.mk('Steel bottle', 'steel bottle');
    expect((await t2.ai('steel bottle', '10.8.0.1')).json().aiUsed).toBe(true);
    const capped = (await t2.ai('copper kettle', '10.8.0.1')).json();
    expect(capped).toMatchObject({ aiUsed: false, fallback: 'limit' });
  });

  it('validates input', async () => {
    const t = await env();
    expect((await t.ai('a')).statusCode).toBe(400);
    expect((await t.app.inject({ method: 'POST', url: '/api/search/ai', payload: {} })).statusCode).toBe(400);
  });

  it('typeahead returns published product titles and active categories only', async () => {
    const t = await env();
    await t.mk('Steel bottle', 'x'); await t.mk('Steel hidden draft', 'x', {}, false);
    const j = (await t.app.inject({ method: 'GET', url: '/api/search/ai/suggest?q=steel', remoteAddress: '10.6.0.1' })).json();
    expect(j.enabled).toBe(true); expect(j.data.map((x: any) => x.label)).toEqual(['Steel bottle']);
  });

  it('index job: re-embeds changed products, removes vectors on unpublish, super admin only rebuild', async () => {
    const t = await env();
    const p = await t.mk('Steel bottle', 'steel bottle'); await t.mk('Bamboo board', 'board');
    expect((await t.call('ia', 'POST', '/api/ai-search/rebuild')).statusCode).toBe(403);
    expect((await t.call('ia', 'GET', '/api/ai-search/index')).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'POST', url: '/api/ai-search/rebuild' })).statusCode).toBe(401);
    const ai = new AiSearch({ db: t.db, bus: (t as any).bus ?? undefined as any, config: { enabled: true, apiKey: 'k', indexIntervalSec: 0 }, fetch: mockFetch(t.mock) as any });
    let r = await ai.indexRun(false); expect(r).toMatchObject({ embedded: 2, removed: 0, total: 2 });
    r = await ai.indexRun(false); expect(r.embedded).toBe(0); // unchanged: no API calls
    await t.call('sa', 'PATCH', `/api/products/${p.id}`, { summary: 'now copper' });
    r = await ai.indexRun(false); expect(r.embedded).toBe(1);
    await t.call('sa', 'POST', `/api/products/${p.id}/unpublish`);
    r = await ai.indexRun(false); expect(r).toMatchObject({ removed: 1, total: 1 });
    r = await ai.indexRun(true); expect(r.embedded).toBe(1); // forced rebuild
  });

  it('keeps the index fresh after staff publish/unpublish without a manual rebuild (debounced background job)', async () => {
    const t = await env();
    const p = await t.mk('Steel bottle', 'steel bottle');
    const s = await t.waitIndexed(1, 400); expect(s.indexed).toBe(1);
    await t.call('sa', 'POST', `/api/products/${p.id}/unpublish`);
    for (let i = 0; i < 100; i++) { if ((await t.call('sa', 'GET', '/api/ai-search/index')).json().data.indexed === 0 && !(await t.db.get('SELECT 1 FROM product_embeddings'))) break; await new Promise((r) => setTimeout(r, 100)); }
    expect(await t.db.get('SELECT 1 FROM product_embeddings')).toBeUndefined();
  }, 30000);
});
