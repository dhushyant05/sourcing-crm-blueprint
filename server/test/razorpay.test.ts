import { describe, expect, it } from 'vitest';
import { setup } from './portal-helpers.js';
import { Razorpay, RazorpayError, razorpayConfigFromEnv, signRazorpayPayment, signRazorpayWebhook, verifyRazorpayPaymentSignature, verifyRazorpayWebhookSignature, razorpayOrderIdFromWebhook } from '../src/razorpay.js';

const KEY = 'rzp_test_ABCDEFGH12', SECRET = 'rzp_test_secret_ABCD9999', WEBHOOK = 'whsec_razorpay_test_1';

function fakeRazorpay() {
  const orders = new Map<string, { id: string; amount: number; currency: string; status: string; receipt?: string }>();
  const calls: { method: string; url: string; headers: any; body: any }[] = [];
  let n = 0;
  const http = (async (url: string, init: any = {}) => {
    const body = init.body ? JSON.parse(init.body) : null; calls.push({ method: init.method ?? 'GET', url, headers: init.headers, body });
    const json = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status, headers: { 'content-type': 'application/json' } });
    const auth = init.headers?.authorization ?? '';
    const want = 'Basic ' + Buffer.from(`${KEY}:${SECRET}`).toString('base64');
    if (auth !== want) return json({ error: { description: 'Authentication failed' } }, 401);
    if ((init.method ?? 'GET') === 'POST' && url.endsWith('/orders')) {
      const id = `order_TEST${++n}`;
      const o = { id, amount: body.amount, currency: body.currency ?? 'INR', status: 'created', receipt: body.receipt };
      orders.set(id, o); return json(o);
    }
    const m = /\/orders\/([^/]+)$/.exec(url);
    if (m) { const o = orders.get(decodeURIComponent(m[1])); return o ? json(o) : json({ error: { description: 'Not found' } }, 404); }
    return json({ error: { description: 'not mocked' } }, 404);
  }) as unknown as typeof fetch;
  const rzp = new Razorpay(razorpayConfigFromEnv({ RAZORPAY_KEY_ID: KEY, RAZORPAY_KEY_SECRET: SECRET, RAZORPAY_WEBHOOK_SECRET: WEBHOOK }), http);
  return { rzp, orders, calls, pay: (id: string, amount?: number) => { const o = orders.get(id)!; o.status = 'paid'; if (amount != null) o.amount = amount; } };
}

describe('Razorpay signatures', () => {
  it('verifies payment signatures (order_id|payment_id) and rejects forgeries', () => {
    const sig = signRazorpayPayment(SECRET, 'order_ABC', 'pay_XYZ');
    expect(verifyRazorpayPaymentSignature(SECRET, 'order_ABC', 'pay_XYZ', sig)).toBe(true);
    expect(verifyRazorpayPaymentSignature(SECRET, 'order_ABC', 'pay_OTHER', sig)).toBe(false);
    expect(verifyRazorpayPaymentSignature('other', 'order_ABC', 'pay_XYZ', sig)).toBe(false);
    expect(verifyRazorpayPaymentSignature(null, 'order_ABC', 'pay_XYZ', sig)).toBe(false);
    expect(verifyRazorpayPaymentSignature(SECRET, 'order_ABC', 'pay_XYZ', sig + '0')).toBe(false);
  });
  it('verifies webhook signatures on the raw body and extracts the order id', () => {
    const captured = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1', order_id: 'order_CAP' } } } });
    const paid = JSON.stringify({ event: 'order.paid', payload: { order: { entity: { id: 'order_PAID' } } } });
    const sig = signRazorpayWebhook(WEBHOOK, captured);
    expect(verifyRazorpayWebhookSignature(WEBHOOK, captured, sig)).toBe(true);
    expect(verifyRazorpayWebhookSignature(WEBHOOK, captured + ' ', sig)).toBe(false);
    expect(verifyRazorpayWebhookSignature(SECRET, captured, sig)).toBe(false);
    expect(razorpayOrderIdFromWebhook(captured)).toBe('order_CAP');
    expect(razorpayOrderIdFromWebhook(paid)).toBe('order_PAID');
  });
});

describe('Razorpay Orders API', () => {
  const cfg = razorpayConfigFromEnv({ RAZORPAY_KEY_ID: KEY, RAZORPAY_KEY_SECRET: SECRET });
  it('rejects amounts below 100 paise', () => {
    const rzp = new Razorpay(cfg, (async () => { throw new Error('should not call Razorpay'); }) as unknown as typeof fetch);
    expect(() => rzp.createOrder({ receipt: 'se-r', amountPaise: 99 })).toThrow(RazorpayError);
    try { rzp.createOrder({ receipt: 'se-r', amountPaise: 99 }); } catch (e) { expect(e).toMatchObject({ status: 400, message: 'Invalid payment amount' }); }
    expect(() => rzp.createOrder({ receipt: 'se-r', amountPaise: 99.5 } as any)).toThrow(RazorpayError);
  });
  it('maps Razorpay auth failures to 401 and other gateway errors to 500 without leaking secrets or bodies', async () => {
    const http = (status: number) => (async () => new Response(JSON.stringify({ error: { description: 'gateway-secret-should-not-leak' } }), { status, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
    const rzp401 = new Razorpay(cfg, http(401));
    await expect(rzp401.createOrder({ receipt: 'se-r', amountPaise: 99900 })).rejects.toMatchObject({ status: 401, message: 'Payment gateway authentication failed' });
    const rzp500 = new Razorpay(cfg, http(502));
    await expect(rzp500.createOrder({ receipt: 'se-r', amountPaise: 99900 })).rejects.toMatchObject({ status: 500, message: 'Payment gateway error' });
    try { await rzp500.createOrder({ receipt: 'se-r', amountPaise: 99900 }); } catch (e) {
      expect(String((e as Error).message)).not.toContain('gateway-secret');
      expect(String((e as Error).message)).not.toContain(SECRET);
    }
  });
});

describe('Razorpay keys and Source a product payments', () => {
  it('super admin saves masked keys, Test creates a 100-paise order, and a ₹999 payment is marked paid only after a verified webhook or signature + paid order', async () => {
    const f = fakeRazorpay();
    const t = await setup({ razorpay: f.rzp });
    const gw0 = (await t.call('sa', 'GET', '/api/premium-sourcing/gateway')).json().data;
    expect(gw0.active).toBe('razorpay');
    expect(gw0.razorpay).toMatchObject({ source: 'env', configured: true, keyId: KEY, secret: '•••• 9999' });

    const bad = (await t.call('sa', 'POST', '/api/premium-sourcing/gateway/razorpay/test', { keyId: KEY, secretKey: 'rzp_wrong_secret' })).json().data;
    expect(bad.ok).toBe(false); expect(bad.status).toBe(401); expect(JSON.stringify(bad)).not.toContain('rzp_wrong');
    expect((await t.call('sa', 'POST', '/api/premium-sourcing/gateway/razorpay/test', { keyId: KEY, secretKey: SECRET })).json().data.ok).toBe(true);
    expect(f.calls.some((c) => c.method === 'POST' && c.body?.amount === 100)).toBe(true);

    const saved = await t.call('sa', 'PUT', '/api/premium-sourcing/gateway/razorpay', { mode: 'test', keyId: KEY, secretKey: SECRET, webhookSecret: WEBHOOK });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).not.toContain(SECRET); expect(saved.body).not.toContain(WEBHOOK);
    expect(saved.json().data.razorpay).toMatchObject({ source: 'settings', configured: true, keyId: KEY, secret: '•••• 9999', webhookSecret: '•••• st_1', mode: 'test' });
    const row = await t.db.get<any>("SELECT * FROM payment_gateway_settings WHERE provider = 'razorpay'");
    expect(JSON.stringify(row)).not.toContain(SECRET); expect(JSON.stringify(row)).not.toContain(WEBHOOK);

    // Migration already set Source a product to Paid at ₹999; keys now lift the #65 guard.
    const pub = (await t.app.inject({ method: 'GET', url: '/api/public/premium' })).json().data;
    expect(pub).toMatchObject({ comingSoon: false, billingMode: 'paid', promo: null, paymentsOpeningSoon: false, fee: { from: 999, total: 999, gstPct: 0 }, gateway: 'razorpay' });
    expect(pub.services.FIND_SUPPLIER).toMatchObject({ retired: true, enabled: false });

    const c = await t.customer('Ravi Buyer', '9822233344', 'RaviCo');
    expect((await t.as(c.token, 'POST', '/api/portal/premium/requests', { serviceType: 'FIND_SUPPLIER', product: 'X', email: 'ravi@example.test' })).statusCode).toBe(410);
    const req = (await t.as(c.token, 'POST', '/api/portal/premium/requests', { product: 'Steel bottles', email: 'ravi@example.test' })).json().data;
    expect(req).toMatchObject({ serviceType: 'SOURCE_PRODUCT', status: 'AWAITING_PAYMENT', billingMode: 'paid', price: { total: 999 }, canPay: true });

    const pay = (await t.as(c.token, 'POST', `/api/portal/premium/requests/${req.id}/pay`, { purpose: 'INITIAL' })).json().data;
    expect(pay).toMatchObject({ gateway: 'razorpay', keyId: KEY, amount: 99900, total: 999, currency: 'INR', mode: 'test' });
    expect(pay.orderId).toMatch(/^order_/);
    expect(pay.order_id).toBe(pay.orderId);
    expect(pay.paymentSessionId).toBeNull();

    expect((await t.as(c.token, 'POST', `/api/portal/premium/requests/${req.id}/confirm-payment`, {})).statusCode).toBe(400);
    expect((await t.as(c.token, 'POST', `/api/portal/premium/requests/${req.id}/confirm-payment`, { razorpay_order_id: pay.orderId, razorpay_payment_id: 'pay_X', razorpay_signature: 'deadbeef' })).statusCode).toBe(400);
    expect((await t.as(c.token, 'GET', `/api/portal/premium/requests/${req.id}`)).json().data.status).toBe('AWAITING_PAYMENT');

    const hook = (secret: string, event: unknown) => {
      const raw = JSON.stringify(event);
      return t.app.inject({ method: 'POST', url: '/api/public/payments/razorpay/webhook', payload: raw, headers: { 'content-type': 'application/json', 'x-razorpay-signature': signRazorpayWebhook(secret, raw) } });
    };
    expect((await hook('wrong-secret', { event: 'payment.captured', payload: { payment: { entity: { order_id: pay.orderId, id: 'pay_1' } } } })).statusCode).toBe(401);
    // signed webhook while the order is still created → not paid
    expect((await hook(WEBHOOK, { event: 'payment.captured', payload: { payment: { entity: { order_id: pay.orderId, id: 'pay_1' } } } })).statusCode).toBe(200);
    expect((await t.as(c.token, 'GET', `/api/portal/premium/requests/${req.id}`)).json().data.status).toBe('AWAITING_PAYMENT');
    f.pay(pay.orderId, 100); // amount mismatch
    await hook(WEBHOOK, { event: 'order.paid', payload: { order: { entity: { id: pay.orderId } } } });
    expect((await t.as(c.token, 'GET', `/api/portal/premium/requests/${req.id}`)).json().data.status).toBe('AWAITING_PAYMENT');
    f.pay(pay.orderId, 99900);
    expect((await hook(WEBHOOK, { event: 'payment.captured', payload: { payment: { entity: { order_id: pay.orderId, id: 'pay_OK' } } } })).statusCode).toBe(200);
    expect((await hook(WEBHOOK, { event: 'order.paid', payload: { order: { entity: { id: pay.orderId } } } })).statusCode).toBe(200); // idempotent
    const after = (await t.as(c.token, 'GET', `/api/portal/premium/requests/${req.id}`)).json().data;
    expect(after).toMatchObject({ status: 'PAID', paid: true });
    expect((await t.db.all("SELECT kind FROM premium_events WHERE request_id = ? AND kind = 'PAID'", req.id)).length).toBe(1);

    // Checkout signature confirm is also accepted (already paid → stays paid).
    const sig = signRazorpayPayment(SECRET, pay.orderId, 'pay_OK');
    const conf = await t.as(c.token, 'POST', `/api/portal/premium/requests/${req.id}/confirm-payment`, { razorpay_order_id: pay.orderId, razorpay_payment_id: 'pay_OK', razorpay_signature: sig });
    expect(conf.statusCode).toBe(200);
    expect(conf.json().data.paymentStatus).toBe('PAID');
    expect((await t.as(c.token, 'POST', `/api/portal/premium/requests/${req.id}/confirm-payment`, { razorpay_order_id: pay.orderId, razorpay_payment_id: 'pay_OK', razorpay_signature: 'deadbeef' })).statusCode).toBe(400);

    expect((await t.app.inject({ method: 'GET', url: '/find-supplier', headers: { accept: 'text/html' } })).statusCode).toBe(301);
    expect((await t.app.inject({ method: 'GET', url: '/find-supplier' })).headers.location).toBe('/source-a-product');
  });
});
