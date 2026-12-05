/**
 * Self-registration for NEW customers (customer portal web + customer app). Manual verification: the form creates a
 * PENDING request; the Marketplace Team or super admin calls the number, approves and emails the one-time temporary
 * password (see /api/portal-admin/login-requests). Existing customers keep signing in with mobile/email + password.
 * The email-OTP endpoints below stay for older app builds but are no longer required to register.
 */
import type { FastifyInstance } from 'fastify';
import type { Db } from './db.js';
import type { Bus } from './bus.js';
import { phoneKey } from './customers.js';
import { OtpError, OtpService, normEmail, type OtpChannel } from './otp.js';
import type { PortalStore } from './portal.js';

const PURPOSE = 'register';
export interface SignupDeps { db: Db; bus: Bus; otp: OtpService; portal: PortalStore; customers: unknown; onRegistered?: (customerId: string, name: string) => Promise<void> }
export const signupEnabled = (otp: OtpService) => otp.available('email');

export function registerCustomerSignup(app: FastifyInstance, d: SignupDeps) {
  const status = () => ({ enabled: true, manual: true, email: d.otp.available('email'), mobile: d.otp.available('sms'), codeLength: d.otp.cfg.size, validityMinutes: d.otp.cfg.validityMin, resendSeconds: d.otp.cfg.cooldownSec });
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

  /**
   * Manual registration (no SMS/SMTP needed): name, mobile and email are required; company, city and GST optional.
   * Creates a PENDING request only. No password is chosen here: after the team calls the number and approves, a one-time
   * temporary password is shown to the approver, who emails it; the customer must change it at first sign-in.
   * Duplicates get one generic message that does not say which detail matched or what the account is.
   */
  app.post<{ Body: Record<string, unknown> }>('/api/portal/auth/register', async (req, reply) => {
    const b = req.body ?? {};
    const s = (k: string, n: number) => String(b[k] ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
    const thanks = { ok: true, status: 'PENDING', message: 'Thanks, our team will call you to verify and email your login details.' };
    if (s('website', 200) || s('hp', 200)) return reply.code(202).send(thanks); // honeypot: bots get the same answer, nothing is stored
    const ipKey = `se:signup:${req.ip}`;
    if (Number((await d.bus.get(ipKey)) ?? 0) >= 5) return reply.code(429).send({ error: 'Too many registrations from this network. Try again later.', code: 'rate' });
    const fail = (status: number, error: string, code: string) => reply.code(status).send({ error, code });
    const name = s('name', 120), company = s('company', 160), city = s('city', 120), gst = s('gst', 20).toUpperCase().replace(/\s/g, '');
    const email = normEmail(b.email), phone = indianMobile(s('phone', 40));
    if (!name || name.length < 2) return fail(400, 'Enter your name', 'name');
    if (!phone) return fail(400, 'Enter a valid 10-digit Indian mobile number (+91 optional)', 'phone');
    if (!email || !EMAIL_RE.test(email)) return fail(400, 'Enter a valid email address', 'email');
    if (gst && !GST_RE.test(gst)) return fail(400, 'Enter a valid 15-character GSTIN, or leave it empty', 'gst');
    await d.bus.incr(ipKey, 3600);
    if (await d.portal.identityTaken(phone, email)) return fail(409, 'We could not register these details. If you already have an account, sign in or contact Source Easy.', 'exists');
    const r = await d.portal.register({ name, phone, email, company: company || null, city: city || null, gst: gst || null });
    await d.portal.audit({ id: null, kind: 'PUBLIC' }, 'REGISTERED', r.id, { ip: req.ip, app: b.app === true || b.app === 'true' });
    await d.onRegistered?.(r.id, name).catch(() => undefined);
    return reply.code(202).send(thanks);
  });
}

export const EMAIL_RE = /^[^@\s]{1,64}@[^@\s.]+(\.[^@\s.]+)+$/;
export const GST_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
/** Indian 10-digit mobile (6-9 start), with optional +91 / 91 / 0 prefix and spaces. Returns "+91 XXXXXXXXXX" or null. */
export function indianMobile(raw: string): string | null {
  let d = raw.replace(/[\s\-().]/g, '');
  if (d.startsWith('+91')) d = d.slice(3); else if (/^91\d{10}$/.test(d)) d = d.slice(2); else if (/^0\d{10}$/.test(d)) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? `+91 ${d}` : null;
}
