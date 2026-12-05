import { describe, expect, it } from 'vitest';
import { setup, PW } from './portal-helpers.js';
import { MemoryBus } from '../src/bus.js';
import { OtpService, otpConfigFromEnv, otpEmail, emailOtpFromEnv, smsOtpFromEnv, type OtpSender } from '../src/otp.js';
import { Cashfree, cashfreeConfigFromEnv, signCashfree, verifyCashfreeSignature } from '../src/cashfree.js';
import { priceFor, topUpFor, cleanFeeInput, billingState, PAYMENTS_OPENING_SOON, type FeeVersion } from '../src/premium-sourcing.js';
import { verifyRazorpayPaymentSignature, verifyRazorpayWebhookSignature, signRazorpayPayment, signRazorpayWebhook, razorpayOrderIdFromWebhook, Razorpay, razorpayConfigFromEnv } from '../src/razorpay.js';

const SECRET = 'cf_test_secret_key_123';
/** Captures codes instead of sending them. */
function captureSender(): OtpSender & { last: Map<string, string> } {
  const last = new Map<string, string>();
  return { enabled: true, name: 'test', last, async send(to, code) { last.set(to, code); } };
}
function otpWith(opts: { now?: () => number; mobile?: boolean } = {}) {
  const email = captureSender(), sms = captureSender();
  const cfg = { ...otpConfigFromEnv({}), mobileEnabled: !!opts.mobile };
  return { svc: new OtpService(new MemoryBus(), 'otp-secret', cfg, email, opts.mobile ? sms : { ...sms, enabled: false }, opts.now), email, sms, bus: undefined };
}

/** In-memory Cashfree sandbox: POST /orders, GET /orders/:id, GET /orders/:id/payments, POST refunds. */
function fakeCashfree() {
  const orders = new Map<string, { order_id: string; order_amount: number; order_currency: string; order_status: string }>();
  const calls: { method: string; url: string; headers: any; body: any }[] = [];
  const http = (async (url: string, init: any = {}) => {
    const body = init.body ? JSON.parse(init.body) : null; calls.push({ method: init.method ?? 'GET', url, headers: init.headers, body });
    const m = /\/pg\/orders(?:\/([^/]+))?(\/payments|\/refunds)?$/.exec(url)!;
    const json = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status, headers: { 'content-type': 'application/json' } });
    if (init.method === 'POST' && !m[1]) { const o = { order_id: body.order_id, order_amount: body.order_amount, order_currency: 'INR', order_status: 'ACTIVE' }; orders.set(o.order_id, o); return json({ ...o, cf_order_id: 991, payment_session_id: `session_${o.order_id}` }); }
    const o = orders.get(decodeURIComponent(m[1])); if (!o) return json({ code: 'order_not_found' }, 404);
    if (m[2] === '/payments') return json(o.order_status === 'PAID' ? [{ cf_payment_id: 555, payment_status: 'SUCCESS', payment_amount: o.order_amount }] : []);
    if (m[2] === '/refunds') return json({ refund_id: body.refund_id, cf_refund_id: 77, refund_status: 'PENDING', refund_amount: body.refund_amount });
    return json({ ...o, cf_order_id: 991 });
  }) as unknown as typeof fetch;
  const cf = new Cashfree({ ...cashfreeConfigFromEnv({ CASHFREE_APP_ID: 'TEST_APP', CASHFREE_SECRET_KEY: SECRET, CASHFREE_ENV: 'sandbox' }) }, http);
  return { cf, orders, calls, pay: (id: string, amount?: number) => { const o = orders.get(id)!; o.order_status = 'PAID'; if (amount != null) o.order_amount = amount; } };
}

const FEE: FeeVersion = { id: 1, enabled: true, currency: 'INR', libraryFee: 999, sourcingFee: 2999, expressSurcharge: 500, gstPct: 18, categoryRules: [{ category: 'Machinery', libraryFee: 1999, sourcingFee: null }], pitch: null, createdBy: null, createdAt: '' };

describe('fee calculation', () => {
  it('uses base fees, category rules, express surcharge and GST; top-up is the sourcing difference', () => {
    const p = priceFor(FEE, 'Kitchen', 'STANDARD');
    expect(p).toMatchObject({ libraryFee: 999, sourcingFee: 2999, express: 0, amount: 999, gst: 179.82, total: 1178.82 });
    const m = priceFor(FEE, 'machinery', 'EXPRESS');
    expect(m).toMatchObject({ libraryFee: 1999, sourcingFee: 2999, express: 500, amount: 2499, gst: 449.82, total: 2948.82, category: 'machinery' });
    expect(topUpFor(p)).toEqual({ amount: 2000, gst: 360, total: 2360 });
    expect(topUpFor(priceFor({ ...FEE, sourcingFee: 500 }, null, 'STANDARD')).total).toBe(0); // sourcing never cheaper than library
  });
  it('validates admin input', () => {
    expect(() => cleanFeeInput({ libraryFee: -1, sourcingFee: 1, expressSurcharge: 0, gstPct: 18 })).toThrow();
    expect(() => cleanFeeInput({ libraryFee: 0, sourcingFee: 0, expressSurcharge: 0, gstPct: 18, enabled: true })).toThrow(/above/);
    expect(() => cleanFeeInput({ libraryFee: 1, sourcingFee: 1, expressSurcharge: 0, gstPct: 40 })).toThrow(/GST/);
  });
});

describe('registration OTP (ported from sauravhathi/otp-service)', () => {
  it('6-digit numeric codes, stored only as a hash, verify once, then the code is gone', async () => {
    const { svc, email } = otpWith();
    await svc.generate('register', 'email', 'New@Buyer.in', '1.1.1.1');
    const code = email.last.get('new@buyer.in')!;
    expect(code).toMatch(/^\d{6}$/);
    const raw = await (svc as any).bus.get('se:otp:code:register:email:new@buyer.in');
    expect(raw).not.toContain(code);
    await expect(svc.verify('register', 'email', 'new@buyer.in', '000000' === code ? '111111' : '000000')).rejects.toThrow('Invalid OTP');
    const ok = await svc.verify('register', 'email', 'new@buyer.in', code);
    expect(svc.checkTicket('register', 'email', ok.ticket)).toBe('new@buyer.in');
    expect(svc.checkTicket('register', 'sms', ok.ticket)).toBeNull();
    expect(svc.checkTicket('login', 'email', ok.ticket)).toBeNull();
    await expect(svc.verify('register', 'email', 'new@buyer.in', code)).rejects.toThrow('Invalid OTP'); // deleted after success
  });
  it('resend cooldown, max 3 generates per window, 5 wrong guesses burn the code, codes expire', async () => {
    let t = 1_000_000; const { svc, email } = otpWith({ now: () => t });
    (svc as any).cfg.cooldownSec = 0;
    for (let i = 0; i < 3; i++) await svc.generate('register', 'email', 'a@b.in', '2.2.2.2');
    await expect(svc.generate('register', 'email', 'a@b.in', '2.2.2.2')).rejects.toThrow('Maximum attempts reached');
    const { svc: s2, email: e2 } = otpWith({ now: () => t });
    await s2.generate('register', 'email', 'c@d.in', '3.3.3.3');
    await expect(s2.generate('register', 'email', 'c@d.in', '3.3.3.3')).rejects.toThrow(/wait 30 seconds/);
    for (let i = 0; i < 4; i++) await expect(s2.verify('register', 'email', 'c@d.in', '999999' === e2.last.get('c@d.in') ? '888888' : '999999')).rejects.toThrow('Invalid OTP');
    await expect(s2.verify('register', 'email', 'c@d.in', '999999' === e2.last.get('c@d.in') ? '888888' : '999999')).rejects.toThrow(/Too many wrong/);
    await expect(s2.verify('register', 'email', 'c@d.in', e2.last.get('c@d.in'))).rejects.toThrow('Invalid OTP');
    const { svc: s3, email: e3 } = otpWith({ now: () => t });
    await s3.generate('register', 'email', 'e@f.in', '4.4.4.4');
    t += 6 * 60_000;
    await expect(s3.verify('register', 'email', 'e@f.in', e3.last.get('e@f.in'))).rejects.toThrow('Invalid OTP');
    void email;
  });
  it('email template keeps the otp-service layout; providers stay off unless configured; mobile OTP needs MOBILE_OTP_ENABLED', () => {
    const m = otpEmail('123456', 'Source Easy', 5);
    expect(m.html).toContain('Your One-Time Password (OTP) is:'); expect(m.html).toContain('123456'); expect(m.text).toContain('5 minutes');
    expect(emailOtpFromEnv({}).enabled).toBe(false);
    expect(emailOtpFromEnv({ OTP_EMAIL_PROVIDER: 'smtp', SMTP_HOST: 'smtp.gmail.com' }).enabled).toBe(false);
    expect(emailOtpFromEnv({ OTP_EMAIL_PROVIDER: 'smtp', SMTP_HOST: 'smtp.gmail.com', SMTP_USER: 'u@gmail.com', SMTP_PASS: 'x' }).enabled).toBe(true);
    expect(emailOtpFromEnv({ OTP_EMAIL_PROVIDER: 'console', NODE_ENV: 'production' }).enabled).toBe(false);
    expect(smsOtpFromEnv({ OTP_SMS_PROVIDER: 'msg91', OTP_SMS_API_KEY: 'k', OTP_SMS_TEMPLATE_ID: 't' }).enabled).toBe(false);
    expect(smsOtpFromEnv({ MOBILE_OTP_ENABLED: 'true', OTP_SMS_PROVIDER: 'msg91', OTP_SMS_API_KEY: 'k', OTP_SMS_TEMPLATE_ID: 't' }).enabled).toBe(true);
  });
});

describe('new-customer self-registration', () => {
  it('is hidden when no email provider is configured (existing login flow unchanged)', async () => {
    const e = await setup();
    expect((await e.app.inject({ method: 'GET', url: '/api/portal/auth/register/status' })).json().data.enabled).toBe(false);
    expect((await e.app.inject({ method: 'POST', url: '/api/portal/auth/register/otp/generate', payload: { email: 'x@y.in' } })).statusCode).toBe(503);
    expect((await e.app.inject({ method: 'POST', url: '/api/portal/auth/register', payload: { name: 'X', email: 'x@y.in', phone: '9876543210', password: 'longpassword' } })).statusCode).toBe(503);
  });
  it('email OTP → register → password login by mobile or verified email; duplicates refused; no OTP at login', async () => {
    const o = otpWith();
    const e = await setup({ otp: o.svc });
    const inj = (url: string, payload: any, ip = '9.9.9.9') => e.app.inject({ method: 'POST', url, payload, remoteAddress: ip });
    expect((await e.app.inject({ method: 'GET', url: '/api/portal/auth/register/status' })).json().data).toMatchObject({ enabled: true, email: true, mobile: false });
    const g = await inj('/api/portal/auth/register/otp/generate', { email: 'Buyer@Shop.in' });
    expect(g.statusCode).toBe(200); expect(g.json().message).toBe('OTP is generated and sent to your email');
    // Without a ticket, or with a ticket for another email → refused.
    expect((await inj('/api/portal/auth/register', { name: 'Buyer', email: 'buyer@shop.in', phone: '98400 11111', password: 'buyer-pass-1' })).json().code).toBe('email_unverified');
    const v = await inj('/api/portal/auth/register/otp/verify', { email: 'buyer@shop.in', otp: o.email.last.get('buyer@shop.in') });
    expect(v.statusCode).toBe(200); expect(v.json().message).toBe('OTP is verified');
    expect((await inj('/api/portal/auth/register', { name: 'Buyer', email: 'other@shop.in', phone: '98400 11111', password: 'buyer-pass-1', emailTicket: v.json().ticket })).json().code).toBe('email_unverified');
    const r = await inj('/api/portal/auth/register', { name: 'Buyer', company: 'Shop Pvt', email: 'buyer@shop.in', phone: '98400 11111', password: 'buyer-pass-1', emailTicket: v.json().ticket, app: true });
    expect(r.statusCode).toBe(201);
    const me = (await e.as(r.json().token, 'GET', '/api/portal/me')).json().data;
    expect(me).toMatchObject({ name: 'Buyer', email: 'buyer@shop.in', mustChangePassword: false, company: 'Shop Pvt' });
    // Normal password login, no OTP: by mobile, and by the verified email.
    expect((await e.login('9840011111', 'buyer-pass-1')).statusCode).toBe(200);
    expect((await e.login('BUYER@shop.in', 'buyer-pass-1')).statusCode).toBe(200);
    expect((await e.login('buyer@shop.in', 'wrong-pass')).statusCode).toBe(401);
    // Duplicates.
    expect((await inj('/api/portal/auth/register/otp/generate', { email: 'buyer@shop.in' }, '9.9.9.8')).statusCode).toBe(409);
    await inj('/api/portal/auth/register/otp/generate', { email: 'two@shop.in' }, '9.9.9.7');
    const v2 = (await inj('/api/portal/auth/register/otp/verify', { email: 'two@shop.in', otp: o.email.last.get('two@shop.in') }, '9.9.9.7')).json().ticket;
    expect((await inj('/api/portal/auth/register', { name: 'Two', email: 'two@shop.in', phone: '9840011111', password: 'buyer-pass-2', emailTicket: v2 }, '9.9.9.7')).statusCode).toBe(409);
    // A new CRM customer was created and audited.
    const audit = await e.db.all("SELECT action FROM portal_audit WHERE action LIKE 'SIGNUP%' OR action = 'SELF_REGISTERED'");
    expect(audit.map((a: any) => a.action)).toEqual(expect.arrayContaining(['SIGNUP_OTP_SENT', 'SIGNUP_OTP_VERIFIED', 'SELF_REGISTERED']));
    // App sessions renew silently.
    const renewed = await e.as(r.json().token, 'POST', '/api/portal/me/renew');
    expect(renewed.statusCode).toBe(200); expect(typeof renewed.json().token).toBe('string');
  });
});

describe('Cashfree', () => {
  it('verifies webhook signatures on the raw body and rejects stale/forged ones', () => {
    const body = '{"data":{"order":{"order_id":"X"}}}', ts = String(Date.now());
    expect(verifyCashfreeSignature(SECRET, body, ts, signCashfree(SECRET, body, ts))).toBe(true);
    expect(verifyCashfreeSignature(SECRET, body + ' ', ts, signCashfree(SECRET, body, ts))).toBe(false);
    expect(verifyCashfreeSignature(SECRET, body, ts, signCashfree('other', body, ts))).toBe(false);
    const old = String(Date.now() - 3600_000); expect(verifyCashfreeSignature(SECRET, body, old, signCashfree(SECRET, body, old))).toBe(false);
    expect(verifyCashfreeSignature(null, body, ts, 'x')).toBe(false);
  });
});

async function premiumEnv() {
  const cf = fakeCashfree();
  const e = await setup({ cashfree: cf.cf });
  await e.call('sa', 'POST', '/api/users', { email: 'mt@x.in', name: 'Market', role: 'MARKETPLACE_TEAM', password: PW });
  const mtTok = (await e.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'mt@x.in', password: PW } })).json().token;
  const mt = (method: any, url: string, payload?: any) => e.as(mtTok, method, url, payload);
  const cust = await e.customer('Asha Buyer', '9811122233', 'AshaCo');
  await e.call('sa', 'PUT', '/api/premium-sourcing/gateway/active', { provider: 'cashfree' });
  const webhook = (body: unknown, sign = true) => { const raw = JSON.stringify(body), ts = String(Date.now());
    return e.app.inject({ method: 'POST', url: '/api/public/payments/cashfree/webhook', payload: raw, headers: { 'content-type': 'application/json', 'x-webhook-timestamp': ts, 'x-webhook-signature': sign ? signCashfree(SECRET, raw, ts) : 'forged' } }); };
  return { ...e, cf, mt, cust, webhook };
}

describe('billing mode', () => {
  it('keeps customers on Free unless Paid is selected and both keys and an enabled fee exist', () => {
    expect(billingState('free', { gatewayEnabled: false, feeEnabled: false })).toMatchObject({ effective: 'free', warning: null });
    expect(billingState('paid', { gatewayEnabled: false, feeEnabled: true }).effective).toBe('free');
    expect(billingState('paid', { gatewayEnabled: true, feeEnabled: false }).effective).toBe('free');
    expect(billingState('paid', { gatewayEnabled: true, feeEnabled: true })).toMatchObject({ requested: 'paid', effective: 'paid', warning: null });
  });
});


async function legacyFindRequest(e: any, cust: any, fields: Record<string, string>, price: { total: number; amount?: number; gst?: number; libraryFee?: number; sourcingFee?: number; gstPct?: number; versionId?: number }) {
  const { randomUUID } = await import('node:crypto');
  const id = randomUUID();
  const y = new Date().getUTCFullYear();
  const n = (await e.db.get("SELECT coalesce(max(substring(ref from 9)::int), 0)::int + 1 AS n FROM premium_requests WHERE ref LIKE ?", `PS-${y}-%`))?.n ?? 1;
  const ref = `PS-${y}-${String(n).padStart(4, '0')}`;
  const user = await e.db.get('SELECT id, phone FROM customer_users WHERE customer_id = ?', cust.customerId);
  if (!user) throw new Error('customer user not found for seed');
  const fee = await e.db.get('SELECT id FROM premium_fee_versions WHERE service_type = ? ORDER BY id DESC LIMIT 1', 'FIND_SUPPLIER');
  const snap = { versionId: price.versionId ?? fee?.id ?? 0, currency: 'INR', libraryFee: price.libraryFee ?? price.amount ?? price.total, sourcingFee: price.sourcingFee ?? price.libraryFee ?? price.total, express: 0, amount: price.amount ?? price.total, gstPct: price.gstPct ?? 0, gst: price.gst ?? 0, total: price.total, category: null, urgency: 'STANDARD' };
  await e.db.run(`INSERT INTO premium_requests (id, ref, customer_id, customer_user_id, product, specs, quantity, destination, contact_email, contact_phone, status, fee_version_id, price, billing_mode, service_type)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, ref, cust.customerId, user.id, fields.product, fields.specs ?? null, fields.quantity ?? null, fields.destination ?? null, fields.email, user.phone, 'AWAITING_PAYMENT', fee?.id ?? null, JSON.stringify(snap), 'paid', 'FIND_SUPPLIER');
  await e.db.run('INSERT INTO premium_events (request_id, kind, actor_kind, actor_id, data) VALUES (?,?,?,?,?)', id, 'CREATED', 'CUSTOMER', cust.customerId, JSON.stringify({ total: price.total, billingMode: 'paid', serviceType: 'FIND_SUPPLIER' }));
  return (await e.as(cust.token, 'GET', `/api/portal/premium/requests/${id}`)).json().data;
}

describe('premium sourcing requests', () => {
  it('defaults to Free (open, no Cashfree) and only goes Paid when the super admin switches it on with keys and a fee', async () => {
    const e = await setup();
    const pub = (await e.app.inject({ method: 'GET', url: '/api/public/premium' })).json().data;
    expect(pub).toMatchObject({ enabled: true, comingSoon: false, billingMode: 'free', promo: PAYMENTS_OPENING_SOON, paymentsOpeningSoon: true, fee: { from: 999, total: 999, gstPct: 0 } });
    expect(pub.services.FIND_SUPPLIER).toMatchObject({ retired: true, enabled: false, comingSoon: false, title: 'Find a supplier' });
    expect(pub.services.SOURCE_PRODUCT).toMatchObject({ billingMode: 'free', requestedBillingMode: 'paid', title: 'Source a product', comingSoon: false, promo: PAYMENTS_OPENING_SOON, fee: { from: 999 } });
    // Marketplace Team may manage fees, not the Free/Paid switch.
    await e.call('sa', 'POST', '/api/users', { email: 'mt@x.in', name: 'Market', role: 'MARKETPLACE_TEAM', password: PW });
    const mtTok = (await e.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'mt@x.in', password: PW } })).json().token;
    expect((await e.as(mtTok, 'PUT', '/api/premium-sourcing/billing', { billingMode: 'paid' })).statusCode).toBe(403);
    expect((await e.call('is', 'PUT', '/api/premium-sourcing/billing', { billingMode: 'paid' })).statusCode).toBe(403);
    const paid = await e.call('sa', 'PUT', '/api/premium-sourcing/billing', { billingMode: 'paid' });
    expect(paid.statusCode).toBe(200);
    expect(paid.json().data).toMatchObject({ requested: 'paid', effective: 'free' });
    expect(paid.json().data.warning).toMatch(/Razorpay keys/);
    expect((await e.app.inject({ method: 'GET', url: '/api/public/premium' })).json().data).toMatchObject({ enabled: true, billingMode: 'free', fee: { from: 999 } });
    await e.call('sa', 'PUT', '/api/premium-sourcing/settings', { enabled: true, libraryFee: 999, sourcingFee: 2999, expressSurcharge: 0, gstPct: 18 });
    // Still Free: fees are on, but there are no Cashfree keys.
    expect((await e.app.inject({ method: 'GET', url: '/api/public/premium' })).json().data.billingMode).toBe('free');
    const settings = (await e.call('sa', 'GET', '/api/premium-sourcing/settings')).json();
    expect(settings.billing).toMatchObject({ requested: 'paid', effective: 'free' });
    expect(settings.billing.warning).toMatch(/Razorpay keys/);
  });

  it('Free mode: logged-in customers submit with no payment or top-up, and staff fulfil from the library or by sourcing', async () => {
    const e = await setup();
    await e.call('sa', 'POST', '/api/users', { email: 'mt@x.in', name: 'Market', role: 'MARKETPLACE_TEAM', password: PW });
    const cust = await e.customer('Asha Buyer', '9811122233', 'AshaCo');
    const quote = (await e.as(cust.token, 'POST', '/api/portal/premium/quote', { urgency: 'STANDARD' })).json().data;
    expect(quote).toMatchObject({ total: 0, libraryFee: 0, topUpIfNewSourcing: { total: 0 } });
    const r = (await e.as(cust.token, 'POST', '/api/portal/premium/requests', { product: 'Steel bottles 750ml', specs: '304 steel', quantity: '5000', destination: 'Chennai', email: 'asha@co.in' })).json().data;
    expect(r).toMatchObject({ status: 'IN_REVIEW', billingMode: 'free', paid: true, canPay: false, canPayTopup: false, canCancel: true, price: { total: 0 } });
    expect((await e.as(cust.token, 'POST', `/api/portal/premium/requests/${r.id}/pay`, {})).json().code).toBe('free');
    expect(r.serviceType).toBe('SOURCE_PRODUCT');
    const started = await e.call('sa', 'POST', `/api/premium-sourcing/requests/${r.id}/start-sourcing`);
    expect(started.statusCode).toBe(200);
    expect(started.json().data).toMatchObject({ status: 'SOURCING', leadRef: expect.stringMatching(/^SE-/) });
    expect((await e.call('cs', 'PUT', `/api/premium-sourcing/requests/${r.id}/result`, { name: 'Secret Co' })).statusCode).toBe(409);
    // A later switch to Paid does not start charging this free request.
    await e.call('sa', 'PUT', '/api/premium-sourcing/billing', { billingMode: 'paid' });
    expect((await e.as(cust.token, 'GET', `/api/portal/premium/requests/${r.id}`)).json().data.billingMode).toBe('free');
  });

  it('versioned fees, server-side order, webhook + re-check, top-up, masking and share gating', async () => {
    const e = await premiumEnv();
    // Fee settings: Marketplace Team may manage; India staff may not; every save is a new version.
    expect((await e.call('is', 'PUT', '/api/premium-sourcing/settings', { libraryFee: 1, sourcingFee: 1, expressSurcharge: 0, gstPct: 18 })).statusCode).toBe(403);
    expect((await e.call('sa', 'PUT', '/api/premium-sourcing/billing', { billingMode: 'paid' })).statusCode).toBe(200);
    expect((await e.mt('PUT', '/api/premium-sourcing/settings', { enabled: true, libraryFee: 999, sourcingFee: 2999, expressSurcharge: 500, gstPct: 18 })).statusCode).toBe(200);
    const pub = (await e.app.inject({ method: 'GET', url: '/api/public/premium' })).json().data;
    expect(pub).toMatchObject({ enabled: true, billingMode: 'paid', promo: null, fee: { from: 999 } });
    const quote = (await e.as(e.cust.token, 'POST', '/api/portal/premium/quote', { urgency: 'STANDARD' })).json().data;
    expect(quote.total).toBe(1178.82);
    // Create: the client-sent total must match; amounts are never taken from the client.
    expect((await e.as(e.cust.token, 'POST', '/api/portal/premium/requests', { product: 'Steel bottles', email: 'asha@co.in', expectedTotal: '1' })).json().code).toBe('fee_changed');
    // Find a supplier can no longer be created by customers; seed a pre-existing paid record to keep the Cashfree + top-up + share path covered.
    const r = await legacyFindRequest(e, e.cust, { product: 'Steel bottles 750ml', specs: '304 steel', quantity: '5000', destination: 'Chennai', email: 'asha@co.in' }, { total: 1178.82, amount: 999, gst: 179.82, libraryFee: 999, sourcingFee: 2999, gstPct: 18, versionId: 1 });
    expect(r).toMatchObject({ status: 'AWAITING_PAYMENT', billingMode: 'paid', serviceType: 'FIND_SUPPLIER', price: { total: 1178.82 }, canPay: true });
    // A later fee change does not touch the stored price.
    await e.mt('PUT', '/api/premium-sourcing/settings', { enabled: true, libraryFee: 1500, sourcingFee: 2999, expressSurcharge: 500, gstPct: 18 });
    expect((await e.mt('GET', '/api/premium-sourcing/settings')).json().history.length).toBeGreaterThanOrEqual(2);
    const pay = (await e.as(e.cust.token, 'POST', `/api/portal/premium/requests/${r.id}/pay`, {})).json().data;
    expect(pay).toMatchObject({ total: 1178.82, mode: 'sandbox' });
    expect(pay.paymentSessionId).toBe(`session_${pay.orderId}`);
    const createCall = e.cf.calls.find((c) => c.method === 'POST')!;
    expect(createCall.headers['x-client-id']).toBe('TEST_APP'); expect(createCall.headers['x-api-version']).toBeTruthy();
    expect(createCall.body).toMatchObject({ order_amount: 1178.82, order_currency: 'INR', customer_details: { customer_phone: '9811122233' } });
    // Another customer cannot see or pay it.
    const other = await e.customer('Other', '9800000001', 'OtherCo');
    expect((await e.as(other.token, 'GET', `/api/portal/premium/requests/${r.id}`)).statusCode).toBe(404);
    expect((await e.as(other.token, 'POST', `/api/portal/premium/payments/${pay.orderId}/verify`)).statusCode).toBe(404);
    // Forged webhook → 401; signed webhook while Cashfree still says ACTIVE → not paid.
    expect((await e.webhook({ data: { order: { order_id: pay.orderId } } }, false)).statusCode).toBe(401);
    expect((await e.webhook({ data: { order: { order_id: pay.orderId }, payment: { payment_status: 'SUCCESS' } } })).statusCode).toBe(200);
    expect((await e.as(e.cust.token, 'GET', `/api/portal/premium/requests/${r.id}`)).json().data.status).toBe('AWAITING_PAYMENT');
    // Amount mismatch at Cashfree → not paid.
    e.cf.pay(pay.orderId, 1);
    await e.webhook({ data: { order: { order_id: pay.orderId } } });
    expect((await e.as(e.cust.token, 'GET', `/api/portal/premium/requests/${r.id}`)).json().data.status).toBe('AWAITING_PAYMENT');
    // Real payment → webhook marks paid; repeat webhook / return verify are idempotent.
    e.cf.pay(pay.orderId, 1178.82);
    await e.webhook({ data: { order: { order_id: pay.orderId } } });
    await e.webhook({ data: { order: { order_id: pay.orderId } } });
    const ver = (await e.as(e.cust.token, 'POST', `/api/portal/premium/payments/${pay.orderId}/verify`)).json().data;
    expect(ver).toMatchObject({ paymentStatus: 'PAID', request: { status: 'PAID', paid: true } });
    expect((await e.db.all("SELECT kind FROM premium_events WHERE request_id = ? AND kind = 'PAID'", r.id)).length).toBe(1);

    // Staff board privacy.
    const ch = (await e.call('cs', 'GET', `/api/premium-sourcing/requests/${r.id}`)).json().data;
    expect(ch.customer).toMatchObject({ masked: true, name: 'Customer (hidden)' });
    expect(JSON.stringify(ch)).not.toContain('asha@co.in'); expect(JSON.stringify(ch)).not.toContain('9811122233'); expect(JSON.stringify(ch)).not.toContain('AshaCo');
    expect(ch.payments[0]).not.toHaveProperty('orderId');
    // China staff source a NEW supplier → top-up due; India staff cannot see the supplier; share blocked until top-up.
    expect((await e.call('cs', 'POST', `/api/premium-sourcing/requests/${r.id}/status`, { status: 'SOURCING' })).json().data.topup).toMatchObject({ total: 2360, status: 'DUE' });
    expect((await e.call('cs', 'PUT', `/api/premium-sourcing/requests/${r.id}/result`, { name: 'Yongkang Steelworks', contact: 'Mr Li', phone: '+86 139 0000', wechat: 'li_steel', city: 'Yongkang' })).statusCode).toBe(200);
    const ind = (await e.call('is', 'GET', `/api/premium-sourcing/requests/${r.id}`)).json().data;
    expect(ind.customer.email).toBe('asha@co.in'); expect(ind.result).toEqual({ source: 'NEW', hidden: true });
    expect(JSON.stringify(ind)).not.toContain('Yongkang');
    expect((await e.call('is', 'GET', '/api/premium-sourcing/suppliers')).statusCode).toBe(403);
    expect((await e.call('is', 'PUT', `/api/premium-sourcing/requests/${r.id}/result`, { name: 'X' })).statusCode).toBe(403);
    expect((await e.call('cs', 'POST', `/api/premium-sourcing/requests/${r.id}/share`)).statusCode).toBe(403); // China cannot reach customers
    expect((await e.call('is', 'POST', `/api/premium-sourcing/requests/${r.id}/share`)).json().code).toBe('topup_due');
    expect((await e.as(e.cust.token, 'GET', `/api/portal/premium/requests/${r.id}`)).json().data).toMatchObject({ result: null, canPayTopup: true });
    // Customer pays the top-up.
    const tp = (await e.as(e.cust.token, 'POST', `/api/portal/premium/requests/${r.id}/pay`, { purpose: 'TOPUP' })).json().data;
    expect(tp.total).toBe(2360);
    e.cf.pay(tp.orderId);
    await e.as(e.cust.token, 'POST', `/api/portal/premium/payments/${tp.orderId}/verify`);
    expect((await e.call('is', 'POST', `/api/premium-sourcing/requests/${r.id}/share`)).json().data.status).toBe('SUPPLIER_SHARED');
    const mine = (await e.as(e.cust.token, 'GET', `/api/portal/premium/requests/${r.id}`)).json().data;
    expect(mine.result).toMatchObject({ name: 'Yongkang Steelworks', wechat: 'li_steel' });
    expect(mine.timeline.map((t: any) => t.kind)).toEqual(expect.arrayContaining(['CREATED', 'PAID', 'SOURCING', 'TOPUP_DUE', 'TOPUP_PAID', 'SUPPLIER_SHARED']));
    expect(JSON.stringify(mine)).not.toContain('RESULT_SAVED');
    // Marketplace sees everything; refunds need manage + confirm.
    const m = (await e.mt('GET', `/api/premium-sourcing/requests/${r.id}`)).json().data;
    expect(m.customer.email).toBe('asha@co.in'); expect(m.result.name).toBe('Yongkang Steelworks');
    expect((await e.call('is', 'POST', `/api/premium-sourcing/requests/${r.id}/refund`, { confirm: true })).statusCode).toBe(403);
    expect((await e.mt('POST', `/api/premium-sourcing/requests/${r.id}/refund`, {})).json().code).toBe('confirm');
    expect((await e.mt('POST', `/api/premium-sourcing/requests/${r.id}/refund`, { confirm: true, mode: 'cashfree' })).json().data.status).toBe('REFUNDED');
    expect(e.cf.calls.filter((c) => c.url.endsWith('/refunds')).length).toBe(2);
  });

  it('library match: no top-up, share straight away; China sees supplier library, India does not', async () => {
    const e = await premiumEnv();
    await e.call('sa', 'PUT', '/api/premium-sourcing/billing', { billingMode: 'paid' });
    await e.call('sa', 'PUT', '/api/premium-sourcing/settings', { enabled: true, libraryFee: 500, sourcingFee: 1500, expressSurcharge: 0, gstPct: 0 });
    const r = await legacyFindRequest(e, e.cust, { product: 'LED panels', email: 'asha@co.in' }, { total: 500, amount: 500, gst: 0, libraryFee: 500, sourcingFee: 1500, gstPct: 0 });
    const p = (await e.as(e.cust.token, 'POST', `/api/portal/premium/requests/${r.id}/pay`, {})).json().data;
    e.cf.pay(p.orderId); await e.as(e.cust.token, 'POST', `/api/portal/premium/payments/${p.orderId}/verify`);
    await e.db.run("INSERT INTO suppliers (id, name, contact, phone, wechat, city) VALUES ('s-lib', 'Shenzhen LED Co', 'Ms Chen', '+86 135', 'chen_led', 'Shenzhen')");
    expect((await e.call('cs', 'GET', '/api/premium-sourcing/suppliers?q=led')).json().data[0].name).toBe('Shenzhen LED Co');
    await e.call('cs', 'POST', `/api/premium-sourcing/requests/${r.id}/status`, { status: 'FOUND_IN_LIBRARY' });
    await e.call('cs', 'PUT', `/api/premium-sourcing/requests/${r.id}/result`, { supplierId: 's-lib' });
    expect((await e.call('ia', 'POST', `/api/premium-sourcing/requests/${r.id}/share`)).json().data).toMatchObject({ status: 'SUPPLIER_SHARED', topup: null });
    expect((await e.as(e.cust.token, 'GET', `/api/portal/premium/requests/${r.id}`)).json().data.result).toMatchObject({ source: 'LIBRARY', name: 'Shenzhen LED Co', contact: 'Ms Chen' });
    expect((await e.call('ia', 'POST', `/api/premium-sourcing/requests/${r.id}/close`)).json().data.status).toBe('CLOSED');
  });

  it('banners: managers upload, public sees only live ones', async () => {
    const e = await premiumEnv();
    const sharp = (await import('sharp')).default;
    const png = await sharp({ create: { width: 1600, height: 400, channels: 3, background: '#0f6e8c' } }).png().toBuffer();
    const B = '----pb'; const body = Buffer.concat([Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="title"\r\n\r\nLaunch offer\r\n--${B}\r\nContent-Disposition: form-data; name="link"\r\n\r\n/find-supplier\r\n--${B}\r\nContent-Disposition: form-data; name="files"; filename="b.png"\r\nContent-Type: image/png\r\n\r\n`), png, Buffer.from(`\r\n--${B}--\r\n`)]);
    const tok = (await e.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'mt@x.in', password: PW } })).json().token;
    const res = await e.app.inject({ method: 'POST', url: '/api/premium-sourcing/banners', payload: body, headers: { 'content-type': `multipart/form-data; boundary=${B}`, authorization: `Bearer ${tok}` } });
    expect(res.statusCode).toBe(201);
    const b = res.json().data;
    const pub = (await e.app.inject({ method: 'GET', url: '/api/public/premium' })).json().data.banners;
    expect(pub[0]).toMatchObject({ title: 'Launch offer', link: '/find-supplier' });
    expect((await e.app.inject({ method: 'GET', url: pub[0].imageUrl })).statusCode).toBe(200);
    await e.mt('PATCH', `/api/premium-sourcing/banners/${b.id}`, { active: false });
    expect((await e.app.inject({ method: 'GET', url: '/api/public/premium' })).json().data.banners).toEqual([]);
    expect((await e.app.inject({ method: 'GET', url: pub[0].imageUrl })).statusCode).toBe(404);
    expect((await e.app.inject({ method: 'GET', url: b.imageUrl })).statusCode).toBe(200); // signed staff preview
    expect((await e.call('cs', 'GET', '/api/premium-sourcing/banners')).statusCode).toBe(403);
  });

  it('splits Find a supplier and Source a product, keeps billing independent, and starts a sourcing lead without sharing supplier identity', async () => {
    const e = await setup();
    const pub = (await e.app.inject({ method: 'GET', url: '/api/public/premium' })).json().data;
    expect(pub.services.FIND_SUPPLIER.billingMode).toBe('free');
    expect(pub.services.SOURCE_PRODUCT.billingMode).toBe('free');
    const cust = await e.customer('Asha Buyer', '9811122233', 'AshaCo');
    expect((await e.as(cust.token, 'POST', '/api/portal/premium/requests', { serviceType: 'FIND_SUPPLIER', product: 'LED bulbs', email: 'asha@co.in' })).statusCode).toBe(410);
    // typeless creates are Source a product; existing Find a supplier records stay visible to staff.
    const typeless = (await e.as(cust.token, 'POST', '/api/portal/premium/requests', { product: 'LED bulbs typeless', email: 'asha@co.in' })).json().data;
    expect(typeless).toMatchObject({ serviceType: 'SOURCE_PRODUCT', status: 'IN_REVIEW', billingMode: 'free', canPay: false });
    const find = await legacyFindRequest(e, cust, { product: 'LED bulbs', email: 'asha@co.in' }, { total: 0, amount: 0, gst: 0 });
    await e.db.run("UPDATE premium_requests SET status = 'IN_REVIEW', billing_mode = 'free' WHERE id = ?", find.id);
    const findFree = (await e.as(cust.token, 'GET', `/api/portal/premium/requests/${find.id}`)).json().data;
    expect(findFree).toMatchObject({ serviceType: 'FIND_SUPPLIER', status: 'IN_REVIEW', billingMode: 'free', canPay: false });
    const src = (await e.as(cust.token, 'POST', '/api/portal/premium/requests', { serviceType: 'SOURCE_PRODUCT', product: 'Zero-gravity car seat', specs: 'PU leather', quantity: '200 pcs', targetPrice: '45', targetCurrency: 'USD', referenceUrl: 'https://example.com/seat', email: 'asha@co.in' })).json().data;
    expect(src).toMatchObject({ serviceType: 'SOURCE_PRODUCT', serviceTitle: 'Source a product', status: 'IN_REVIEW', billingMode: 'free', canPay: false, referenceUrl: 'https://example.com/seat', statusLabel: 'In review' });
    const board = (await e.call('sa', 'GET', '/api/premium-sourcing?serviceType=SOURCE_PRODUCT')).json();
    expect(board.data.every((r: any) => r.serviceType === 'SOURCE_PRODUCT')).toBe(true);
    expect(board.serviceCounts.SOURCE_PRODUCT).toBeGreaterThanOrEqual(1);
    // Staff start a normal sourcing request; supplier result/share are refused.
    const started = await e.call('sa', 'POST', `/api/premium-sourcing/requests/${src.id}/start-sourcing`);
    expect(started.statusCode).toBe(200);
    expect(started.json().data).toMatchObject({ status: 'SOURCING', leadRef: expect.stringMatching(/^SE-/), serviceType: 'SOURCE_PRODUCT' });
    expect((await e.call('cs', 'PUT', `/api/premium-sourcing/requests/${src.id}/result`, { name: 'Secret Co' })).statusCode).toBe(409);
    expect((await e.call('ia', 'POST', `/api/premium-sourcing/requests/${src.id}/share`)).statusCode).toBe(409);
    const mine = (await e.as(cust.token, 'GET', `/api/portal/premium/requests/${src.id}`)).json().data;
    expect(mine.result).toBe(null);
    expect(mine.sourcingReference).toMatch(/^SE-/);
    expect(mine.statusLabel).toBe('Sourcing your product');
    // India staff can close a source-a-product request without sharing a supplier.
    expect((await e.call('ia', 'POST', `/api/premium-sourcing/requests/${src.id}/close`)).json().data.status).toBe('CLOSED');
    // Paid on Find a supplier does not flip Source a product, and vice versa.
    await e.call('sa', 'PUT', '/api/premium-sourcing/settings', { serviceType: 'FIND_SUPPLIER', enabled: true, libraryFee: 999, sourcingFee: 2999, expressSurcharge: 0, gstPct: 18 });
    await e.call('sa', 'PUT', '/api/premium-sourcing/billing', { serviceType: 'FIND_SUPPLIER', billingMode: 'paid' });
    const after = (await e.app.inject({ method: 'GET', url: '/api/public/premium' })).json().data;
    expect(after.services.FIND_SUPPLIER.billingMode).toBe('free'); // still no Cashfree keys
    expect(after.services.SOURCE_PRODUCT.billingMode).toBe('free');
    await e.call('sa', 'PUT', '/api/premium-sourcing/billing', { serviceType: 'SOURCE_PRODUCT', billingMode: 'paid', promoText: 'Source a product promo' });
    const srcSet = (await e.call('sa', 'GET', '/api/premium-sourcing/settings')).json().services.SOURCE_PRODUCT;
    expect(srcSet.billing).toMatchObject({ requested: 'paid', effective: 'free', promoText: 'Source a product promo' });
    expect(srcSet.billing.warning).toMatch(/Razorpay keys/);
    expect((await e.as(cust.token, 'GET', `/api/portal/premium/requests/${find.id}`)).json().data.serviceType).toBe('FIND_SUPPLIER');
  });
});

describe('payment + request notifications', () => {
  it('a paid Source a product payment notifies the customer (in-app receipt + email row) and staff once; a free request notifies staff', async () => {
    const e = await premiumEnv();
    await e.call('sa', 'PUT', '/api/premium-sourcing/billing', { billingMode: 'paid' });
    await e.mt('PUT', '/api/premium-sourcing/settings', { enabled: true, libraryFee: 999, sourcingFee: 2999, expressSurcharge: 0, gstPct: 18 });
    const r = await legacyFindRequest(e, e.cust, { product: 'Copper bottles', email: 'asha@co.in' }, { total: 1178.82, amount: 999, gst: 179.82 });
    const pay = (await e.as(e.cust.token, 'POST', `/api/portal/premium/requests/${r.id}/pay`, {})).json().data;
    e.cf.pay(pay.orderId, 1178.82);
    // Webhook + return verify + repeat webhook: one payment, one notification each.
    await e.webhook({ data: { order: { order_id: pay.orderId } } });
    await e.as(e.cust.token, 'POST', `/api/portal/premium/payments/${pay.orderId}/verify`);
    await e.webhook({ data: { order: { order_id: pay.orderId } } });
    const inbox = (await e.as(e.cust.token, 'GET', '/api/portal/notifications')).json().data;
    const receipts = inbox.data.filter((n: any) => n.template === 'PREMIUM_RECEIPT');
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ reference: r.reference, read: false, target: { kind: 'premium', id: r.id } });
    expect(receipts[0].body).toContain('1,178.82');
    expect(inbox.unread).toBeGreaterThanOrEqual(1);
    const emails = await e.db.all("SELECT * FROM notification_outbox WHERE template = 'PREMIUM_RECEIPT' AND channel = 'EMAIL'");
    expect(emails).toHaveLength(1); // queued; sent only when SMTP is configured (SKIPPED not_configured otherwise)
    for (const who of ['sa', 'mt'] as const) {
      const list = who === 'mt' ? (await e.mt('GET', '/api/notifications')).json().data : (await e.call('sa', 'GET', '/api/notifications')).json().data;
      expect(list.filter((n: any) => n.kind === 'PREMIUM_PAID' && n.leadRef === r.reference)).toHaveLength(1);
    }
    // China staff are never told about a customer payment.
    expect((await e.call('cs', 'GET', '/api/notifications')).json().data.some((n: any) => n.kind === 'PREMIUM_PAID')).toBe(false);
    // Mark read / read-all.
    const first = receipts[0].id;
    expect((await e.as(e.cust.token, 'POST', `/api/portal/notifications/${first}/read`, {})).json().ok).toBe(true);
    expect((await e.as(e.cust.token, 'POST', '/api/portal/notifications/read-all', {})).json().unread).toBe(0);
    // Another customer never sees it and cannot mark it.
    const other = await e.customer('Other', '9800000009', 'OtherCo');
    expect((await e.as(other.token, 'GET', '/api/portal/notifications')).json().data.data.some((n: any) => n.id === first)).toBe(false);
    expect((await e.as(other.token, 'POST', `/api/portal/notifications/${first}/read`, {})).json().ok).toBe(false);
    // Dashboard shows the payment status.
    const dash = (await e.as(e.cust.token, 'GET', '/api/portal/dashboard')).json().data;
    expect(dash.premium.find((p: any) => p.id === r.id)).toMatchObject({ paymentStatus: 'PAID' });
    expect(dash.summary).toHaveProperty('openRequests');
  });

  it('a free Source a product submission tells super admin + Marketplace Team and confirms to the customer', async () => {
    const base = await setup();
    await base.call('sa', 'POST', '/api/users', { email: 'mt@x.in', name: 'Market', role: 'MARKETPLACE_TEAM', password: PW });
    const mtTok = (await base.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'mt@x.in', password: PW } })).json().token;
    const e = { ...base, mt: (m: any, u: string, b?: any) => base.as(mtTok, m, u, b), cust: await base.customer('Asha Buyer', '9811122233', 'AshaCo') };
    const r = (await e.as(e.cust.token, 'POST', '/api/portal/premium/requests', { product: 'Bamboo trays', email: 'asha@co.in' })).json().data;
    expect(r.billingMode).toBe('free');
    const sa = (await e.call('sa', 'GET', '/api/notifications')).json().data;
    expect(sa.filter((n: any) => n.kind === 'PREMIUM_NEW' && n.leadRef === r.reference)).toHaveLength(1);
    expect((await e.mt('GET', '/api/notifications')).json().data.some((n: any) => n.kind === 'PREMIUM_NEW')).toBe(true);
    const inbox = (await e.as(e.cust.token, 'GET', '/api/portal/notifications')).json().data.data;
    expect(inbox.some((n: any) => n.template === 'PREMIUM_RECEIVED' && n.reference === r.reference)).toBe(true);
    const dash = (await e.as(e.cust.token, 'GET', '/api/portal/dashboard')).json().data;
    expect(dash.premium.find((p: any) => p.id === r.id)).toMatchObject({ paymentStatus: 'FREE' });
  });
});
