/**
 * Super-admin "Integrations": AI search (OpenRouter), email sending (registration codes + customer notifications),
 * the support email channel, and mobile OTP / SMS. Same security pattern as the Cashfree keys (PR #58):
 *  - secrets are AES-256-GCM ciphertext; the key is derived from JWT_SECRET via HKDF-SHA256 with a DISTINCT info label,
 *  - secrets never go back to the client: only "saved •••• last4" with who/when; a blank secret keeps the saved one,
 *  - every change/test/removal is audited without values,
 *  - a saved row overrides env for that integration (no restart: listeners re-apply the effective config), env stays the fallback,
 *  - super admin only (403 for everyone else).
 * Email sending and SMS only go live after a successful test of the SAVED settings ("saved and tested"): editing any field
 * invalidates the test (fingerprint), so a half-typed setup can never switch registration codes on.
 */
import { createHmac, hkdfSync } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Db } from './db.js';
import { seal, unseal, last4 } from './payment-settings.js';
import { emailConfigFromEnv, emailStatus, senderFromConfig, type EmailConfig } from './email-channel.js';
import { otpEmail, smsOtpFromEnv, normPhone, type OtpSender, type OtpConfig } from './otp.js';
import type { EmailAdapter } from './notify.js';
import type { AiSettingsOverride } from './ai-search.js';

export type ProviderId = 'ai_search' | 'email' | 'support_email' | 'sms' | 'mail_server';
export const PROVIDER_IDS: ProviderId[] = ['mail_server', 'ai_search', 'email', 'support_email', 'sms'];
/** SMTP presets for "Email sending" (same hosts as the in-app mailbox presets). */
export const SMTP_PRESETS: Record<string, { host: string; port: number; security: 'ssl' | 'starttls' }> = { zoho_in: { host: 'smtp.zoho.in', port: 465, security: 'ssl' }, google: { host: 'smtp.gmail.com', port: 465, security: 'ssl' } };
type Kind = 'text' | 'url' | 'number' | 'select' | 'email' | 'host';
export interface FieldDef {
  name: string; label: string; kind: Kind; secret?: boolean; options?: string[]; default?: string | number; placeholder?: string; help?: string;
  min?: number; max?: number; showIf?: { field: string; in: string[] };
}
export interface ProviderDef { id: ProviderId; title: string; description: string; requiresTest: boolean; defaultEnabled: boolean; fields: FieldDef[] }

export const AI_DEFAULTS = { baseUrl: 'https://openrouter.ai/api/v1', model: 'google/gemini-2.5-flash-lite', embedModel: 'openai/text-embedding-3-small' };

export const DEFS: Record<ProviderId, ProviderDef> = {
  ai_search: {
    id: 'ai_search', title: 'AI search', requiresTest: false, defaultEnabled: false,
    description: 'Natural-language product search (RAG) through OpenRouter or any OpenAI-compatible endpoint. Turns the search bar sparkle on for customers.',
    fields: [
      { name: 'apiKey', label: 'API key', kind: 'text', secret: true, placeholder: 'sk-or-…', help: 'OpenRouter key. Stored encrypted; never shown again.' },
      { name: 'baseUrl', label: 'Endpoint (base URL)', kind: 'url', default: AI_DEFAULTS.baseUrl, help: 'OpenAI-compatible base URL (…/chat/completions and …/embeddings are appended).' },
      { name: 'model', label: 'Chat model', kind: 'text', default: AI_DEFAULTS.model, help: 'Understands the query and reranks results.' },
      { name: 'embedModel', label: 'Embedding model', kind: 'text', default: AI_DEFAULTS.embedModel, help: 'Changing it requires “Rebuild AI index”.' },
      { name: 'embedBaseUrl', label: 'Separate embeddings endpoint (optional)', kind: 'url', help: 'Leave blank to use the endpoint above.' },
      { name: 'embedApiKey', label: 'Separate embeddings key (optional)', kind: 'text', secret: true, help: 'Leave blank to use the API key above.' },
      { name: 'ratePerMin', label: 'AI searches per IP per minute', kind: 'number', default: 15, min: 1, max: 1000 },
      { name: 'llmPerHour', label: 'Model-backed searches per IP per hour', kind: 'number', default: 60, min: 1, max: 10000 },
      { name: 'dailyCap', label: 'Daily cap (all visitors)', kind: 'number', default: 3000, min: 1, max: 1000000, help: 'Bounds the monthly bill.' },
    ],
  },
  email: {
    id: 'email', title: 'Email sending', requiresTest: true, defaultEnabled: true,
    description: 'Outgoing mail for registration codes and customer notifications. Registration email codes switch on automatically after a successful test email.',
    fields: [
      { name: 'provider', label: 'Provider', kind: 'select', options: ['smtp', 'http'], default: 'smtp' },
      { name: 'fromAddress', label: 'From address', kind: 'email', placeholder: 'support@sourceeasy.in' },
      { name: 'fromName', label: 'From name', kind: 'text', default: 'Source Easy' },
      { name: 'smtpPreset', label: 'Mail service', kind: 'select', options: ['zoho_in', 'google', 'custom'], default: 'zoho_in', help: 'zoho_in = Zoho Mail India (smtp.zoho.in:465 SSL), google = Gmail / Workspace (smtp.gmail.com:465 SSL, App Password), custom = enter the host below.', showIf: { field: 'provider', in: ['smtp'] } },
      { name: 'smtpHost', label: 'SMTP host', kind: 'host', placeholder: 'leave blank to use the mail service above', showIf: { field: 'provider', in: ['smtp'] } },
      { name: 'smtpPort', label: 'SMTP port', kind: 'number', min: 1, max: 65535, placeholder: '465', showIf: { field: 'provider', in: ['smtp'] } },
      { name: 'smtpSecurity', label: 'Security', kind: 'select', options: ['auto', 'ssl', 'starttls'], default: 'auto', help: 'auto = SSL on port 465, STARTTLS otherwise.', showIf: { field: 'provider', in: ['smtp'] } },
      { name: 'smtpUser', label: 'SMTP user', kind: 'text', showIf: { field: 'provider', in: ['smtp'] } },
      { name: 'smtpPass', label: 'SMTP password', kind: 'text', secret: true, help: 'Zoho and Google: use an App Password, not the normal sign-in password.', showIf: { field: 'provider', in: ['smtp'] } },
      { name: 'apiUrl', label: 'API URL', kind: 'url', help: 'HTTPS endpoint that accepts {from,to,subject,text,html}.', showIf: { field: 'provider', in: ['http'] } },
      { name: 'apiKey', label: 'API key', kind: 'text', secret: true, showIf: { field: 'provider', in: ['http'] } },
    ],
  },
  support_email: {
    id: 'support_email', title: 'Support email channel', requiresTest: false, defaultEnabled: false,
    description: 'Turns customer and supplier email into conversations in the team inboxes (PR #47). Point your provider’s inbound webhook at the URL shown below.',
    fields: [
      { name: 'provider', label: 'Provider', kind: 'select', options: ['postmark', 'generic'], default: 'postmark' },
      { name: 'apiUrl', label: 'API URL', kind: 'url', help: 'Generic provider only (Postmark uses its own).', showIf: { field: 'provider', in: ['generic'] } },
      { name: 'apiToken', label: 'API token', kind: 'text', secret: true },
      { name: 'inboundSecret', label: 'Inbound webhook secret', kind: 'text', secret: true, help: '24+ characters. Send it as Authorization: Bearer … or X-Inbound-Secret.' },
      { name: 'customerAddress', label: 'Customer support address', kind: 'email', placeholder: 'support@sourceeasy.in' },
      { name: 'supplierAddress', label: 'Supplier address', kind: 'email', placeholder: 'suppliers@sourceeasy.in' },
      { name: 'notifyFrom', label: 'Notification “from” address', kind: 'email', help: 'Defaults to the customer address.' },
      { name: 'fromName', label: 'From name', kind: 'text', default: 'Source Easy' },
    ],
  },
  mail_server: {
    id: 'mail_server', title: 'Mail server (own email)', requiresTest: false, defaultEnabled: false,
    description: 'The in-app mailbox: staff read and send @sourceeasy.in mail inside Source Easy. Mail stays in real mailboxes at Zoho Mail (India, default) or Google; each mailbox login and app password is added under Settings → Mailboxes. When on, login details and customer notification emails are also sent from the mailbox below (copy in its Sent folder).',
    fields: [
      { name: 'domain', label: 'Email domain', kind: 'host', default: 'sourceeasy.in' },
      { name: 'notifyMailbox', label: 'Send login details and customer emails from', kind: 'email', placeholder: 'support@sourceeasy.in', help: 'One of the mailboxes in Settings → Mailboxes (a Gmail address works too). Blank = support@ your domain, else the shared catch-all mailbox.' },
      { name: 'fromName', label: 'Sender name for those emails', kind: 'text', default: 'Source Easy' },
      { name: 'pollSeconds', label: 'Check for new mail every (seconds)', kind: 'number', default: 60, min: 20, max: 3600 },
      { name: 'initialDays', label: 'On first connect, import the last (days)', kind: 'number', default: 30, min: 1, max: 365 },
    ],
  },
  sms: {
    id: 'sms', title: 'Mobile OTP / SMS', requiresTest: true, defaultEnabled: false,
    description: 'Mobile number verification for new customers (later). It stays off until enabled AND a test SMS has succeeded; turning it on makes the mobile code part of registration.',
    fields: [
      { name: 'provider', label: 'Provider', kind: 'select', options: ['msg91', '2factor', 'fast2sms', 'twilio'], default: 'msg91' },
      { name: 'apiKey', label: 'API key / authkey', kind: 'text', secret: true, showIf: { field: 'provider', in: ['msg91', '2factor', 'fast2sms'] } },
      { name: 'templateId', label: 'Template ID', kind: 'text', help: 'MSG91: required. 2Factor: optional template name.', showIf: { field: 'provider', in: ['msg91', '2factor'] } },
      { name: 'senderId', label: 'Sender ID', kind: 'text', help: 'DLT sender / header (optional).', showIf: { field: 'provider', in: ['msg91', '2factor', 'fast2sms'] } },
      { name: 'twilioSid', label: 'Twilio Account SID', kind: 'text', showIf: { field: 'provider', in: ['twilio'] } },
      { name: 'twilioToken', label: 'Twilio Auth Token', kind: 'text', secret: true, showIf: { field: 'provider', in: ['twilio'] } },
      { name: 'twilioFrom', label: 'Twilio From number', kind: 'text', placeholder: '+1…', showIf: { field: 'provider', in: ['twilio'] } },
    ],
  },
};

export class IntegrationError extends Error { constructor(msg: string, public status = 400, public appCode = 'invalid', public field?: string) { super(msg); } }
const INFO = 'source-easy/integration-settings/v1'; // distinct from the payment-gateway label
export const integrationKey = (root: string) => Buffer.from(hkdfSync('sha256', Buffer.from(root, 'utf8'), Buffer.from('source-easy-settings'), Buffer.from(INFO), 32));
const CTRL = /[\u0000-\u001f\u007f]/;

export interface Effective {
  provider: ProviderId; enabled: boolean; values: Record<string, string>; secrets: Record<string, string>;
  /** enabled, and (for email/SMS) the SAVED settings passed a test */
  active: boolean; tested: { ok: boolean; at: string | null; current: boolean }; unreadable: boolean;
}
export interface Mailer { name: string; send(m: { to: string; subject: string; text: string; html?: string }): Promise<void> }
export type SmtpFactory = (o: { host: string; port: number; secure: boolean; requireTLS: boolean; auth: { user: string; pass: string } }) => { sendMail(m: any): Promise<unknown> };
export interface IntegrationDeps { fetch?: typeof fetch; smtp?: SmtpFactory; env?: NodeJS.ProcessEnv; appUrl?: string; log?: { warn: (o: unknown, m?: string) => void } }
export interface Hooks {
  aiTest?: () => Promise<{ ok: boolean; message: string; details?: unknown }>;
  mailTest?: () => Promise<{ ok: boolean; message: string; details?: unknown }>;
  envConfigured?: (p: ProviderId) => boolean;
}

const clip = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const EMAIL_RE = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;

function checkField(f: FieldDef, raw: unknown): string {
  if (f.kind === 'number') {
    if (raw === '' || raw == null) return '';
    const n = Number(raw);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < (f.min ?? 0) || n > (f.max ?? 1e9)) throw new IntegrationError(`${f.label} must be a whole number between ${f.min ?? 0} and ${f.max ?? 1e9}`, 400, 'invalid', f.name);
    return String(n);
  }
  const s = clip(raw, f.secret ? 500 : 300);
  if (!s) return '';
  if (CTRL.test(s)) throw new IntegrationError(`${f.label} has unexpected characters`, 400, 'invalid', f.name);
  if (f.kind === 'select' && !f.options!.includes(s)) throw new IntegrationError(`${f.label}: choose one of ${f.options!.join(', ')}`, 400, 'invalid', f.name);
  if (f.kind === 'url') { let u: URL | null = null; try { u = new URL(s); } catch { /* below */ } if (!u || u.protocol !== 'https:' || u.username || u.password) throw new IntegrationError(`${f.label} must be an https:// URL (no credentials in it)`, 400, 'invalid', f.name); return s.replace(/\/+$/, ''); }
  if (f.kind === 'email') { if (!EMAIL_RE.test(s)) throw new IntegrationError(`${f.label} must be an email address`, 400, 'invalid', f.name); return s.toLowerCase(); }
  if (f.kind === 'host' && !HOST_RE.test(s)) throw new IntegrationError(`${f.label} must be a host name`, 400, 'invalid', f.name);
  if (/[<>"\\]/.test(s) && !f.secret) throw new IntegrationError(`${f.label} has unexpected characters`, 400, 'invalid', f.name);
  return s;
}

/** Which required inputs are still missing for an ENABLED integration (env key counts for AI). */
export function missing(p: ProviderId, v: Record<string, string>, s: Record<string, string>, envKey = false): string[] {
  const m: string[] = []; const need = (c: unknown, label: string) => { if (!c) m.push(label); };
  const val = (k: string, d = '') => v[k] || d;
  if (p === 'ai_search') need(s.apiKey || envKey, 'API key');
  if (p === 'email') {
    need(val('fromAddress'), 'From address');
    const pr = val('provider', 'smtp');
    if (pr === 'smtp') { if ((v.smtpPreset || (v.smtpHost ? 'custom' : 'zoho_in')) === 'custom') need(v.smtpHost, 'SMTP host'); need(v.smtpUser, 'SMTP user'); need(s.smtpPass, 'SMTP password'); }
    if (pr === 'http') { need(v.apiUrl, 'API URL'); need(s.apiKey, 'API key'); }
  }
  if (p === 'support_email') {
    need(s.apiToken, 'API token'); need(s.inboundSecret, 'Inbound webhook secret');
    if (s.inboundSecret && s.inboundSecret.length < 24) m.push('Inbound webhook secret (24+ characters)');
    need(v.customerAddress || v.supplierAddress, 'Customer or supplier address');
    if (val('provider', 'postmark') === 'generic') need(v.apiUrl, 'API URL');
  }
  if (p === 'sms') {
    const pr = val('provider', 'msg91');
    if (pr === 'msg91') { need(s.apiKey, 'API key'); need(v.templateId, 'Template ID'); }
    if (pr === '2factor' || pr === 'fast2sms') need(s.apiKey, 'API key');
    if (pr === 'twilio') { need(v.twilioSid, 'Twilio Account SID'); need(s.twilioToken, 'Twilio Auth Token'); need(v.twilioFrom, 'Twilio From number'); }
  }
  return m;
}

/** Redacts every secret value (and anything that looks like a bearer token) from an error message. */
export function safeMessage(e: unknown, secrets: string[] = []): string {
  let m = e instanceof Error ? e.message : String(e);
  for (const s of secrets) if (s && s.length >= 4) m = m.split(s).join('***');
  m = m.replace(/(bearer|basic|token|key|authorization)[=:\s]+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 ***').replace(/[\r\n]+/g, ' ');
  return m.slice(0, 200);
}

export function buildMailer(e: Effective, d: { fetch: typeof fetch; smtp?: SmtpFactory }): Mailer | null {
  const v = e.values, s = e.secrets, from = v.fromAddress, name = (v.fromName || 'Source Easy').replace(/["\r\n<>]/g, '');
  if (!from) return null;
  const fmt = `"${name}" <${from}>`;
  const pr = v.provider || 'smtp';
  if (pr === 'smtp') {
    const preset = SMTP_PRESETS[v.smtpPreset || (v.smtpHost ? 'custom' : 'zoho_in')];
    const host = v.smtpHost || preset?.host;
    if (!host || !v.smtpUser || !s.smtpPass) return null;
    const port = Number(v.smtpPort || preset?.port || 465), sec = v.smtpSecurity || 'auto';
    const secure = sec === 'ssl' || (sec === 'auto' && port === 465);
    let tx: ReturnType<SmtpFactory> | null = null;
    return { name: 'smtp', async send(m) {
      if (!tx) {
        const o = { host, port, secure, requireTLS: !secure && sec !== 'auto' ? true : false, auth: { user: v.smtpUser!, pass: s.smtpPass! } };
        tx = d.smtp ? d.smtp(o) : (((await import('nodemailer' as string)) as any).default ?? (await import('nodemailer' as string))).createTransport({ ...o, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000 });
      }
      await tx!.sendMail({ from: fmt, to: m.to, subject: m.subject.replace(/[\r\n]+/g, ' '), text: m.text, ...(m.html ? { html: m.html } : {}) });
    } };
  }
  if (pr === 'postmark') { // legacy saved rows only (no longer offered in Settings)
    if (!s.apiKey) return null;
    return { name: 'postmark', async send(m) {
      const r = await d.fetch('https://api.postmarkapp.com/email', { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', 'x-postmark-server-token': s.apiKey! },
        body: JSON.stringify({ From: fmt, To: m.to, Subject: m.subject.replace(/[\r\n]+/g, ' '), TextBody: m.text, ...(m.html ? { HtmlBody: m.html } : {}), MessageStream: 'outbound' }), signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error(`postmark HTTP ${r.status}`);
    } };
  }
  if (pr === 'http') {
    if (!v.apiUrl || !s.apiKey) return null;
    return { name: 'http', async send(m) {
      const r = await d.fetch(v.apiUrl!, { method: 'POST', headers: { authorization: `Bearer ${s.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from, fromName: name, to: m.to, subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}) }), signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error(`email API HTTP ${r.status}`);
    } };
  }
  return null;
}
export const otpSenderFromMailer = (m: Mailer): OtpSender => ({ enabled: true, name: m.name, async send(to, code, cfg: OtpConfig) { const x = otpEmail(code, cfg.organization, cfg.validityMin); await m.send({ to, subject: x.subject, text: x.text, html: x.html }); } });
export const emailAdapterFromMailer = (m: Mailer): EmailAdapter => ({ enabled: true, async send(x) { await m.send({ to: x.to, subject: x.subject, text: x.text }); } });

/** Reuses the audited SMS adapters by presenting the saved settings to them in their env shape. */
export function smsSenderFrom(e: Effective, http: typeof fetch): OtpSender {
  const v = e.values, s = e.secrets, p = v.provider || 'msg91';
  const env: NodeJS.ProcessEnv = { MOBILE_OTP_ENABLED: 'true', OTP_SMS_PROVIDER: p, OTP_SMS_API_KEY: s.apiKey ?? '', OTP_SMS_TEMPLATE_ID: v.templateId ?? '', TWILIO_ACCOUNT_SID: v.twilioSid ?? '', TWILIO_AUTH_TOKEN: s.twilioToken ?? '', TWILIO_FROM: v.twilioFrom ?? '', NODE_ENV: 'production' };
  return smsOtpFromEnv(env, ((u: any, i: any) => http(u, { ...i, signal: AbortSignal.timeout(15000) })) as typeof fetch);
}
export function supportConfigFrom(e: Effective, base: EmailConfig): EmailConfig {
  const v = e.values, s = e.secrets;
  const c = emailConfigFromEnv({ EMAIL_CHANNEL_ENABLED: e.enabled ? 'true' : 'false', EMAIL_PROVIDER: v.provider || 'postmark', EMAIL_API_URL: v.apiUrl ?? '', EMAIL_API_TOKEN: s.apiToken ?? '', EMAIL_INBOUND_SECRET: s.inboundSecret ?? '',
    EMAIL_CUSTOMER_ADDRESS: v.customerAddress ?? '', EMAIL_SUPPLIER_ADDRESS: v.supplierAddress ?? '', EMAIL_NOTIFY_FROM: v.notifyFrom ?? '', EMAIL_FROM_NAME: v.fromName ?? 'Source Easy', APP_URL: base.appUrl });
  return c;
}

export function aiOverrideFrom(e: Effective | null): AiSettingsOverride | null {
  if (!e) return null;
  const v = e.values, s = e.secrets, n = (k: string) => (v[k] ? Number(v[k]) : undefined);
  return { enabled: e.enabled, apiKey: s.apiKey || undefined, baseUrl: v.baseUrl || undefined, model: v.model || undefined, embedModel: v.embedModel || undefined, embedBaseUrl: v.embedBaseUrl || undefined,
    embedApiKey: s.embedApiKey || undefined, ratePerMin: n('ratePerMin'), llmPerHour: n('llmPerHour'), dailyCap: n('dailyCap') };
}

type Row = { provider: string; enabled: boolean; config: Record<string, string>; secrets_enc: Record<string, string>; secrets_last4: Record<string, string>; tested_hash: string | null; tested_at: string | null; tested_ok: boolean | null; updated_by: string | null; updated_at: string };
type SaveBody = { enabled?: unknown; values?: Record<string, unknown>; secrets?: Record<string, unknown>; clear?: unknown };

export class IntegrationSettings {
  private key: Buffer;
  private cache = new Map<ProviderId, Effective>();
  private listeners: ((p: ProviderId, e: Effective | null) => void)[] = [];
  hooks: Hooks = {};
  readonly fetch: typeof fetch;
  constructor(private db: Db, rootSecret: string, private deps: IntegrationDeps = {}) {
    if (!rootSecret || rootSecret.length < 32) throw new Error('A server secret of at least 32 characters is required to encrypt integration keys');
    this.key = integrationKey(rootSecret); this.fetch = deps.fetch ?? fetch;
  }
  private fp(v: Record<string, string>, s: Record<string, string>) {
    const sort = (o: Record<string, string>) => Object.keys(o).sort().map((k) => [k, o[k]]);
    return createHmac('sha256', this.key).update(JSON.stringify([sort(v), sort(s)])).digest('base64url');
  }
  private row(p: ProviderId) { return this.db.get<Row>('SELECT * FROM integration_settings WHERE provider = ?', p); }
  private build(p: ProviderId, r: Row): Effective {
    const secrets: Record<string, string> = {}; let unreadable = false;
    for (const [k, enc] of Object.entries(r.secrets_enc ?? {})) { try { secrets[k] = unseal(this.key, enc); } catch { unreadable = true; } }
    const values = { ...(r.config ?? {}) };
    const def = DEFS[p]; const tested = !!r.tested_ok && r.tested_hash === this.fp(values, secrets) && !unreadable;
    const active = !unreadable && r.enabled && (!def.requiresTest || tested);
    return { provider: p, enabled: r.enabled, values, secrets, active, tested: { ok: !!r.tested_ok, at: r.tested_at, current: tested }, unreadable };
  }
  /** Effective stored settings for `p` (null when no row, or it cannot be decrypted → env fallback). Synchronous: served from the cache. */
  get(p: ProviderId): Effective | null { const e = this.cache.get(p); return e && !e.unreadable ? e : null; }
  onApply(fn: (p: ProviderId, e: Effective | null) => void) { this.listeners.push(fn); }
  private fire(p: ProviderId) { const e = this.get(p); for (const l of this.listeners) { try { l(p, e); } catch (err) { this.deps.log?.warn({ provider: p, err: String(err) }, 'integration apply failed'); } } }
  reapply(p: ProviderId) { this.fire(p); }
  async load(p: ProviderId) {
    const r = await this.row(p).catch(() => undefined);
    if (r) { const e = this.build(p, r); this.cache.set(p, e); if (e.unreadable) this.deps.log?.warn({ provider: p }, 'saved integration keys cannot be decrypted (server secret changed?) — using env fallback'); } else this.cache.delete(p);
    this.fire(p);
  }
  async loadAll() { for (const p of PROVIDER_IDS) await this.load(p); }
  mailer(): Mailer | null { const e = this.get('email'); return e ? buildMailer(e, { fetch: this.fetch, smtp: this.deps.smtp }) : null; }

  async view(p: ProviderId, nameOf: (id: string | null) => string | null = () => null) {
    const def = DEFS[p], r = await this.row(p), e = r ? this.build(p, r) : null;
    const fields = def.fields.map((f) => f.secret
      ? { ...f, value: null, saved: !!r?.secrets_enc?.[f.name], masked: r?.secrets_last4?.[f.name] ? `•••• ${r.secrets_last4[f.name]}` : null }
      : { ...f, value: r?.config?.[f.name] ?? '' });
    const hist = await this.db.all<any>('SELECT action, actor_id, detail, at FROM integration_audit WHERE provider = ? ORDER BY at DESC, id DESC LIMIT 12', p);
    const envConfigured = this.hooks.envConfigured?.(p) ?? false;
    const extra: Record<string, unknown> = {};
    if (p === 'mail_server') { const base = (this.deps.appUrl ?? 'https://sourceeasy.in').replace(/\/$/, ''); extra.readonly = { manageUrl: `${base}/app#/settings?section=mailboxes`, presets: 'Zoho Mail (India): imap.zoho.in:993 SSL, smtp.zoho.in:465 SSL · Google: imap.gmail.com:993 SSL, smtp.gmail.com:465 SSL' }; }
    if (p === 'support_email') { const base = (this.deps.appUrl ?? 'https://sourceeasy.in').replace(/\/$/, ''); extra.readonly = { webhookUrl: `${base}/api/email/inbound` }; }
    return {
      provider: p, title: def.title, description: def.description, requiresTest: def.requiresTest, enabled: r ? r.enabled : def.defaultEnabled && false,
      source: r && !e!.unreadable ? 'settings' : envConfigured ? 'env' : 'none', envConfigured, unreadable: !!e?.unreadable,
      active: e?.active ?? false, tested: e?.tested ?? { ok: false, at: null, current: false },
      updatedAt: r?.updated_at ?? null, updatedBy: nameOf(r?.updated_by ?? null), fields, ...extra,
      history: hist.map((h) => ({ action: h.action, by: nameOf(h.actor_id), at: h.at, detail: h.detail })),
    };
  }

  async save(p: ProviderId, b: SaveBody, by: string) {
    const def = DEFS[p], r = await this.row(p), cur = r ? this.build(p, r) : null;
    const values: Record<string, string> = { ...(r?.config ?? {}) };
    const enc: Record<string, string> = { ...(r?.secrets_enc ?? {}) }, l4: Record<string, string> = { ...(r?.secrets_last4 ?? {}) };
    if (cur?.unreadable) { for (const k of Object.keys(enc)) delete enc[k]; for (const k of Object.keys(l4)) delete l4[k]; }
    const plain: Record<string, string> = { ...(cur?.unreadable ? {} : cur?.secrets ?? {}) };
    const changed: string[] = [];
    for (const f of def.fields) {
      if (f.secret) {
        const raw = b.secrets?.[f.name];
        if (typeof raw === 'string' && raw.trim()) {
          const s = clip(raw, 500);
          if (CTRL.test(s) || s.length < 4) throw new IntegrationError(`${f.label} looks incomplete`, 400, 'invalid', f.name);
          plain[f.name] = s; enc[f.name] = seal(this.key, s); l4[f.name] = last4(s); changed.push(f.name);
        }
      } else if (b.values && f.name in b.values) {
        const v = checkField(f, b.values[f.name]);
        if ((values[f.name] ?? '') !== v) changed.push(f.name);
        if (v) values[f.name] = v; else delete values[f.name];
      }
    }
    const clear = Array.isArray(b.clear) ? b.clear.map(String) : [];
    for (const k of clear) { const f = def.fields.find((x) => x.name === k && x.secret); if (f && enc[k]) { delete enc[k]; delete l4[k]; delete plain[k]; changed.push(`${k}:removed`); } }
    const enabled = typeof b.enabled === 'boolean' ? b.enabled : (r ? r.enabled : def.defaultEnabled);
    if (enabled) {
      const gaps = missing(p, values, plain, p === 'ai_search' && !!this.hooks.envConfigured?.(p));
      if (gaps.length) throw new IntegrationError(`Cannot switch on yet. Missing: ${gaps.join(', ')}`, 400, 'incomplete');
    }
    const enabledChanged = !r || r.enabled !== enabled;
    await this.db.run(`INSERT INTO integration_settings (provider, enabled, config, secrets_enc, secrets_last4, tested_hash, tested_at, tested_ok, updated_by, updated_at)
      VALUES (?,?,?::jsonb,?::jsonb,?::jsonb,?,?,?,?,now()) ON CONFLICT (provider) DO UPDATE SET enabled = EXCLUDED.enabled, config = EXCLUDED.config, secrets_enc = EXCLUDED.secrets_enc,
      secrets_last4 = EXCLUDED.secrets_last4, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      p, enabled, JSON.stringify(values), JSON.stringify(enc), JSON.stringify(l4), r?.tested_hash ?? null, r?.tested_at ?? null, r?.tested_ok ?? null, by);
    await this.audit(p, r ? 'UPDATED' : 'CREATED', by, { enabled, enabledChanged, changed });
    await this.load(p);
    return { changed, enabled };
  }
  async clear(p: ProviderId, by: string) {
    const n = await this.db.run('DELETE FROM integration_settings WHERE provider = ?', p);
    if (n) await this.audit(p, 'CLEARED', by, {});
    await this.load(p); return !!n;
  }
  async audit(p: ProviderId, action: string, by: string | null, detail: Record<string, unknown>) {
    await this.db.run('INSERT INTO integration_audit (provider, action, actor_id, detail) VALUES (?,?,?,?::jsonb)', p, action, by, JSON.stringify(detail));
  }

  /** Tests the SAVED settings. Email/SMS: sends to `to` and records the result against the settings fingerprint (activation). */
  async test(p: ProviderId, b: { to?: unknown }, by: string): Promise<{ ok: boolean; message: string; details?: unknown }> {
    const e = this.cache.get(p); const secrets = Object.values(e?.secrets ?? {});
    if (!e || e.unreadable) return { ok: false, message: 'Nothing saved yet. Save the settings first, then test.' };
    let res: { ok: boolean; message: string; details?: unknown };
    try {
      if (p === 'ai_search') {
        if (!this.hooks.aiTest) throw new Error('AI test is not available');
        res = await this.hooks.aiTest();
      } else if (p === 'mail_server') {
        if (!this.hooks.mailTest) throw new Error('Mail test is not available');
        res = await this.hooks.mailTest();
      } else if (p === 'email') {
        const to = clip(b.to, 160).toLowerCase(); if (!EMAIL_RE.test(to)) return { ok: false, message: 'Enter the email address to send the test to.' };
        const m = buildMailer(e, { fetch: this.fetch, smtp: this.deps.smtp });
        if (!m) { res = { ok: false, message: 'The email settings are incomplete.' }; }
        else { await m.send({ to, subject: 'Source Easy test email', text: 'This is a test email from Source Easy settings. If you can read it, registration codes and notifications can be sent.' }); res = { ok: true, message: `Test email sent to ${to}. Check the inbox.` }; }
      } else if (p === 'support_email') {
        const to = clip(b.to, 160).toLowerCase(); if (!EMAIL_RE.test(to)) return { ok: false, message: 'Enter the email address to send the test to.' };
        const cfg = supportConfigFrom({ ...e, enabled: true }, emailConfigFromEnv({}));
        const st = emailStatus(cfg); const snd = senderFromConfig(cfg, this.fetch);
        if (!st.outboundReady || !snd.enabled || !cfg.notifyFrom) res = { ok: false, message: `Outbound is not ready: ${st.missing.join(', ') || 'set the API token and a from address'}` };
        else { await snd.send({ from: cfg.notifyFrom, fromName: cfg.fromName, to, subject: 'Source Easy support channel test', text: 'Test message from the Source Easy support email channel.', messageId: `<se.test.${Date.now()}@${cfg.domain}>` }); res = { ok: true, message: `Test email sent to ${to}.` }; }
      } else {
        const to = clip(b.to, 40), num = normPhone(to); if (!num) return { ok: false, message: 'Enter the mobile number to send the test SMS to.' };
        const snd = smsSenderFrom({ ...e, enabled: true }, this.fetch);
        if (!snd.enabled) res = { ok: false, message: 'The SMS settings are incomplete.' };
        else { await snd.send(num, '123456', { size: 6, validityMin: 5, organization: 'Source Easy', maxGenerate: 3, maxVerify: 5, cooldownSec: 0, perIpHour: 20, mobileEnabled: true }); res = { ok: true, message: `Test SMS sent to ${to}. Check the phone.` }; }
      }
    } catch (err) { res = { ok: false, message: `Failed: ${safeMessage(err, secrets)}` }; }
    if (DEFS[p].requiresTest || p === 'ai_search') {
      await this.db.run('UPDATE integration_settings SET tested_hash = ?, tested_at = now(), tested_ok = ? WHERE provider = ?', this.fp(e.values, e.secrets), res.ok, p);
      await this.load(p);
    }
    await this.audit(p, 'TESTED', by, { ok: res.ok });
    return res;
  }
}

/** Super admin only. Mounted inside the staff auth plugin. */
export function registerIntegrationsAdmin(api: FastifyInstance, st: IntegrationSettings, nameOf: (id: string | null) => string | null) {
  const sa = (req: any) => { if (req.user?.role !== 'SUPER_ADMIN') throw new IntegrationError('Only the super admin can manage integrations', 403, 'forbidden'); return req.user.id as string; };
  const prov = (id: string): ProviderId => { if (!(PROVIDER_IDS as string[]).includes(id)) throw new IntegrationError('Unknown integration', 404, 'not_found'); return id as ProviderId; };
  api.get('/api/integrations', async (req) => { sa(req); const out = []; for (const p of PROVIDER_IDS) out.push(await st.view(p, nameOf)); return { data: out, links: [{ id: 'cashfree', title: 'Payment gateway (Cashfree)', href: '#/premium' }] }; });
  api.get<{ Params: { p: string } }>('/api/integrations/:p', async (req) => { sa(req); return { data: await st.view(prov(req.params.p), nameOf) }; });
  api.put<{ Params: { p: string }; Body: SaveBody }>('/api/integrations/:p', async (req) => { const by = sa(req), p = prov(req.params.p); await st.save(p, req.body ?? {}, by); return { data: await st.view(p, nameOf) }; });
  api.post<{ Params: { p: string }; Body: { to?: unknown } }>('/api/integrations/:p/test', async (req) => { const by = sa(req), p = prov(req.params.p); const r = await st.test(p, req.body ?? {}, by); return { data: { ...r, view: await st.view(p, nameOf) } }; });
  api.delete<{ Params: { p: string }; Querystring: { confirm?: string } }>('/api/integrations/:p', async (req) => {
    const by = sa(req), p = prov(req.params.p);
    if (req.query.confirm !== '1') throw new IntegrationError('Please confirm: this removes the saved settings and keys (server environment settings, if any, take over)', 400, 'confirm');
    await st.clear(p, by); return { data: await st.view(p, nameOf) };
  });
}
