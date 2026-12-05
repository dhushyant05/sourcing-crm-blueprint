import { describe, expect, it } from 'vitest';
import { setup, PW } from './portal-helpers.js';
import { integrationKey, safeMessage } from '../src/integrations.js';
import { seal, unseal, settingsKey } from '../src/payment-settings.js';
import { Notifier } from '../src/notify.js';

const KEY = 'sk-or-v1-SECRETKEY1234', EKEY = 'sk-embed-ZZZZ9999';
const json = (j: unknown, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(j), json: async () => j }) as any;
const vec = (n = 16) => Array.from({ length: n }, (_, i) => (i % 3) + 1);

/** OpenRouter-like mock that checks the key. */
function aiMock(valid = KEY) {
  const calls: { url: string; auth: string; body: any }[] = [];
  const f = async (url: string, init: any) => {
    const auth = String(init.headers.authorization ?? ''); const body = JSON.parse(init.body); calls.push({ url, auth, body });
    if (auth !== `Bearer ${valid}`) return json({ error: `bad key ${auth}` }, 401);
    if (url.endsWith('/embeddings')) return json({ data: (Array.isArray(body.input) ? body.input : [body.input]).map((_: string, index: number) => ({ index, embedding: vec() })) });
    return json({ choices: [{ message: { content: '{"ok":true}' } }] });
  };
  return { f, calls };
}
/** Generic HTTP mock for postmark / http email / SMS providers. */
function httpMock(fail: (url: string, init: any) => number = () => 200) {
  const calls: { url: string; init: any; body: string }[] = [];
  const f = async (url: string, init: any = {}) => { calls.push({ url, init, body: String(init.body ?? '') }); const s = fail(url, init); return json({ ok: s < 400, ErrorCode: 0 }, s); };
  return { f, calls };
}
function fakeSmtp(fail = false) {
  const sent: any[] = []; const opts: any[] = [];
  const smtp = (o: any) => { opts.push(o); return { sendMail: async (m: any) => { if (fail) throw new Error(`Invalid login: 535 Authentication failed for ${o.auth.user} pass=${o.auth.pass}`); sent.push(m); return {}; } }; };
  return { smtp, sent, opts };
}

async function env(extra: Record<string, unknown> = {}, ai = aiMock(), http = httpMock(), sm = fakeSmtp()) {
  const t = await setup({ aiSearch: { env: {}, fetch: ai.f as any, config: { indexIntervalSec: 0 } }, integrations: { fetch: http.f as any, smtp: sm.smtp as any }, ...extra });
  const put = (p: string, b: unknown) => t.call('sa', 'PUT', `/api/integrations/${p}`, b);
  const test = (p: string, b: unknown = {}) => t.call('sa', 'POST', `/api/integrations/${p}/test`, b);
  const view = async (p: string) => (await t.call('sa', 'GET', `/api/integrations/${p}`)).json().data;
  const regStatus = async () => (await t.app.inject({ method: 'GET', url: '/api/portal/auth/register/status' })).json().data;
  const aiStatus = async () => (await t.app.inject({ method: 'GET', url: '/api/search/ai/status' })).json();
  return { ...t, ai, http, sm, put, test, view, regStatus, aiStatus };
}
const noSecrets = (o: unknown, ...secrets: string[]) => { const s = JSON.stringify(o); for (const x of secrets) expect(s).not.toContain(x); };

describe('integration key encryption', () => {
  it('own HKDF label (differs from the payment key); round trip; not decryptable with the payment key', () => {
    const root = 'x'.repeat(40);
    expect(integrationKey(root).equals(settingsKey(root))).toBe(false);
    const s = seal(integrationKey(root), KEY);
    expect(s).not.toContain(KEY); expect(unseal(integrationKey(root), s)).toBe(KEY);
    expect(() => unseal(settingsKey(root), s)).toThrow();
  });
  it('safeMessage strips secrets and tokens', () => {
    expect(safeMessage(new Error(`boom ${KEY} Bearer abcdefgh12345678`), [KEY])).not.toMatch(/SECRETKEY|abcdefgh12345678/);
  });
});

describe('access control', () => {
  it('only the super admin: everyone else gets 403 on every endpoint; anonymous gets 401', async () => {
    const t = await env();
    for (const who of ['ia', 'is', 'ca', 'cs']) {
      for (const [m, u, p] of [['GET', '/api/integrations'], ['GET', '/api/integrations/email'], ['PUT', '/api/integrations/ai_search', { enabled: true, secrets: { apiKey: KEY } }], ['POST', '/api/integrations/email/test', { to: 'a@b.in' }], ['DELETE', '/api/integrations/sms?confirm=1']] as const)
        expect((await t.call(who, m, u, p as any)).statusCode, `${who} ${m} ${u}`).toBe(403);
    }
    expect((await t.app.inject({ method: 'GET', url: '/api/integrations' })).statusCode).toBe(401);
    const all = (await t.call('sa', 'GET', '/api/integrations')).json();
    expect(all.data.map((x: any) => x.provider)).toEqual(['mail_server', 'ai_search', 'email', 'support_email', 'sms']);
    expect(all.links[0].href).toBe('#/premium');
    expect((await t.call('sa', 'GET', '/api/integrations/nope')).statusCode).toBe(404);
  });
});

describe('AI search settings', () => {
  it('save key+endpoint+models → status flips to enabled with no restart; masked; blank keeps; audit has no secrets', async () => {
    const t = await env();
    expect((await t.aiStatus()).enabled).toBe(false);
    expect((await t.put('ai_search', { enabled: true, values: { model: 'm/x' } })).statusCode).toBe(400); // no key anywhere
    const r = await t.put('ai_search', { enabled: true, secrets: { apiKey: KEY, embedApiKey: EKEY }, values: { baseUrl: 'https://llm.example.com/v1/', model: 'acme/chat-1', embedModel: 'acme/embed-1', ratePerMin: 7, dailyCap: 500 } });
    expect(r.statusCode).toBe(200);
    const v = r.json().data;
    noSecrets(v, KEY, EKEY, 'SECRETKEY');
    expect(v.source).toBe('settings');
    expect(v.fields.find((f: any) => f.name === 'apiKey')).toMatchObject({ saved: true, masked: '•••• 1234', value: null });
    expect(v.fields.find((f: any) => f.name === 'baseUrl').value).toBe('https://llm.example.com/v1');
    expect(v.updatedBy).toBe('Staff sa');
    expect((await t.aiStatus()).enabled).toBe(true);
    // blank secret keeps the saved one; changing one field leaves the rest
    const r2 = await t.put('ai_search', { values: { model: 'acme/chat-2' }, secrets: { apiKey: '' } });
    expect(r2.json().data.fields.find((f: any) => f.name === 'apiKey').masked).toBe('•••• 1234');
    // invalid input
    expect((await t.put('ai_search', { values: { baseUrl: 'http://insecure.example.com' } })).statusCode).toBe(400);
    expect((await t.put('ai_search', { values: { ratePerMin: 0 } })).statusCode).toBe(400);
    // stored encrypted
    const row = await t.db.get<any>("SELECT * FROM integration_settings WHERE provider = 'ai_search'");
    noSecrets(row, KEY, EKEY);
    const audit = JSON.stringify(await t.db.all('SELECT * FROM integration_audit'));
    noSecrets(audit, KEY, EKEY, 'SECRETKEY', 'sk-or');
    expect((await t.view('ai_search')).history.length).toBeGreaterThanOrEqual(2);
    // switch off keeps the key but the UI disappears
    await t.put('ai_search', { enabled: false });
    expect((await t.aiStatus()).enabled).toBe(false);
    expect((await t.view('ai_search')).fields.find((f: any) => f.name === 'apiKey').saved).toBe(true);
  });

  it('DB settings override env; removing them (confirmed) falls back to env', async () => {
    const t = await env({ aiSearch: { env: { OPENROUTER_API_KEY: 'env-key-0000', AI_SEARCH_ENABLED: 'true', OPENROUTER_MODEL: 'env/model' }, fetch: aiMock('env-key-0000').f as any, config: { indexIntervalSec: 0 } } });
    const st = await t.aiStatus(); expect(st.enabled).toBe(true);
    expect((await t.view('ai_search'))).toMatchObject({ source: 'env', envConfigured: true });
    // a saved row (switched off) wins over env
    await t.put('ai_search', { enabled: false });
    expect((await t.aiStatus()).enabled).toBe(false);
    expect((await t.call('sa', 'DELETE', '/api/integrations/ai_search')).statusCode).toBe(400); // needs confirmation
    expect((await t.call('sa', 'DELETE', '/api/integrations/ai_search?confirm=1')).statusCode).toBe(200);
    expect((await t.aiStatus()).enabled).toBe(true); // env fallback again
  });

  it('test connection: sends one chat + one embeddings call with the saved key; wrong key → error without leaking it', async () => {
    const ai = aiMock();
    const t = await env({}, ai);
    expect((await t.test('ai_search')).json().data.ok).toBe(false); // nothing saved
    await t.put('ai_search', { enabled: true, secrets: { apiKey: KEY }, values: { baseUrl: 'https://llm.example.com/v1', model: 'acme/chat-1', embedModel: 'acme/embed-1' } });
    ai.calls.length = 0;
    const ok = (await t.test('ai_search')).json().data;
    expect(ok.ok).toBe(true); expect(ok.details.chat.ok && ok.details.embeddings.ok).toBe(true); expect(ok.details.embeddings.dims).toBe(16);
    expect(ai.calls.map((c) => c.url)).toEqual(['https://llm.example.com/v1/chat/completions', 'https://llm.example.com/v1/embeddings']);
    expect(ai.calls[0]!.body.model).toBe('acme/chat-1'); expect(ai.calls[1]!.body.model).toBe('acme/embed-1');
    expect(ai.calls[0]!.body.max_tokens).toBeLessThanOrEqual(16);
    const t2 = await env({}, aiMock('another-valid-key'));
    await t2.put('ai_search', { enabled: true, secrets: { apiKey: KEY } });
    const bad = (await t2.test('ai_search')).json().data;
    expect(bad.ok).toBe(false); expect(bad.message).toContain('HTTP 401'); noSecrets(bad, KEY, 'SECRETKEY', 'bad key');
  });

  it('a separate embeddings endpoint and key are used for embeddings only', async () => {
    const ai = aiMock(); const t = await env({}, ai);
    const emb = aiMock(EKEY);
    // route by host
    const t3 = await env({ aiSearch: { env: {}, fetch: (async (u: string, i: any) => (u.startsWith('https://emb.example.com') ? emb.f(u, i) : ai.f(u, i))) as any, config: { indexIntervalSec: 0 } } });
    await t3.put('ai_search', { enabled: true, secrets: { apiKey: KEY, embedApiKey: EKEY }, values: { embedBaseUrl: 'https://emb.example.com/v1' } });
    const r = (await t3.test('ai_search')).json().data;
    expect(r.ok).toBe(true); expect(emb.calls.length).toBe(1); expect(ai.calls.length).toBe(1);
    void t;
  });

  it('a changed server secret makes saved keys unreadable → env fallback + flag, never a crash', async () => {
    const t = await env();
    await t.put('ai_search', { enabled: true, secrets: { apiKey: KEY } });
    await t.db.run("UPDATE integration_settings SET secrets_enc = jsonb_build_object('apiKey', 'v1:AAAA:BBBB:CCCC') WHERE provider = 'ai_search'");
    const t2 = await env(); void t2;
    const { IntegrationSettings } = await import('../src/integrations.js');
    const s = new IntegrationSettings(t.db, 'y'.repeat(40)); await s.loadAll();
    expect(s.get('ai_search')).toBeNull();
    expect((await s.view('ai_search')).unreadable).toBe(true);
  });
});

describe('Email sending (registration codes + notifications)', () => {
  const smtp = { provider: 'smtp', fromAddress: 'no-reply@sourceeasy.in', smtpHost: 'smtp.example.com', smtpPort: 465, smtpUser: 'mailer@example.com' };
  it('SMTP: saved but NOT live until a test email succeeds; then registration OTP turns on and uses it', async () => {
    const t = await env();
    expect((await t.regStatus()).email).toBe(false);
    expect((await t.put('email', { values: smtp })).statusCode).toBe(400); // password missing
    const r = await t.put('email', { values: smtp, secrets: { smtpPass: 'app-pass-WXYZ' } });
    expect(r.statusCode).toBe(200); noSecrets(r.json().data, 'app-pass-WXYZ');
    expect(r.json().data).toMatchObject({ enabled: true, active: false, requiresTest: true });
    expect((await t.regStatus()).email).toBe(false);
    expect((await t.test('email', {})).json().data.ok).toBe(false); // needs a target
    const ok = (await t.test('email', { to: 'admin@x.in' })).json().data;
    expect(ok.ok).toBe(true); expect(ok.view.active).toBe(true); expect(t.sm.sent[0]).toMatchObject({ to: 'admin@x.in', from: '"Source Easy" <no-reply@sourceeasy.in>' });
    expect(t.sm.opts[0]).toMatchObject({ host: 'smtp.example.com', port: 465, secure: true, auth: { user: 'mailer@example.com', pass: 'app-pass-WXYZ' } });
    expect((await t.regStatus()).email).toBe(true); // no restart
    const g = await t.app.inject({ method: 'POST', url: '/api/portal/auth/register/otp/generate', remoteAddress: '10.7.0.1', payload: { channel: 'email', email: 'new@customer.in' } });
    expect(g.statusCode).toBe(200);
    const mail = t.sm.sent.at(-1); expect(mail.to).toBe('new@customer.in'); expect(mail.text).toMatch(/\d{6}/);
    // editing a field invalidates the test → live sender drops until re-tested
    await t.put('email', { values: { smtpHost: 'smtp2.example.com' } });
    expect((await t.view('email')).active).toBe(false); expect((await t.regStatus()).email).toBe(false);
    expect((await t.test('email', { to: 'admin@x.in' })).json().data.ok).toBe(true);
    expect((await t.regStatus()).email).toBe(true);
    // switching off turns registration off again; removing restores env (nothing) 
    await t.put('email', { enabled: false }); expect((await t.regStatus()).email).toBe(false);
    await t.put('email', { enabled: true }); expect((await t.regStatus()).email).toBe(true);
    expect((await t.call('sa', 'DELETE', '/api/integrations/email?confirm=1')).statusCode).toBe(200);
    expect((await t.regStatus()).email).toBe(false);
    noSecrets(JSON.stringify(await t.db.all('SELECT * FROM integration_audit')), 'app-pass-WXYZ');
  });
  it('SMTP failure: error shown without the password; registration stays off', async () => {
    const t = await env({}, aiMock(), httpMock(), fakeSmtp(true));
    await t.put('email', { values: smtp, secrets: { smtpPass: 'app-pass-WXYZ' } });
    const r = (await t.test('email', { to: 'admin@x.in' })).json().data;
    expect(r.ok).toBe(false); expect(r.message).toContain('Authentication failed'); noSecrets(r, 'app-pass-WXYZ');
    expect(r.view.tested.ok).toBe(false); expect((await t.regStatus()).email).toBe(false);
  });
  it('Postmark is no longer offered for Email sending', async () => {
    const t = await env();
    expect((await t.put('email', { values: { provider: 'postmark', fromAddress: 'hello@sourceeasy.in' }, secrets: { apiKey: 'pm-token-1111' } })).statusCode).toBe(400);
    const v = await t.view('email'); expect(v.fields.find((f: any) => f.name === 'provider').options).toEqual(['smtp', 'http']);
  });
  it('SMTP presets: Zoho Mail (India) by default, Google on request, custom needs a host', async () => {
    const sm = fakeSmtp(); const t = await env({}, aiMock(), httpMock(), sm);
    await t.put('email', { values: { provider: 'smtp', fromAddress: 'support@sourceeasy.in', smtpUser: 'support@sourceeasy.in' }, secrets: { smtpPass: 'zoho-app-pass-1' } });
    expect((await t.test('email', { to: 'a@b.in' })).json().data.ok).toBe(true);
    expect(sm.opts.at(-1)).toMatchObject({ host: 'smtp.zoho.in', port: 465, secure: true });
    await t.put('email', { values: { smtpPreset: 'google', smtpUser: 'team@gmail.com', fromAddress: 'team@gmail.com' }, secrets: { smtpPass: 'abcd efgh ijkl mnop' } });
    expect((await t.test('email', { to: 'a@b.in' })).json().data.ok).toBe(true);
    expect(sm.opts.at(-1)).toMatchObject({ host: 'smtp.gmail.com', port: 465, secure: true });
    await t.put('email', { values: { smtpPreset: 'google', smtpPort: 587, smtpSecurity: 'starttls' } });
    await t.test('email', { to: 'a@b.in' });
    expect(sm.opts.at(-1)).toMatchObject({ host: 'smtp.gmail.com', port: 587, secure: false, requireTLS: true });
    expect((await t.put('email', { enabled: true, values: { smtpPreset: 'custom', smtpHost: '' } })).statusCode).toBe(400);
  });
  it('HTTP API provider: bearer + JSON; needs https URL', async () => {
    const h = httpMock(); const t = await env({}, aiMock(), h);
    expect((await t.put('email', { values: { provider: 'http', fromAddress: 'a@b.in', apiUrl: 'http://x.example.com/send' }, secrets: { apiKey: 'http-key-2222' } })).statusCode).toBe(400);
    expect((await t.put('email', { values: { provider: 'http', fromAddress: 'a@b.in', apiUrl: 'https://mail.example.com/send' }, secrets: { apiKey: 'http-key-2222' } })).statusCode).toBe(200);
    expect((await t.test('email', { to: 'a@b.in' })).json().data.ok).toBe(true);
    expect(h.calls[0]!.url).toBe('https://mail.example.com/send'); expect(h.calls[0]!.init.headers.authorization).toBe('Bearer http-key-2222');
    expect(JSON.parse(h.calls[0]!.body)).toMatchObject({ to: 'a@b.in', from: 'a@b.in' });
  });
  it('customer notifications use the saved mailer too', async () => {
    let notifier: Notifier | null = null;
    const t = await env({ makeNotifier: (db: any) => (notifier = new Notifier(db)) });
    expect(notifier!.email.enabled).toBe(false);
    await t.put('email', { values: smtp, secrets: { smtpPass: 'app-pass-WXYZ' } });
    expect(notifier!.email.enabled).toBe(false); // untested
    await t.test('email', { to: 'admin@x.in' });
    expect(notifier!.email.enabled).toBe(true);
    await notifier!.email.send({ to: 'cust@x.in', subject: 'Hi', text: 'Body' });
    expect(t.sm.sent.at(-1)).toMatchObject({ to: 'cust@x.in', subject: 'Hi' });
  });
});

describe('Support email channel', () => {
  const cfg = { provider: 'postmark', customerAddress: 'support@sourceeasy.in', supplierAddress: 'suppliers@sourceeasy.in' };
  const SECRET = 'inbound-secret-0123456789abcdef';
  it('saved settings go live with no restart (inbound webhook, status); webhook URL read-only; test mail', async () => {
    const h = httpMock(); const t = await env({}, aiMock(), h);
    expect((await t.call('sa', 'GET', '/api/email/status')).json().data.enabled).toBe(false);
    expect((await t.app.inject({ method: 'POST', url: '/api/email/inbound', payload: {} })).statusCode).toBe(404);
    expect((await t.put('support_email', { enabled: true, values: cfg, secrets: { apiToken: 'pm-111111', inboundSecret: 'short' } })).statusCode).toBe(400);
    const r = await t.put('support_email', { enabled: true, values: cfg, secrets: { apiToken: 'pm-support-9999', inboundSecret: SECRET } });
    expect(r.statusCode).toBe(200); noSecrets(r.json().data, SECRET, 'pm-support-9999');
    expect(r.json().data.readonly.webhookUrl).toMatch(/\/api\/email\/inbound$/);
    const st = (await t.call('sa', 'GET', '/api/email/status')).json().data; expect(st.enabled).toBe(true); expect(st.outboundReady).toBe(true);
    expect((await t.app.inject({ method: 'POST', url: '/api/email/inbound', payload: {} })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'POST', url: '/api/email/inbound', headers: { authorization: `Bearer ${SECRET}` }, payload: {} })).statusCode).toBe(422); // authorised, empty payload
    const tr = (await t.test('support_email', { to: 'me@x.in' })).json().data;
    expect(tr.ok).toBe(true); expect(h.calls[0]!.init.headers['X-Postmark-Server-Token']).toBe('pm-support-9999');
    expect(JSON.parse(h.calls[0]!.body).From).toContain('support@sourceeasy.in');
    await t.put('support_email', { enabled: false });
    expect((await t.app.inject({ method: 'POST', url: '/api/email/inbound', headers: { authorization: `Bearer ${SECRET}` }, payload: {} })).statusCode).toBe(404);
    noSecrets(JSON.stringify(await t.db.all('SELECT * FROM integration_audit')), SECRET, 'pm-support-9999');
  });
  it('generic provider needs an https API URL', async () => {
    const t = await env();
    expect((await t.put('support_email', { enabled: true, values: { ...cfg, provider: 'generic' }, secrets: { apiToken: 'tok-123456', inboundSecret: SECRET } })).statusCode).toBe(400);
    expect((await t.put('support_email', { enabled: true, values: { ...cfg, provider: 'generic', apiUrl: 'https://mail.example.com/send' }, secrets: { apiToken: 'tok-123456', inboundSecret: SECRET } })).statusCode).toBe(200);
  });
});

describe('Mobile OTP / SMS', () => {
  const sms = (p: string) => ({ msg91: { provider: 'msg91', templateId: 'tpl1' }, '2factor': { provider: '2factor' }, fast2sms: { provider: 'fast2sms' }, twilio: { provider: 'twilio', twilioSid: 'AC123', twilioFrom: '+15550001111' } } as any)[p];
  const sec = (p: string) => (p === 'twilio' ? { twilioToken: 'tw-token-4321' } : { apiKey: 'sms-key-8888' });
  for (const p of ['msg91', '2factor', 'fast2sms', 'twilio']) {
    it(`${p}: off until enabled + a successful test SMS; mobile OTP then available; errors never leak the key`, async () => {
      const h = httpMock(); const t = await env({}, aiMock(), h);
      expect((await t.regStatus()).mobile).toBe(false);
      const r = await t.put('sms', { enabled: true, values: sms(p), secrets: sec(p) });
      expect(r.statusCode, r.body).toBe(200); noSecrets(r.json().data, 'sms-key-8888', 'tw-token-4321');
      expect((await t.regStatus()).mobile).toBe(false); // untested
      expect((await t.test('sms', { to: 'abc' })).json().data.ok).toBe(false);
      const ok = (await t.test('sms', { to: '9876543210' })).json().data;
      expect(ok.ok, JSON.stringify(ok)).toBe(true); expect(h.calls.length).toBe(1);
      const sent = h.calls[0]!.url + h.calls[0]!.body + JSON.stringify(h.calls[0]!.init.headers);
      expect(sent).toMatch(/9876543210|919876543210/);
      expect((await t.regStatus()).mobile).toBe(true);
      await t.put('sms', { enabled: false }); expect((await t.regStatus()).mobile).toBe(false);
    });
  }
  it('provider HTTP failure → test fails, redacted, stays off; incomplete settings rejected', async () => {
    const h = httpMock(() => 401); const t = await env({}, aiMock(), h);
    expect((await t.put('sms', { enabled: true, values: { provider: 'msg91' }, secrets: { apiKey: 'sms-key-8888' } })).statusCode).toBe(400); // template missing
    expect((await t.put('sms', { enabled: true, values: { provider: 'twilio', twilioSid: 'AC1' } })).statusCode).toBe(400);
    await t.put('sms', { enabled: true, values: sms('msg91'), secrets: sec('msg91') });
    const r = (await t.test('sms', { to: '9876543210' })).json().data;
    expect(r.ok).toBe(false); noSecrets(r, 'sms-key-8888'); expect((await t.regStatus()).mobile).toBe(false);
  });
  it('persists across a restart (loadAll) and keeps the tested flag', async () => {
    const h = httpMock(); const t = await env({}, aiMock(), h);
    await t.put('sms', { enabled: true, values: sms('2factor'), secrets: sec('2factor') }); await t.test('sms', { to: '9876543210' });
    const { IntegrationSettings } = await import('../src/integrations.js');
    const s = new IntegrationSettings(t.db, 'x'.repeat(40)); await s.loadAll();
    expect(s.get('sms')).toMatchObject({ enabled: true, active: true });
    void PW;
  });
});
