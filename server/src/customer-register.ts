/**
 * Self-registration for NEW customers (customer portal web + customer app). Existing customers are never asked for a
 * code: login stays mobile/email + password. Registration requires an email OTP (see otp.ts); the mobile number is
 * collected and only verified when MOBILE_OTP_ENABLED=true with an SMS provider. When email OTP is not configured the
 * whole flow is hidden (status.enabled=false) and the existing "request a portal login" path stays as it is.
 */
import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Db } from './db.js';
import type { Bus } from './bus.js';
import { CustomerStore, phoneKey } from './customers.js';
import { OtpError, OtpService, normEmail, type OtpChannel } from './otp.js';
import { PORTAL_MIN_PASSWORD, type PortalStore } from './portal.js';

const PURPOSE = 'register';
export interface SignupDeps { db: Db; bus: Bus; otp: OtpService; portal: PortalStore; customers: CustomerStore; onRegistered?: (customerId: string, name: string) => Promise<void> }
export const signupEnabled = (otp: OtpService) => otp.available('email');

export function registerCustomerSignup(app: FastifyInstance, d: SignupDeps) {
  const status = () => ({ enabled: signupEnabled(d.otp), email: d.otp.available('email'), mobile: d.otp.available('sms'), codeLength: d.otp.cfg.size, validityMinutes: d.otp.cfg.validityMin, resendSeconds: d.otp.cfg.cooldownSec });
  const taken = async (channel: OtpChannel, t: string) => channel === 'email'
    ? !!(await d.db.get('SELECT 1 FROM customer_users WHERE lower(email) = ?', t))
    : !!(await d.db.get('SELECT 1 FROM customer_users WHERE phone_key = ?', t));
  const chan = (v: unknown): OtpChannel => (v === 'sms' || v === 'mobile' ? 'sms' : 'email');
  const targetIn = (b: any, c: OtpChannel) => (c === 'email' ? b?.email : b?.phone);

  app.get('/api/portal/auth/register/status', async () => ({ data: status() }));

  // otp-service: POST /otp/generate { email } → { message }
  app.post<{ Body: { channel?: string; email?: string; phone?: string } }>('/api/portal/auth/register/otp/generate', async (req, reply) => {
    if (!signupEnabled(d.otp)) return reply.code(503).send({ error: 'New registrations are not open online yet. Please contact Source Easy.', code: 'signup_disabled' });
    const c = chan(req.body?.channel);
    try {
      const raw = targetIn(req.body, c);
      const t = c === 'email' ? normEmail(raw) : phoneKey(String(raw ?? ''));
      if (t && (await taken(c, t))) return reply.code(409).send({ error: c === 'email' ? 'This email already has a Source Easy login. Please sign in.' : 'This mobile number already has a Source Easy login. Please sign in.', code: 'exists' });
      const r = await d.otp.generate(PURPOSE, c, raw, req.ip);
      await d.portal.audit({ id: null, kind: 'PUBLIC' }, 'SIGNUP_OTP_SENT', null, { channel: c, ip: req.ip });
      return { message: c === 'email' ? 'OTP is generated and sent to your email' : 'OTP is generated and sent to your mobile', resendInSec: r.resendInSec, expiresInSec: r.expiresInSec };
    } catch (e) { if (e instanceof OtpError) return reply.code(e.status).send({ error: e.message, code: e.appCode }); throw e; }
  });
  // otp-service: POST /otp/verify { email, otp } → { message } (+ a signed ticket for the registration step)
  app.post<{ Body: { channel?: string; email?: string; phone?: string; otp?: string } }>('/api/portal/auth/register/otp/verify', async (req, reply) => {
    const c = chan(req.body?.channel);
    const ipKey = `se:otpv:${req.ip}`;
    if (Number((await d.bus.get(ipKey)) ?? 0) >= 30) return reply.code(429).send({ error: 'Too many attempts, try again later', code: 'rate' });
    try {
      const r = await d.otp.verify(PURPOSE, c, targetIn(req.body, c), req.body?.otp);
      await d.portal.audit({ id: null, kind: 'PUBLIC' }, 'SIGNUP_OTP_VERIFIED', null, { channel: c, ip: req.ip });
      return { message: 'OTP is verified', ticket: r.ticket };
    } catch (e) {
      if (e instanceof OtpError) { await d.bus.incr(ipKey, 3600); await d.portal.audit({ id: null, kind: 'PUBLIC' }, 'SIGNUP_OTP_FAILED', null, { channel: c, ip: req.ip, code: e.appCode }); return reply.code(e.status).send({ error: e.message, code: e.appCode }); }
      throw e;
    }
  });

  app.post<{ Body: Record<string, unknown> }>('/api/portal/auth/register', async (req, reply) => {
    if (!signupEnabled(d.otp)) return reply.code(503).send({ error: 'New registrations are not open online yet. Please contact Source Easy.', code: 'signup_disabled' });
    const ipKey = `se:signup:${req.ip}`;
    if (Number((await d.bus.get(ipKey)) ?? 0) >= 5) return reply.code(429).send({ error: 'Too many registrations from this network. Try again later.', code: 'rate' });
    const b = req.body ?? {};
    const s = (k: string, n: number) => String(b[k] ?? '').trim().slice(0, n);
    const name = s('name', 120), company = s('company', 160), city = s('city', 120), password = String(b.password ?? '').slice(0, 200);
    const email = normEmail(b.email), phoneRaw = s('phone', 40), pk = phoneKey(phoneRaw);
    const fail = (status: number, error: string, code: string) => reply.code(status).send({ error, code });
    if (!name) return fail(400, 'Enter your name', 'name');
    if (!email) return fail(400, 'Enter a valid email address', 'email');
    if (!pk) return fail(400, 'Enter a valid mobile number', 'phone');
    if (password.length < PORTAL_MIN_PASSWORD) return fail(400, `Use a password of at least ${PORTAL_MIN_PASSWORD} characters`, 'password');
    // Only a verified identifier counts: the email (and, once switched on, the mobile) must match a fresh OTP ticket.
    if (d.otp.checkTicket(PURPOSE, 'email', b.emailTicket) !== email) return fail(400, 'Verify your email with the code we sent', 'email_unverified');
    const mobileVerified = d.otp.available('sms');
    if (mobileVerified && d.otp.checkTicket(PURPOSE, 'sms', b.phoneTicket) !== pk) return fail(400, 'Verify your mobile number with the code we sent', 'phone_unverified');
    if (await taken('email', email)) return fail(409, 'This email already has a Source Easy login. Please sign in.', 'exists');
    if (await taken('sms', pk)) return fail(409, 'This mobile number already has a Source Easy login. Please sign in.', 'exists');
    await d.bus.incr(ipKey, 3600);
    // A new CRM customer is always created (never auto-linked to an existing record by an unverified phone/company);
    // India admins can merge duplicates in Customers, which keeps every existing portal-ownership rule intact.
    const id = randomUUID(), hash = await bcrypt.hash(password, 12);
    let customerId = '';
    try {
      await d.db.tx(async (t) => {
        const cust = await d.customers.add({ name, company: company || null, phone: phoneRaw, email, city: city || null, tags: ['self-registered'] }, null, t);
        customerId = cust.id;
        await t.run(`INSERT INTO customer_users (id, customer_id, phone, phone_key, name, email, password_hash, must_change_password, issued_by, email_verified_at, phone_verified_at, self_registered)
          VALUES (?,?,?,?,?,?,?,false,NULL,now(),?,true)`, id, cust.id, phoneRaw, pk, name, email, hash, mobileVerified ? new Date().toISOString() : null);
      });
    } catch (e: any) {
      if (/unique|duplicate/i.test(String(e?.message))) return fail(409, 'This email or mobile number already has a Source Easy login. Please sign in.', 'exists');
      throw e;
    }
    const u = (await d.portal.byId(id))!;
    await d.portal.audit({ id: u.id, kind: 'CUSTOMER' }, 'SELF_REGISTERED', customerId, { ip: req.ip, emailVerified: true, mobileVerified });
    await d.onRegistered?.(customerId, name).catch(() => undefined);
    const app2 = b.app === true || b.app === 'true';
    return reply.code(201).send({ token: d.portal.sign(u, app2 ? 'app' : 'web'), customer: { name: u.name, phone: u.phone, mustChangePassword: false } });
  });
}
