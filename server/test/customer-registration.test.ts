import { describe, expect, it } from 'vitest';
import bcrypt from 'bcryptjs';
import { Notifier, disabledPush, type EmailAdapter } from '../src/notify.js';
import { setup, PW } from './portal-helpers.js';

const closed = (extra: Record<string, unknown> = {}) => setup({ allowAnonymousRequests: false, ...extra });
let ip = 50;
const reg = (e: Awaited<ReturnType<typeof setup>>, body: Record<string, unknown>) => e.app.inject({ method: 'POST', url: '/api/portal/auth/register', remoteAddress: `10.7.0.${ip++}`, payload: body });
const plogin = (e: Awaited<ReturnType<typeof setup>>, phone: string, password: string) => e.app.inject({ method: 'POST', url: '/api/portal/auth/login', remoteAddress: `10.8.0.${ip++}`, payload: { phone, password } });
const RIYA = { name: 'Riya Test', phone: '+91 98450 12345', email: 'riya.test@example.test', company: 'TEST Riya Imports', city: 'Chennai', gst: '33ABCDE1234F1Z5' };
async function withMt(extra: Record<string, unknown> = {}) {
  const e = await closed(extra);
  await e.call('sa', 'POST', '/api/users', { email: 'mt@x.in', name: 'Market', role: 'MARKETPLACE_TEAM', password: PW });
  const mtTok = (await e.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'mt@x.in', password: PW } })).json().token;
  return { ...e, mt: (m: any, u: string, b?: any) => e.as(mtTok, m, u, b) };
}

describe('anonymous requests are closed', () => {
  it('public enquiry / product enquiry / shipping enquiry → 401 login_required (never 500), also for multipart bodies', async () => {
    const e = await closed();
    const body = { name: 'Anon', phone: '9876543210', product: 'Widgets', email: 'a@b.co' };
    for (const url of ['/api/public/enquiry', '/api/public/catalog/enquire', '/api/public/catalog/products/x/enquire']) {
      const r = await e.app.inject({ method: 'POST', url, payload: body });
      expect(r.statusCode).toBe(401); expect(r.json().code).toBe('login_required');
    }
    const shipping = await e.app.inject({ method: 'POST', url: '/api/public/catalog/enquire', payload: { ...body, type: 'SHIPPING', destCity: 'Chennai', pickupCity: 'Ningbo' } });
    expect(shipping.statusCode).toBe(401);
    const B = '----x1', mp = `--${B}\r\nContent-Disposition: form-data; name="name"\r\n\r\nAnon\r\n--${B}--\r\n`;
    const m = await e.app.inject({ method: 'POST', url: '/api/public/enquiry', payload: mp, headers: { 'content-type': `multipart/form-data; boundary=${B}` } });
    expect(m.statusCode).toBe(401);
    // Portal request endpoints need a customer session.
    for (const url of ['/api/portal/requests', '/api/portal/shipping-requests', '/api/portal/premium/requests']) expect((await e.app.inject({ method: 'POST', url, payload: { product: 'x' } })).statusCode).toBe(401);
    expect((await e.call('ia', 'GET', '/api/records/leads')).json().data).toHaveLength(0);
    // The public premium info advertises registration (manual verification is always open).
    expect((await e.app.inject({ method: 'GET', url: '/api/public/premium' })).json().data.registration).toBe(true);
    expect((await e.app.inject({ method: 'GET', url: '/api/portal/auth/register/status' })).json().data).toMatchObject({ enabled: true, manual: true });
  });
});

describe('customer registration (manual verification)', () => {
  it('validates name / Indian mobile / email / GST; honeypot; duplicates refused without saying which; rate limited', async () => {
    const e = await closed();
    const bad = async (b: Record<string, unknown>, code: string) => { const r = await reg(e, b); expect(r.statusCode).toBe(400); expect(r.json().code).toBe(code); };
    await bad({ ...RIYA, name: '' }, 'name');
    await bad({ ...RIYA, phone: '' }, 'phone');
    await bad({ ...RIYA, phone: '12345' }, 'phone');
    await bad({ ...RIYA, phone: '5845012345' }, 'phone');
    await bad({ ...RIYA, email: '' }, 'email');
    await bad({ ...RIYA, email: 'not-an-email' }, 'email');
    await bad({ ...RIYA, gst: 'ABC' }, 'gst');
    // Honeypot: same answer, nothing stored.
    const hp = await reg(e, { ...RIYA, website: 'http://spam' });
    expect(hp.statusCode).toBe(202);
    expect((await e.call('sa', 'GET', '/api/portal-admin/login-requests')).json().data).toHaveLength(0);
    const ok = await reg(e, RIYA);
    expect(ok.statusCode).toBe(202);
    expect(ok.json()).toMatchObject({ ok: true, status: 'PENDING', message: 'Thanks, our team will call you to verify and email your login details.' });
    expect(JSON.stringify(ok.json())).not.toMatch(/token|password/i);
    const list = (await e.call('sa', 'GET', '/api/portal-admin/login-requests?status=PENDING')).json().data;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ source: 'REGISTER', name: 'Riya Test', phone: '+91 9845012345', email: 'riya.test@example.test', company: 'TEST Riya Imports', city: 'Chennai', gst: '33ABCDE1234F1Z5', status: 'PENDING' });
    // Same phone (other format) or same email → one generic message.
    for (const b of [{ ...RIYA, email: 'other@example.test', phone: '09845012345' }, { ...RIYA, phone: '9845099999', email: 'RIYA.TEST@example.test' }]) {
      const d = await reg(e, b);
      expect(d.statusCode).toBe(409); expect(d.json().code).toBe('exists');
      expect(d.json().error).not.toMatch(/Riya|9845|email address is|mobile number is/i);
    }
    // A pending account cannot sign in (there is no password yet).
    expect((await plogin(e, '9845012345', 'anything-123')).statusCode).toBe(401);
    expect((await plogin(e, RIYA.email, 'anything-123')).statusCode).toBe(401);
    // 5 registrations per network per hour.
    const codes = [];
    for (let i = 0; i < 7; i++) codes.push((await e.app.inject({ method: 'POST', url: '/api/portal/auth/register', remoteAddress: '10.6.6.6', payload: { ...RIYA, phone: `98450${String(20000 + i)}`, email: `r${i}@example.test` } })).statusCode);
    expect(codes.slice(0, 5)).toEqual([202, 202, 202, 202, 202]);
    expect(codes[6]).toBe(429);
  });

  it('only super admin / Marketplace Team approve; password shown once, stored hashed, forced change; email/phone login; reset; reject; audit without password', async () => {
    const e = await withMt();
    await reg(e, RIYA);
    // SA + Marketplace Team are notified in-app; India and China are not.
    const kinds = async (get: () => Promise<any>) => (await get()).json().data.filter((n: any) => n.kind === 'CUSTOMER_REGISTRATION');
    expect(await kinds(() => e.call('sa', 'GET', '/api/notifications'))).toHaveLength(1);
    expect(await kinds(() => e.mt('GET', '/api/notifications'))).toHaveLength(1);
    for (const who of ['ia', 'is', 'ca', 'cs']) expect(await kinds(() => e.call(who, 'GET', '/api/notifications'))).toHaveLength(0);
    // Viewing: SA/MT decide; India with customer-view read-only; China never.
    const r = (await e.mt('GET', '/api/portal-admin/login-requests?status=PENDING')).json().data[0];
    expect(r.canDecide).toBe(true);
    expect((await e.call('ia', 'GET', '/api/portal-admin/login-requests')).json().data[0].canDecide).toBe(false);
    for (const who of ['ca', 'cs']) expect((await e.call(who, 'GET', '/api/portal-admin/login-requests')).statusCode).toBe(403);
    for (const who of ['ia', 'is', 'ca', 'cs']) {
      expect((await e.call(who, 'POST', `/api/portal-admin/login-requests/${r.id}/approve`, { createNew: true })).statusCode).toBe(403);
      expect((await e.call(who, 'POST', `/api/portal-admin/login-requests/${r.id}/note`, { note: 'x' })).statusCode).toBe(403);
    }
    // Note, then approve (Marketplace Team).
    expect((await e.mt('POST', `/api/portal-admin/login-requests/${r.id}/note`, { note: 'called, verified' })).json().data.note).toBe('called, verified');
    const ap = await e.mt('POST', `/api/portal-admin/login-requests/${r.id}/approve`, { createNew: true });
    expect(ap.statusCode).toBe(200);
    const { tempPassword, email, login } = ap.json().data;
    expect(tempPassword).toMatch(/^[A-Za-z2-9]{12}$/);
    expect(email.to).toBe(RIYA.email); expect(email.text).toContain(tempPassword); expect(email.text).toContain('/portal');
    expect(login.mustChangePassword).toBe(true);
    // Never again: not in the list, not in the audit, not in clear in the database.
    const after = await e.mt('GET', '/api/portal-admin/login-requests');
    expect(after.body).not.toContain(tempPassword);
    expect(after.json().data[0]).toMatchObject({ status: 'APPROVED', decidedByName: 'Market', login: { mustChangePassword: true } });
    const row = await e.db.get<{ password_hash: string }>('SELECT password_hash FROM customer_users WHERE id = ?', login.id);
    expect(row!.password_hash).not.toContain(tempPassword); expect(await bcrypt.compare(tempPassword, row!.password_hash)).toBe(true);
    const audit = await e.db.all<{ action: string; detail: unknown }>('SELECT action, detail FROM portal_audit');
    expect(JSON.stringify(audit)).not.toContain(tempPassword);
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['REGISTERED', 'REGISTRATION_NOTE', 'LOGIN_ISSUED']));
    // Customer record created with the registration details.
    const cust = await e.db.get<any>('SELECT * FROM customers WHERE id = ?', login.customerId);
    expect(cust).toMatchObject({ name: 'Riya Test', company: 'TEST Riya Imports', city: 'Chennai', gst: '33ABCDE1234F1Z5' });
    // Sign in with email (or phone), must change the password before raising requests.
    const l = await plogin(e, RIYA.email, tempPassword);
    expect(l.statusCode).toBe(200); expect(l.json().customer.mustChangePassword).toBe(true);
    expect((await e.as(l.json().token, 'POST', '/api/portal/requests', { product: 'TEST bottles' })).json().code).toBe('password_change');
    const ch = await e.as(l.json().token, 'POST', '/api/portal/me/password', { currentPassword: tempPassword, newPassword: 'riya-own-pass-1' });
    expect(ch.statusCode).toBe(200);
    expect((await e.as(ch.json().token, 'POST', '/api/portal/requests', { product: 'TEST bottles' })).statusCode).toBe(201);
    expect((await plogin(e, '9845012345', 'riya-own-pass-1')).statusCode).toBe(200);
    // Reset: new one-time password, old password stops working; SA/MT only.
    expect((await e.call('ia', 'POST', `/api/portal-admin/login-requests/${r.id}/reset-password`)).statusCode).toBe(403);
    const rs = (await e.call('sa', 'POST', `/api/portal-admin/login-requests/${r.id}/reset-password`)).json().data;
    expect(rs.tempPassword).toMatch(/^[A-Za-z2-9]{12}$/); expect(rs.login.mustChangePassword).toBe(true);
    expect((await plogin(e, RIYA.email, 'riya-own-pass-1')).statusCode).toBe(401);
    expect((await plogin(e, RIYA.email, rs.tempPassword)).statusCode).toBe(200);
    expect(JSON.stringify(await e.db.all('SELECT detail FROM portal_audit'))).not.toContain(rs.tempPassword);
    expect((await e.db.all<{ action: string }>('SELECT action FROM portal_audit')).map((a) => a.action)).toContain('PASSWORD_RESET');
    // Email not configured → the button path refuses (copy the text instead).
    expect((await e.call('sa', 'POST', `/api/portal-admin/login-requests/${r.id}/send-login-email`, { password: rs.tempPassword })).statusCode).toBe(409);
    // Reject: reason required; a rejected person may register again later.
    await reg(e, { ...RIYA, name: 'Spam Co', phone: '9000012345', email: 'spam@example.test' });
    const p = (await e.mt('GET', '/api/portal-admin/login-requests?status=PENDING')).json().data[0];
    expect((await e.mt('POST', `/api/portal-admin/login-requests/${p.id}/reject`, {})).statusCode).toBe(400);
    expect((await e.mt('POST', `/api/portal-admin/login-requests/${p.id}/reject`, { reason: 'Could not verify' })).json().data).toMatchObject({ status: 'REJECTED', reason: 'Could not verify' });
    expect((await e.mt('POST', `/api/portal-admin/login-requests/${p.id}/reset-password`)).statusCode).toBe(409);
    expect((await reg(e, { ...RIYA, name: 'Spam Co', phone: '9000012345', email: 'spam@example.test' })).statusCode).toBe(202);
    // Already-approved identity cannot register again.
    expect((await reg(e, RIYA)).statusCode).toBe(409);
  });

  it('"Send by email" only when email is configured, only with the still-valid temporary password', async () => {
    const sent: any[] = [];
    const email: EmailAdapter = { enabled: true, async send(m) { sent.push(m); } };
    const e = await withMt({ makeNotifier: (db: any) => new Notifier(db, email, disabledPush, 'https://example.test/portal') });
    await reg(e, RIYA);
    const r = (await e.call('sa', 'GET', '/api/portal-admin/login-requests?status=PENDING')).json().data[0];
    const ap = (await e.call('sa', 'POST', `/api/portal-admin/login-requests/${r.id}/approve`, { createNew: true })).json().data;
    expect(ap.canEmail).toBe(true);
    expect(sent.filter((m) => m.to === RIYA.email && /login/i.test(m.subject))).toHaveLength(0); // nothing is sent until clicked
    expect((await e.call('sa', 'POST', `/api/portal-admin/login-requests/${r.id}/send-login-email`, { password: 'wrong-password' })).statusCode).toBe(409);
    expect((await e.mt('POST', `/api/portal-admin/login-requests/${r.id}/send-login-email`, { password: ap.tempPassword })).json().data.sent).toBe(true);
    const m = sent.find((x) => x.to === RIYA.email && x.subject === 'Your Source Easy customer login');
    expect(m.text).toContain(ap.tempPassword);
    expect(JSON.stringify(await e.db.all('SELECT detail FROM portal_audit'))).not.toContain(ap.tempPassword);
    // After the customer sets their own password the old temporary one can no longer be emailed.
    const t = (await plogin(e, RIYA.email, ap.tempPassword)).json().token;
    await e.as(t, 'POST', '/api/portal/me/password', { currentPassword: ap.tempPassword, newPassword: 'riya-own-pass-1' });
    expect((await e.call('sa', 'POST', `/api/portal-admin/login-requests/${r.id}/send-login-email`, { password: ap.tempPassword })).statusCode).toBe(409);
  });
});
