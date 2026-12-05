import { describe, expect, it } from 'vitest';
import { setup, PW } from './portal-helpers.js';
import { Cashfree, cashfreeConfigFromEnv, signCashfree } from '../src/cashfree.js';
import { PaymentSettings, seal, settingsKey, unseal } from '../src/payment-settings.js';

const DB_APP = 'TEST_DB_APP_1', DB_SECRET = 'cfsk_db_secret_ABCD1234', ENV_APP = 'TEST_ENV_APP', ENV_SECRET = 'cfsk_env_secret_ZZZZ9999';

/** Cashfree mock that checks the credentials: wrong keys → 401, unknown order → 404, otherwise in-memory orders. */
function authCashfree(env: Record<string, string> = {}) {
  const valid = new Map([[DB_APP, DB_SECRET], [ENV_APP, ENV_SECRET]]);
  const orders = new Map<string, any>(); const seen: { id: string; base: string }[] = [];
  const http = (async (url: string, init: any = {}) => {
    const json = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status, headers: { 'content-type': 'application/json' } });
    const id = init.headers?.['x-client-id'], sec = init.headers?.['x-client-secret'];
    seen.push({ id, base: url.split('/pg/')[0] });
    if (valid.get(id) !== sec) return json({ code: 'authentication_error', message: 'authentication Failed' }, 401);
    const m = /\/pg\/orders(?:\/([^/]+))?(\/payments)?$/.exec(url)!; const body = init.body ? JSON.parse(init.body) : null;
    if (init.method === 'POST' && !m[1]) { const o = { order_id: body.order_id, order_amount: body.order_amount, order_currency: 'INR', order_status: 'ACTIVE' }; orders.set(o.order_id, o); return json({ ...o, cf_order_id: 1, payment_session_id: `sess_${o.order_id}` }); }
    const o = orders.get(decodeURIComponent(m[1])); if (!o) return json({ code: 'order_not_found' }, 404);
    if (m[2]) return json([]);
    return json(o);
  }) as unknown as typeof fetch;
  return { cf: new Cashfree(cashfreeConfigFromEnv(env), http), orders, seen };
}

async function env(e: Record<string, string> = {}) {
  const cf = authCashfree(e);
  const t = await setup({ cashfree: cf.cf });
  await t.call('sa', 'POST', '/api/users', { email: 'mt@x.in', name: 'Market', role: 'MARKETPLACE_TEAM', password: PW });
  const mtTok = (await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'mt@x.in', password: PW } })).json().token;
  return { ...t, cf, mt: (m: any, u: string, p?: any) => t.as(mtTok, m, u, p) };
}

describe('payment key encryption', () => {
  it('AES-256-GCM round trip; tamper and a different server secret both fail; no plaintext in the ciphertext', () => {
    const k = settingsKey('x'.repeat(40)), s = seal(k, DB_SECRET);
    expect(s.startsWith('v1:')).toBe(true); expect(s).not.toContain(DB_SECRET);
    expect(unseal(k, s)).toBe(DB_SECRET);
    expect(seal(k, DB_SECRET)).not.toBe(s); // random IV
    const parts = s.split(':'); parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => unseal(k, parts.join(':'))).toThrow();
    expect(() => unseal(settingsKey('y'.repeat(40)), s)).toThrow();
  });
});

describe('Cashfree keys in admin settings', () => {
  it('super admin only; masked after save; test connection; coming-soon lifts once keys + fee are on; audit has no secrets', async () => {
    const t = await env();
    expect((await t.call('sa', 'GET', '/api/premium-sourcing/gateway')).json().data).toMatchObject({ active: 'razorpay', cashfree: { source: 'none', configured: false, secret: null }, razorpay: { source: 'none', configured: false } });
    // Marketplace Team: fees yes, keys no. India admin: no.
    expect((await t.mt('GET', '/api/premium-sourcing/settings')).statusCode).toBe(200);
    for (const who of ['mt', 'ia']) {
      const call = (m: any, u: string, p?: any) => (who === 'mt' ? t.mt(m, u, p) : t.call(who, m, u, p));
      expect((await call('GET', '/api/premium-sourcing/gateway')).statusCode).toBe(403);
      expect((await call('PUT', '/api/premium-sourcing/gateway', { mode: 'sandbox', appId: DB_APP, secretKey: DB_SECRET })).statusCode).toBe(403);
      expect((await call('POST', '/api/premium-sourcing/gateway/test', { appId: DB_APP, secretKey: DB_SECRET })).statusCode).toBe(403);
    }
    expect((await t.call('sa', 'PUT', '/api/premium-sourcing/gateway', { mode: 'sandbox', appId: DB_APP })).statusCode).toBe(400); // secret required

    // Test before saving: wrong key → clear error, never the secret.
    const bad = (await t.call('sa', 'POST', '/api/premium-sourcing/gateway/test', { mode: 'sandbox', appId: DB_APP, secretKey: 'cfsk_wrong_secret_1' })).json().data;
    expect(bad.ok).toBe(false); expect(bad.status).toBe(401); expect(JSON.stringify(bad)).not.toContain('cfsk_wrong');
    expect((await t.call('sa', 'POST', '/api/premium-sourcing/gateway/test', { mode: 'sandbox', appId: DB_APP, secretKey: DB_SECRET })).json().data.ok).toBe(true);

    const r = await t.call('sa', 'PUT', '/api/premium-sourcing/gateway', { mode: 'sandbox', appId: DB_APP, secretKey: DB_SECRET, webhookSecret: 'whsec_custom_5678' });
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain(DB_SECRET); expect(r.body).not.toContain('whsec_custom_5678');
    expect(r.json().data.cashfree).toMatchObject({ source: 'settings', configured: true, appId: DB_APP, secret: '•••• 1234', webhookSecret: '•••• 5678', webhookUsesSecret: false, updatedBy: 'Staff sa', mode: 'sandbox' });
    const row = await t.db.get<any>("SELECT * FROM payment_gateway_settings WHERE provider = 'cashfree'");
    expect(JSON.stringify(row)).not.toContain(DB_SECRET); expect(JSON.stringify(row)).not.toContain('whsec_custom_5678');
    // Saved keys test OK without re-sending the secret.
    expect((await t.call('sa', 'POST', '/api/premium-sourcing/gateway/test', {})).json().data.ok).toBe(true);

    // Keys alone do not put customers on Paid; the active gateway must be this provider, Paid must be selected, and a fee switched on.
    expect((await t.app.inject({ method: 'GET', url: '/api/public/premium' })).json().data).toMatchObject({ enabled: true, comingSoon: false, billingMode: 'free' });
    await t.call('sa', 'PUT', '/api/premium-sourcing/billing', { billingMode: 'paid' });
    expect((await t.app.inject({ method: 'GET', url: '/api/public/premium' })).json().data.billingMode).toBe('free'); // Razorpay is still the active gateway
    await t.call('sa', 'PUT', '/api/premium-sourcing/gateway/active', { provider: 'cashfree' });
    await t.call('sa', 'PUT', '/api/premium-sourcing/settings', { enabled: true, libraryFee: 999, sourcingFee: 2999, expressSurcharge: 0, gstPct: 18 });
    expect((await t.app.inject({ method: 'GET', url: '/api/public/premium' })).json().data).toMatchObject({ enabled: true, comingSoon: false, billingMode: 'paid', paymentMode: 'sandbox' });

    // Replace only the mode (secret kept); clear the custom webhook secret.
    const m = (await t.call('sa', 'PUT', '/api/premium-sourcing/gateway', { mode: 'production', clearWebhookSecret: true })).json();
    expect(m.data.cashfree).toMatchObject({ mode: 'production', secret: '•••• 1234', webhookSecret: null, webhookUsesSecret: true });
    expect(t.cf.cf.cfg.base).toBe('https://api.cashfree.com/pg');
    expect(m.history.map((h: any) => h.action)).toEqual(['UPDATED', 'ACTIVE', 'TESTED', 'CREATED', 'TESTED', 'TESTED']);
    const audit = JSON.stringify(await t.db.all('SELECT * FROM payment_gateway_audit'));
    expect(audit).not.toContain(DB_SECRET); expect(audit).not.toContain('whsec_custom'); expect(audit).not.toContain('cfsk_wrong');

    // Clear keys → customers stay on Free (Paid was selected, but keys are gone).
    expect((await t.call('sa', 'DELETE', '/api/premium-sourcing/gateway')).statusCode).toBe(400);
    expect((await t.call('sa', 'DELETE', '/api/premium-sourcing/gateway?confirm=1')).json().data.cashfree).toMatchObject({ source: 'none', configured: false });
    expect((await t.app.inject({ method: 'GET', url: '/api/public/premium' })).json().data).toMatchObject({ comingSoon: false, billingMode: 'free' });
  });

  it('DB keys take priority over env; clearing falls back to env; unreadable keys (secret rotated) fall back too', async () => {
    const t = await env({ CASHFREE_APP_ID: ENV_APP, CASHFREE_SECRET_KEY: ENV_SECRET, CASHFREE_ENV: 'sandbox' });
    expect((await t.call('sa', 'GET', '/api/premium-sourcing/gateway')).json().data.cashfree).toMatchObject({ source: 'env', appId: ENV_APP, secret: '•••• 9999', configured: true });
    await t.call('sa', 'PUT', '/api/premium-sourcing/gateway', { mode: 'sandbox', appId: DB_APP, secretKey: DB_SECRET });
    expect(t.cf.cf.cfg.appId).toBe(DB_APP);
    await t.call('sa', 'DELETE', '/api/premium-sourcing/gateway?confirm=1');
    expect(t.cf.cf.cfg.appId).toBe(ENV_APP); expect(t.cf.cf.cfg.secret).toBe(ENV_SECRET);
    await t.call('sa', 'PUT', '/api/premium-sourcing/gateway', { mode: 'sandbox', appId: DB_APP, secretKey: DB_SECRET });
    const other = authCashfree({ CASHFREE_APP_ID: ENV_APP, CASHFREE_SECRET_KEY: ENV_SECRET });
    const ps = new PaymentSettings(t.db, 'z'.repeat(40), other.cf);
    await ps.load();
    expect(other.cf.cfg.appId).toBe(ENV_APP);
    expect((await ps.view()).cashfree.unreadable).toBe(true);
  });

  it('orders and webhooks use the active DB keys (env secret no longer accepted)', async () => {
    const t = await env({ CASHFREE_APP_ID: ENV_APP, CASHFREE_SECRET_KEY: ENV_SECRET });
    await t.call('sa', 'PUT', '/api/premium-sourcing/gateway', { mode: 'sandbox', appId: DB_APP, secretKey: DB_SECRET });
    await t.call('sa', 'PUT', '/api/premium-sourcing/gateway/active', { provider: 'cashfree' });
    await t.call('sa', 'PUT', '/api/premium-sourcing/billing', { billingMode: 'paid' });
    await t.call('sa', 'PUT', '/api/premium-sourcing/settings', { enabled: true, libraryFee: 999, sourcingFee: 2999, expressSurcharge: 0, gstPct: 18 });
    const c = await t.customer('Ravi Buyer', '9822233344', 'RaviCo');
    const req = (await t.as(c.token, 'POST', '/api/portal/premium/requests', { product: 'Steel bottles', email: 'ravi@example.test' })).json().data;
    const pay = (await t.as(c.token, 'POST', `/api/portal/premium/requests/${req.id}/pay`, { purpose: 'INITIAL' })).json().data;
    expect(t.cf.seen.at(-1)!.id).toBe(DB_APP);
    t.cf.orders.get(pay.orderId).order_status = 'PAID';
    const hook = (secret: string) => { const raw = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: pay.orderId } } }), ts = String(Date.now());
      return t.app.inject({ method: 'POST', url: '/api/public/payments/cashfree/webhook', payload: raw, headers: { 'content-type': 'application/json', 'x-webhook-timestamp': ts, 'x-webhook-signature': signCashfree(secret, raw, ts) } }); };
    expect((await hook(ENV_SECRET)).statusCode).toBe(401);
    expect((await hook(DB_SECRET)).statusCode).toBe(200);
    expect((await t.as(c.token, 'GET', `/api/portal/premium/requests/${req.id}`)).json().data.paid).toBe(true);
    // A separate webhook secret, once saved, becomes the one that is checked.
    await t.call('sa', 'PUT', '/api/premium-sourcing/gateway', { webhookSecret: 'whsec_custom_5678' });
    expect((await hook(DB_SECRET)).statusCode).toBe(401);
    expect((await hook('whsec_custom_5678')).statusCode).toBe(200);
  });
});
