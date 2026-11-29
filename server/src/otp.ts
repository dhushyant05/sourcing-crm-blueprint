/**
 * One-time codes for NEW customer registration (email now; mobile/SMS later behind MOBILE_OTP_ENABLED).
 *
 * Ported natively from sauravhathi/otp-service (MIT, https://github.com/sauravhathi/otp-service) so no extra service
 * runs on the 1.8 GB VPS. Kept from that design: numeric codes of OTP_SIZE digits (default 6), a validity window of
 * OTP_VALIDITY_PERIOD_MINUTES (default 5), at most 3 generate calls per address per window, a code is deleted on
 * successful verify, `POST …/otp/generate` → `{ message }` and `POST …/otp/verify` → `{ message }` (errors as
 * `{ error }`), its email layout (header with organisation name, big code, footer), and its email validator rules.
 * Hardened here: codes come from crypto.randomInt (not Math.random), only an HMAC of the code is stored (in Redis,
 * never in Postgres), 5 wrong guesses burn the code, a 30 s resend cooldown, per-IP hourly limits, and a successful
 * verify returns a short-lived signed ticket that registration must present (so the code itself is never re-sent).
 */
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import type { Bus } from './bus.js';
import { phoneKey } from './customers.js';

export type OtpChannel = 'email' | 'sms';
export class OtpError extends Error { constructor(msg: string, public status = 400, public appCode?: string) { super(msg); } }

export interface OtpConfig {
  size: number; validityMin: number; maxGenerate: number; maxVerify: number; cooldownSec: number; perIpHour: number;
  organization: string; mobileEnabled: boolean;
}
export function otpConfigFromEnv(env: NodeJS.ProcessEnv = process.env): OtpConfig {
  const n = (v: unknown, d: number, lo: number, hi: number) => { const x = Number(v); return Number.isFinite(x) && x >= lo && x <= hi ? Math.trunc(x) : d; };
  return {
    size: n(env.OTP_SIZE, 6, 4, 10), validityMin: n(env.OTP_VALIDITY_PERIOD_MINUTES, 5, 1, 30), maxGenerate: 3, maxVerify: 5,
    cooldownSec: n(env.OTP_RESEND_COOLDOWN_SECONDS, 30, 0, 600), perIpHour: n(env.OTP_PER_IP_PER_HOUR, 20, 1, 1000),
    organization: String(env.OTP_ORGANIZATION ?? 'Source Easy').replace(/[\r\n<>"]/g, '').slice(0, 60) || 'Source Easy',
    mobileEnabled: String(env.MOBILE_OTP_ENABLED ?? '').toLowerCase() === 'true',
  };
}

// ---------------------------------------------------------------- delivery
export interface OtpSender { readonly enabled: boolean; readonly name: string; send(to: string, code: string, cfg: OtpConfig): Promise<void> }
export const disabledOtp = (name = 'disabled'): OtpSender => ({ enabled: false, name, async send() { throw new OtpError('Verification codes are not available right now', 503, 'otp_unavailable'); } });

/** otp-service's email layout, re-branded. Plain-text part included. */
export function otpEmail(code: string, org: string, validityMin: number) {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
  const o = esc(org);
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${o} OTP</title></head>
<body style="font-family:Arial,sans-serif;background-color:#f8f8f8;margin:0;padding:0">
<div style="max-width:600px;margin:0 auto;background-color:#ffffff;border-radius:5px;box-shadow:0 4px 8px 0 rgba(0,0,0,0.2)">
<div style="background-color:#0f6e8c;color:#ffffff;padding:20px;text-align:center;border-top-left-radius:5px;border-top-right-radius:5px">
<h1 style="margin:0">${o}</h1><p style="font-size:14px;color:#ffffff">You received this email because you are creating a ${o} customer account.</p></div>
<div style="padding:20px;text-align:center"><p>Your One-Time Password (OTP) is:</p><p style="font-size:32px;font-weight:bold;color:#0f6e8c;letter-spacing:4px">${esc(code)}</p>
<p style="color:#555">It expires in ${validityMin} minutes. Never share it with anyone, including ${o} staff.</p></div>
<div style="border:1px dashed #cccccc;border-width:2px 0;padding:20px;text-align:center;color:#555">If you did not ask for this code you can ignore this email.<br><a href="https://sourceeasy.in" style="color:#0f6e8c">sourceeasy.in</a></div>
</div></body></html>`;
  return { subject: `${org} verification code: ${code}`, text: `Your ${org} One-Time Password (OTP) is ${code}. It expires in ${validityMin} minutes. Never share it with anyone.`, html };
}

type Fetch = typeof fetch;
/**
 * Email OTP sender from env. OTP_EMAIL_PROVIDER:
 *  - smtp     : SMTP_HOST, SMTP_PORT (465/587), SMTP_USER, SMTP_PASS, SMTP_FROM (Gmail: smtp.gmail.com + an App Password, as in otp-service)
 *  - postmark : reuses EMAIL_API_TOKEN (+ EMAIL_NOTIFY_FROM) from the email channel settings
 *  - http     : NOTIFY_EMAIL_API_URL / NOTIFY_EMAIL_API_KEY / NOTIFY_EMAIL_FROM (generic JSON POST)
 *  - console  : logs the code to the server log (development / staging only; refused when NODE_ENV=production)
 *  - unset/disabled : off → self-registration is hidden and the existing login-request flow stays.
 */
export function emailOtpFromEnv(env: NodeJS.ProcessEnv = process.env, http: Fetch = fetch, log: (m: string) => void = (m) => console.log(m)): OtpSender {
  const p = String(env.OTP_EMAIL_PROVIDER ?? '').toLowerCase();
  const send = async (to: string, code: string, cfg: OtpConfig, deliver: (m: ReturnType<typeof otpEmail>) => Promise<void>) => deliver(otpEmail(code, cfg.organization, cfg.validityMin));
  if (p === 'console') {
    if (env.NODE_ENV === 'production' && env.OTP_ALLOW_CONSOLE !== 'true') return disabledOtp('console (refused in production)');
    return { enabled: true, name: 'console', async send(to, code) { log(`[otp] email code for ${to}: ${code}`); } };
  }
  if (p === 'smtp') {
    const host = env.SMTP_HOST, user = env.SMTP_USER, pass = env.SMTP_PASS, from = env.SMTP_FROM || env.SMTP_USER;
    if (!host || !user || !pass || !from) return disabledOtp('smtp (incomplete)');
    const port = Number(env.SMTP_PORT ?? 465);
    let tx: any = null;
    return { enabled: true, name: 'smtp', async send(to, code, cfg) {
      if (!tx) { const nm: any = await import('nodemailer' as string); tx = (nm.default ?? nm).createTransport({ host, port, secure: port === 465, auth: { user, pass }, pool: true }); }
      await send(to, code, cfg, async (m) => { await tx.sendMail({ from: `"${cfg.organization}" <${from}>`, to, subject: m.subject, text: m.text, html: m.html }); });
    } };
  }
  if (p === 'postmark') {
    const token = env.EMAIL_API_TOKEN, from = env.EMAIL_NOTIFY_FROM || env.EMAIL_CUSTOMER_ADDRESS;
    if (!token || !from) return disabledOtp('postmark (incomplete)');
    return { enabled: true, name: 'postmark', async send(to, code, cfg) {
      await send(to, code, cfg, async (m) => {
        const r = await http('https://api.postmarkapp.com/email', { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', 'x-postmark-server-token': token },
          body: JSON.stringify({ From: `"${cfg.organization}" <${from}>`, To: to, Subject: m.subject, TextBody: m.text, HtmlBody: m.html, MessageStream: 'outbound' }) });
        if (!r.ok) throw new Error(`postmark ${r.status}`);
      });
    } };
  }
  if (p === 'http') {
    const url = env.NOTIFY_EMAIL_API_URL, key = env.NOTIFY_EMAIL_API_KEY, from = env.NOTIFY_EMAIL_FROM;
    if (!url || !key || !from || !/^https:\/\//.test(url)) return disabledOtp('http (incomplete)');
    return { enabled: true, name: 'http', async send(to, code, cfg) {
      await send(to, code, cfg, async (m) => {
        const r = await http(url, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ from, to, subject: m.subject, text: m.text, html: m.html }) });
        if (!r.ok) throw new Error(`email api ${r.status}`);
      });
    } };
  }
  return disabledOtp();
}

/**
 * SMS OTP sender (mobile verification is OFF until MOBILE_OTP_ENABLED=true). OTP_SMS_PROVIDER:
 *  msg91 (OTP_SMS_API_KEY = authkey, OTP_SMS_TEMPLATE_ID), 2factor (OTP_SMS_API_KEY, optional OTP_SMS_TEMPLATE_ID = template name),
 *  fast2sms (OTP_SMS_API_KEY; "otp" route), twilio (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM), console (dev only).
 * Numbers are sent as Indian 91XXXXXXXXXX unless they already carry another country code.
 */
export function smsOtpFromEnv(env: NodeJS.ProcessEnv = process.env, http: Fetch = fetch, log: (m: string) => void = (m) => console.log(m)): OtpSender {
  if (String(env.MOBILE_OTP_ENABLED ?? '').toLowerCase() !== 'true') return disabledOtp('mobile OTP disabled');
  const p = String(env.OTP_SMS_PROVIDER ?? '').toLowerCase(), key = env.OTP_SMS_API_KEY ?? '', tpl = env.OTP_SMS_TEMPLATE_ID ?? '';
  const intl = (to: string) => { const d = to.replace(/\D/g, ''); return d.length === 10 ? `91${d}` : d; };
  const ok = async (r: Response, what: string) => { if (!r.ok) throw new Error(`${what} ${r.status}`); };
  switch (p) {
    case 'console':
      if (env.NODE_ENV === 'production' && env.OTP_ALLOW_CONSOLE !== 'true') return disabledOtp('console (refused in production)');
      return { enabled: true, name: 'console', async send(to, code) { log(`[otp] sms code for ${to}: ${code}`); } };
    case 'msg91':
      if (!key || !tpl) return disabledOtp('msg91 (incomplete)');
      return { enabled: true, name: 'msg91', async send(to, code) {
        await ok(await http(`https://control.msg91.com/api/v5/otp?template_id=${encodeURIComponent(tpl)}&mobile=${intl(to)}&otp=${code}`, { method: 'POST', headers: { authkey: key, 'content-type': 'application/json' }, body: '{}' }), 'msg91');
      } };
    case '2factor':
      if (!key) return disabledOtp('2factor (incomplete)');
      return { enabled: true, name: '2factor', async send(to, code) {
        await ok(await http(`https://2factor.in/API/V1/${encodeURIComponent(key)}/SMS/${intl(to)}/${code}${tpl ? `/${encodeURIComponent(tpl)}` : ''}`), '2factor');
      } };
    case 'fast2sms':
      if (!key) return disabledOtp('fast2sms (incomplete)');
      return { enabled: true, name: 'fast2sms', async send(to, code) {
        await ok(await http('https://www.fast2sms.com/dev/bulkV2', { method: 'POST', headers: { authorization: key, 'content-type': 'application/json' }, body: JSON.stringify({ route: 'otp', variables_values: code, numbers: intl(to).slice(-10) }) }), 'fast2sms');
      } };
    case 'twilio': {
      const sid = env.TWILIO_ACCOUNT_SID, tok = env.TWILIO_AUTH_TOKEN, from = env.TWILIO_FROM;
      if (!sid || !tok || !from) return disabledOtp('twilio (incomplete)');
      return { enabled: true, name: 'twilio', async send(to, code, cfg) {
        const body = new URLSearchParams({ To: `+${intl(to)}`, From: from, Body: `${code} is your ${cfg.organization} verification code. It expires in ${cfg.validityMin} minutes.` });
        await ok(await http(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, { method: 'POST', headers: { authorization: `Basic ${Buffer.from(`${sid}:${tok}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' }, body }), 'twilio');
      } };
    }
    default: return disabledOtp('mobile OTP: no provider');
  }
}

// ---------------------------------------------------------------- validation (otp-service validator rules, relaxed local-part minimum)
export const normEmail = (e: unknown) => { const s = String(e ?? '').trim().toLowerCase().slice(0, 160); return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(s) ? s : null; };
export const normPhone = (p: unknown) => phoneKey(String(p ?? '').slice(0, 40));
export function targetOf(channel: OtpChannel, raw: unknown) { const t = channel === 'email' ? normEmail(raw) : normPhone(raw); if (!t) throw new OtpError(channel === 'email' ? 'Enter a valid email address' : 'Enter a valid mobile number', 400, 'target'); return t; }

// ---------------------------------------------------------------- service
interface Stored { h: string; exp: number; tries: number }
export class OtpService {
  constructor(private bus: Bus, private secret: string, public cfg: OtpConfig, public email: OtpSender, public sms: OtpSender, private now: () => number = Date.now,
    private gen: (size: number) => string = (size) => Array.from({ length: size }, () => String(randomInt(10))).join('')) {}
  sender(c: OtpChannel) { return c === 'email' ? this.email : this.sms; }
  available(c: OtpChannel) { return c === 'email' ? this.email.enabled : this.cfg.mobileEnabled && this.sms.enabled; }
  private hash(purpose: string, c: OtpChannel, t: string, code: string) { return createHmac('sha256', this.secret).update(`otp:v1:${purpose}:${c}:${t}:${code}`).digest('base64url'); }
  private k(purpose: string, c: OtpChannel, t: string, what: string) { return `se:otp:${what}:${purpose}:${c}:${t}`; }

  /** otp-service `generateOtp` + send. Returns the seconds until a resend is allowed. */
  async generate(purpose: string, channel: OtpChannel, raw: unknown, ip: string) {
    if (!this.available(channel)) throw new OtpError(channel === 'sms' ? 'Mobile verification is not available yet' : 'Email verification is not available right now', 503, 'otp_unavailable');
    const t = targetOf(channel, raw), win = this.cfg.validityMin * 60;
    const cool = this.k(purpose, channel, t, 'cool');
    if (await this.bus.get(cool)) throw new OtpError(`Please wait ${this.cfg.cooldownSec} seconds before asking for another code`, 429, 'cooldown');
    if ((await this.bus.incr(`se:otp:ip:${ip}`, 3600)) > this.cfg.perIpHour) throw new OtpError('Too many codes requested. Try again later.', 429, 'rate');
    if ((await this.bus.incr(this.k(purpose, channel, t, 'gen'), win)) > this.cfg.maxGenerate) throw new OtpError('Maximum attempts reached. Try again later.', 429, 'max_attempts');
    const code = this.gen(this.cfg.size);
    await this.bus.set(this.k(purpose, channel, t, 'code'), JSON.stringify({ h: this.hash(purpose, channel, t, code), exp: this.now() + win * 1000, tries: 0 } satisfies Stored), win);
    if (this.cfg.cooldownSec) await this.bus.set(cool, '1', this.cfg.cooldownSec);
    try { await this.sender(channel).send(t, code, this.cfg); }
    catch (e) { await this.bus.del(this.k(purpose, channel, t, 'code')); throw e instanceof OtpError ? e : new OtpError('We could not send the code. Please try again.', 502, 'send_failed'); }
    return { target: t, resendInSec: this.cfg.cooldownSec, expiresInSec: win };
  }

  /** otp-service `verifyOtp`: success deletes the code and returns a signed ticket valid for 30 minutes. */
  async verify(purpose: string, channel: OtpChannel, raw: unknown, codeRaw: unknown) {
    const t = targetOf(channel, raw), code = String(codeRaw ?? '').trim();
    if (!new RegExp(`^\\d{${this.cfg.size}}$`).test(code)) throw new OtpError('Invalid OTP', 400, 'invalid');
    const key = this.k(purpose, channel, t, 'code'), raw2 = await this.bus.get(key);
    const s: Stored | null = raw2 ? JSON.parse(raw2) : null;
    if (!s || s.exp < this.now()) { await this.bus.del(key); throw new OtpError('Invalid OTP', 400, 'invalid'); }
    const want = Buffer.from(s.h), got = Buffer.from(this.hash(purpose, channel, t, code));
    if (want.length !== got.length || !timingSafeEqual(want, got)) {
      s.tries++;
      if (s.tries >= this.cfg.maxVerify) { await this.bus.del(key); throw new OtpError('Too many wrong codes. Ask for a new one.', 429, 'locked'); }
      await this.bus.set(key, JSON.stringify(s), Math.max(1, Math.ceil((s.exp - this.now()) / 1000)));
      throw new OtpError('Invalid OTP', 400, 'invalid');
    }
    await this.bus.del(key); await this.bus.del(this.k(purpose, channel, t, 'gen'));
    return { target: t, ticket: this.ticket(purpose, channel, t) };
  }
  ticket(purpose: string, channel: OtpChannel, t: string, ttlSec = 1800) {
    const exp = Math.floor(this.now() / 1000) + ttlSec, body = `${purpose}|${channel}|${t}|${exp}`;
    return `${Buffer.from(body).toString('base64url')}.${createHmac('sha256', this.secret).update(`otp-ticket:v1:${body}`).digest('base64url')}`;
  }
  /** Returns the verified target, or null. */
  checkTicket(purpose: string, channel: OtpChannel, ticket: unknown): string | null {
    const [b, sig] = String(ticket ?? '').split('.'); if (!b || !sig) return null;
    const body = Buffer.from(b, 'base64url').toString();
    const want = Buffer.from(createHmac('sha256', this.secret).update(`otp-ticket:v1:${body}`).digest('base64url')), got = Buffer.from(sig);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
    const [p, c, t, exp] = body.split('|');
    return p === purpose && c === channel && Number(exp) * 1000 > this.now() ? t : null;
  }
}
