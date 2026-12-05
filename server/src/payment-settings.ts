/**
 * Payment gateway keys entered by the super admin (Premium sourcing → Fees & payment → Payment gateway).
 * - Secrets are encrypted at rest with AES-256-GCM. The key is derived from the existing JWT_SECRET via HKDF-SHA256 with
 *   its own info label, so no new env var is needed. Rotating JWT_SECRET makes saved secrets unreadable → the env
 *   fallback is used and the card asks for the keys again.
 * - Secrets never go back to the client: only "saved •••• last4" with who/when.
 * - Razorpay is the default active gateway. Cashfree keys and code are kept and can be selected again.
 * - Precedence per provider: a complete DB row wins; otherwise env vars stay in effect.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Db } from './db.js';
import { Cashfree, cashfreeBase, type CashfreeConfig } from './cashfree.js';
import { Razorpay, razorpayConfigFromEnv, razorpayModeFromKey, type RazorpayConfig, type RazorpayMode } from './razorpay.js';

const INFO = 'source-easy/payment-gateway-settings/v1';
export function settingsKey(rootSecret: string) { return Buffer.from(hkdfSync('sha256', Buffer.from(rootSecret, 'utf8'), Buffer.from('source-easy-settings'), Buffer.from(INFO), 32)); }
export function seal(key: Buffer, plain: string) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1:${iv.toString('base64url')}:${c.getAuthTag().toString('base64url')}:${ct.toString('base64url')}`;
}
export function unseal(key: Buffer, sealed: string): string {
  const [v, iv, tag, ct] = sealed.split(':');
  if (v !== 'v1' || !iv || !tag || ct === undefined) throw new Error('bad ciphertext');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url')); d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
}
export const last4 = (s: string) => s.slice(-4);
export const masked = (l4: string | null) => (l4 ? `•••• ${l4}` : null);

export type GatewayProvider = 'razorpay' | 'cashfree';
export interface CashfreeView {
  source: 'settings' | 'env' | 'none'; mode: 'sandbox' | 'production'; appId: string | null; secret: string | null; webhookSecret: string | null;
  webhookUsesSecret: boolean; updatedAt: string | null; updatedBy: string | null; unreadable: boolean; envConfigured: boolean; webhookUrl: string; configured: boolean;
}
export interface RazorpayView {
  source: 'settings' | 'env' | 'none'; mode: RazorpayMode; keyId: string | null; secret: string | null; webhookSecret: string | null;
  updatedAt: string | null; updatedBy: string | null; unreadable: boolean; envConfigured: boolean; webhookUrl: string; configured: boolean;
}
export interface GatewayBundle {
  active: GatewayProvider;
  razorpay: RazorpayView;
  cashfree: CashfreeView;
}
/** @deprecated Use CashfreeView. Kept so older imports compile. */
export type GatewayView = CashfreeView;
type CfInput = { mode?: unknown; appId?: unknown; secretKey?: unknown; webhookSecret?: unknown; clearWebhookSecret?: unknown };
type RzInput = { mode?: unknown; keyId?: unknown; secretKey?: unknown; webhookSecret?: unknown; clearWebhookSecret?: unknown };
const clip = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
export class GatewayError extends Error { constructor(msg: string, public status = 400, public appCode = 'invalid') { super(msg); } }

const parseProvider = (v: unknown, fallback: GatewayProvider = 'razorpay'): GatewayProvider =>
  v === 'cashfree' || v === 'razorpay' ? v : fallback;

export class PaymentSettings {
  private key: Buffer;
  private unreadableCf = false;
  private unreadableRz = false;
  private active: GatewayProvider = 'razorpay';
  constructor(
    private db: Db, rootSecret: string, private cf: Cashfree, private envCfg: CashfreeConfig = cf.cfg,
    private log?: { warn: (o: unknown, m?: string) => void },
    private rzp: Razorpay = new Razorpay(razorpayConfigFromEnv()),
    private rzpEnv: RazorpayConfig = rzp.cfg,
  ) {
    if (!rootSecret || rootSecret.length < 32) throw new Error('A server secret of at least 32 characters is required to encrypt payment keys');
    this.key = settingsKey(rootSecret);
  }
  get razorpay() { return this.rzp; }
  get cashfree() { return this.cf; }
  get activeProvider() { return this.active; }
  get gatewayEnabled() { return this.active === 'razorpay' ? this.rzp.enabled : this.cf.enabled; }
  private async row(provider: GatewayProvider) { return this.db.get<any>('SELECT * FROM payment_gateway_settings WHERE provider = ?', provider); }
  async load(): Promise<void> {
    const a = await this.db.get<{ provider: string }>('SELECT provider FROM payment_active_gateway WHERE id = 1').catch(() => null);
    this.active = a?.provider === 'cashfree' ? 'cashfree' : 'razorpay';
    this.cf.setConfig(await this.loadCashfree());
    this.rzp.setConfig(await this.loadRazorpay());
  }
  private async loadCashfree(): Promise<CashfreeConfig> {
    const r = await this.row('cashfree').catch(() => null);
    let cfg = this.envCfg; this.unreadableCf = false;
    if (r?.app_id && r?.secret_enc) {
      try {
        const secret = unseal(this.key, r.secret_enc), wh = r.webhook_enc ? unseal(this.key, r.webhook_enc) : null;
        const mode = r.mode === 'production' ? 'production' : 'sandbox';
        cfg = { ...this.envCfg, enabled: true, env: mode, appId: r.app_id, secret, webhookSecret: wh || secret, base: cashfreeBase(mode) };
      } catch { this.unreadableCf = true; this.log?.warn({ provider: 'cashfree' }, 'saved payment keys cannot be decrypted (server secret changed?) — using env fallback'); }
    }
    return cfg;
  }
  private async loadRazorpay(): Promise<RazorpayConfig> {
    const r = await this.row('razorpay').catch(() => null);
    let cfg = this.rzpEnv; this.unreadableRz = false;
    if (r?.app_id && r?.secret_enc) {
      try {
        const secret = unseal(this.key, r.secret_enc), wh = r.webhook_enc ? unseal(this.key, r.webhook_enc) : null;
        const mode: RazorpayMode = r.mode === 'live' || r.mode === 'production' ? 'live' : r.mode === 'test' || r.mode === 'sandbox' ? 'test' : razorpayModeFromKey(r.app_id);
        cfg = { ...this.rzpEnv, enabled: true, env: mode, keyId: r.app_id, secret, webhookSecret: wh };
      } catch { this.unreadableRz = true; this.log?.warn({ provider: 'razorpay' }, 'saved payment keys cannot be decrypted (server secret changed?) — using env fallback'); }
    }
    return cfg;
  }
  async cashfreeView(nameOf: (id: string | null) => string | null = () => null): Promise<CashfreeView> {
    const r = await this.row('cashfree'); const fromDb = !!(r?.app_id && r?.secret_enc) && !this.unreadableCf;
    const env = this.envCfg;
    return {
      source: fromDb ? 'settings' : env.enabled ? 'env' : 'none',
      mode: fromDb ? (r.mode === 'production' ? 'production' : 'sandbox') : env.env,
      appId: fromDb ? r.app_id : env.appId,
      secret: fromDb ? masked(r.secret_last4) : env.secret ? masked(last4(env.secret)) : null,
      webhookSecret: fromDb ? masked(r.webhook_last4) : null, webhookUsesSecret: fromDb ? !r.webhook_enc : true,
      updatedAt: r?.updated_at ?? null, updatedBy: nameOf(r?.updated_by ?? null), unreadable: this.unreadableCf, envConfigured: env.enabled,
      webhookUrl: this.cf.cfg.notifyUrl, configured: this.cf.enabled,
    };
  }
  async razorpayView(nameOf: (id: string | null) => string | null = () => null): Promise<RazorpayView> {
    const r = await this.row('razorpay'); const fromDb = !!(r?.app_id && r?.secret_enc) && !this.unreadableRz;
    const env = this.rzpEnv;
    return {
      source: fromDb ? 'settings' : env.enabled ? 'env' : 'none',
      mode: fromDb ? (r.mode === 'live' || r.mode === 'production' ? 'live' : 'test') : env.env,
      keyId: fromDb ? r.app_id : env.keyId,
      secret: fromDb ? masked(r.secret_last4) : env.secret ? masked(last4(env.secret)) : null,
      webhookSecret: fromDb ? masked(r.webhook_last4) : (env.webhookSecret ? masked(last4(env.webhookSecret)) : null),
      updatedAt: r?.updated_at ?? null, updatedBy: nameOf(r?.updated_by ?? null), unreadable: this.unreadableRz, envConfigured: env.enabled,
      webhookUrl: this.rzp.cfg.notifyUrl, configured: this.rzp.enabled,
    };
  }
  async view(nameOf: (id: string | null) => string | null = () => null): Promise<GatewayBundle> {
    return { active: this.active, razorpay: await this.razorpayView(nameOf), cashfree: await this.cashfreeView(nameOf) };
  }
  async setActive(provider: GatewayProvider, by: string) {
    const p = parseProvider(provider, this.active);
    await this.db.run(`INSERT INTO payment_active_gateway (id, provider, updated_by, updated_at) VALUES (1,?,?,now())
      ON CONFLICT (id) DO UPDATE SET provider = EXCLUDED.provider, updated_by = EXCLUDED.updated_by, updated_at = now()`, p, by);
    await this.audit(p, 'ACTIVE', by, { provider: p });
    await this.load();
    return p;
  }
  async saveCashfree(b: CfInput, by: string) {
    const r = await this.row('cashfree');
    const mode = b.mode === 'production' ? 'production' : b.mode === 'sandbox' ? 'sandbox' : (r?.mode ?? 'sandbox');
    const appId = clip(b.appId, 100) || r?.app_id || '';
    const secret = clip(b.secretKey, 300), wh = clip(b.webhookSecret, 300);
    if (!appId) throw new GatewayError('Enter the Cashfree App ID', 400, 'appId');
    if (!/^[\w.-]{4,100}$/.test(appId)) throw new GatewayError('The App ID has unexpected characters', 400, 'appId');
    if (!secret && !(r?.secret_enc && !this.unreadableCf)) throw new GatewayError('Enter the Cashfree Secret Key', 400, 'secretKey');
    if (secret && (secret.length < 8 || /\s/.test(secret))) throw new GatewayError('The Secret Key looks incomplete', 400, 'secretKey');
    const clearWh = b.clearWebhookSecret === true;
    const next = {
      secret_enc: secret ? seal(this.key, secret) : r.secret_enc, secret_last4: secret ? last4(secret) : r.secret_last4,
      webhook_enc: clearWh ? null : wh ? seal(this.key, wh) : (r?.webhook_enc ?? null), webhook_last4: clearWh ? null : wh ? last4(wh) : (r?.webhook_last4 ?? null),
    };
    await this.upsert('cashfree', mode, appId, next, by);
    const detail = { mode, appIdChanged: appId !== r?.app_id, secretReplaced: !!secret, webhookSecret: clearWh ? 'cleared' : wh ? 'replaced' : 'unchanged', secretLast4: next.secret_last4 };
    await this.audit('cashfree', r ? 'UPDATED' : 'CREATED', by, detail);
    await this.load();
    return detail;
  }
  async saveRazorpay(b: RzInput, by: string) {
    const r = await this.row('razorpay');
    const keyId = clip(b.keyId, 100) || r?.app_id || '';
    const secret = clip(b.secretKey, 300), wh = clip(b.webhookSecret, 300);
    if (!keyId) throw new GatewayError('Enter the Razorpay Key ID', 400, 'keyId');
    if (!/^rzp_(test|live)_[A-Za-z0-9]{8,80}$/.test(keyId)) throw new GatewayError('The Key ID should look like rzp_test_… or rzp_live_…', 400, 'keyId');
    if (!secret && !(r?.secret_enc && !this.unreadableRz)) throw new GatewayError('Enter the Razorpay Key Secret', 400, 'secretKey');
    if (secret && (secret.length < 8 || /\s/.test(secret))) throw new GatewayError('The Key Secret looks incomplete', 400, 'secretKey');
    const mode: RazorpayMode = b.mode === 'live' || b.mode === 'production' ? 'live' : b.mode === 'test' || b.mode === 'sandbox' ? 'test' : razorpayModeFromKey(keyId);
    if ((mode === 'live' && !keyId.startsWith('rzp_live_')) || (mode === 'test' && !keyId.startsWith('rzp_test_'))) {
      throw new GatewayError('The Key ID does not match the selected mode (test vs live)', 400, 'mode');
    }
    const clearWh = b.clearWebhookSecret === true;
    const next = {
      secret_enc: secret ? seal(this.key, secret) : r.secret_enc, secret_last4: secret ? last4(secret) : r.secret_last4,
      webhook_enc: clearWh ? null : wh ? seal(this.key, wh) : (r?.webhook_enc ?? null), webhook_last4: clearWh ? null : wh ? last4(wh) : (r?.webhook_last4 ?? null),
    };
    await this.upsert('razorpay', mode, keyId, next, by);
    const detail = { mode, keyIdChanged: keyId !== r?.app_id, secretReplaced: !!secret, webhookSecret: clearWh ? 'cleared' : wh ? 'replaced' : 'unchanged', secretLast4: next.secret_last4 };
    await this.audit('razorpay', r ? 'UPDATED' : 'CREATED', by, detail);
    await this.load();
    return detail;
  }
  private async upsert(provider: GatewayProvider, mode: string, appId: string, next: { secret_enc: string; secret_last4: string; webhook_enc: string | null; webhook_last4: string | null }, by: string) {
    await this.db.run(`INSERT INTO payment_gateway_settings (provider, mode, app_id, secret_enc, secret_last4, webhook_enc, webhook_last4, updated_by, updated_at)
      VALUES (?,?,?,?,?,?,?,?,now()) ON CONFLICT (provider) DO UPDATE SET mode = EXCLUDED.mode, app_id = EXCLUDED.app_id, secret_enc = EXCLUDED.secret_enc,
      secret_last4 = EXCLUDED.secret_last4, webhook_enc = EXCLUDED.webhook_enc, webhook_last4 = EXCLUDED.webhook_last4, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      provider, mode, appId, next.secret_enc, next.secret_last4, next.webhook_enc, next.webhook_last4, by);
  }
  async clearCashfree(by: string) {
    const n = await this.db.run("DELETE FROM payment_gateway_settings WHERE provider = 'cashfree'");
    if (n) await this.audit('cashfree', 'CLEARED', by, {});
    await this.load();
    return !!n;
  }
  async clearRazorpay(by: string) {
    const n = await this.db.run("DELETE FROM payment_gateway_settings WHERE provider = 'razorpay'");
    if (n) await this.audit('razorpay', 'CLEARED', by, {});
    await this.load();
    return !!n;
  }
  async testCashfree(b: CfInput, by: string) {
    const r = await this.row('cashfree');
    const mode = b.mode === 'production' ? 'production' : b.mode === 'sandbox' ? 'sandbox' : this.cf.cfg.env;
    let secret = clip(b.secretKey, 300) || null;
    const appId = clip(b.appId, 100) || null;
    let cfg: CashfreeConfig = this.cf.cfg;
    if (appId || secret || b.mode) {
      if (!secret) { try { secret = r?.secret_enc && (!appId || appId === r.app_id) ? unseal(this.key, r.secret_enc) : (this.cf.cfg.appId === (appId ?? this.cf.cfg.appId) ? this.cf.cfg.secret : null); } catch { secret = null; } }
      cfg = { ...this.cf.cfg, env: mode, base: cashfreeBase(mode), appId: appId ?? this.cf.cfg.appId, secret, enabled: !!(appId ?? this.cf.cfg.appId) && !!secret };
    }
    const res = await this.cf.testConnection(cfg);
    await this.audit('cashfree', 'TESTED', by, { mode: cfg.env, ok: res.ok, status: res.status });
    return res;
  }
  async testRazorpay(b: RzInput, by: string) {
    const r = await this.row('razorpay');
    const keyId = clip(b.keyId, 100) || null;
    let secret = clip(b.secretKey, 300) || null;
    const mode: RazorpayMode = b.mode === 'live' || b.mode === 'production' ? 'live' : b.mode === 'test' || b.mode === 'sandbox' ? 'test' : (keyId ? razorpayModeFromKey(keyId) : this.rzp.cfg.env);
    let cfg: RazorpayConfig = this.rzp.cfg;
    if (keyId || secret || b.mode) {
      if (!secret) { try { secret = r?.secret_enc && (!keyId || keyId === r.app_id) ? unseal(this.key, r.secret_enc) : (this.rzp.cfg.keyId === (keyId ?? this.rzp.cfg.keyId) ? this.rzp.cfg.secret : null); } catch { secret = null; } }
      cfg = { ...this.rzp.cfg, env: mode, keyId: keyId ?? this.rzp.cfg.keyId, secret, enabled: !!(keyId ?? this.rzp.cfg.keyId) && !!secret };
    }
    const res = await this.rzp.testConnection(cfg);
    await this.audit('razorpay', 'TESTED', by, { mode: cfg.env, ok: res.ok, status: res.status });
    return res;
  }
  /** @deprecated Prefer saveCashfree. */
  async save(b: CfInput, by: string) { return this.saveCashfree(b, by); }
  async clear(by: string) { return this.clearCashfree(by); }
  async test(b: CfInput, by: string) { return this.testCashfree(b, by); }
  async audit(provider: GatewayProvider, action: string, by: string | null, detail: Record<string, unknown>) {
    await this.db.run('INSERT INTO payment_gateway_audit (provider, action, actor_id, detail) VALUES (?,?,?,?)', provider, action, by, JSON.stringify(detail));
  }
  async history(limit = 30) {
    return this.db.all<any>('SELECT provider, action, actor_id, detail, at FROM payment_gateway_audit ORDER BY at DESC, id DESC LIMIT ?', limit);
  }
}

/** Super admin only (Marketplace Team manages fees and banners, never the keys). Mounted inside the staff auth plugin. */
export function registerGatewayAdmin(api: FastifyInstance, st: PaymentSettings, nameOf: (id: string | null) => string | null) {
  const sa = (req: any) => { if (req.user?.role !== 'SUPER_ADMIN') throw new GatewayError('Only the super admin can manage payment keys', 403, 'forbidden'); return req.user.id as string; };
  const out = async () => ({ data: await st.view(nameOf), history: (await st.history()).map((h) => ({ provider: h.provider, action: h.action, by: nameOf(h.actor_id), at: h.at, detail: h.detail })) });
  api.get('/api/premium-sourcing/gateway', async (req) => { sa(req); return out(); });
  api.put<{ Body: { provider?: string } }>('/api/premium-sourcing/gateway/active', async (req) => {
    const by = sa(req);
    const p = req.body?.provider;
    if (p !== 'razorpay' && p !== 'cashfree') throw new GatewayError('Choose Razorpay or Cashfree', 400, 'provider');
    await st.setActive(p, by);
    return out();
  });
  api.put<{ Body: Record<string, unknown> }>('/api/premium-sourcing/gateway/razorpay', async (req) => { const by = sa(req); await st.saveRazorpay(req.body ?? {}, by); return out(); });
  api.post<{ Body: Record<string, unknown> }>('/api/premium-sourcing/gateway/razorpay/test', async (req) => { const by = sa(req); return { data: await st.testRazorpay(req.body ?? {}, by) }; });
  api.delete<{ Querystring: { confirm?: string } }>('/api/premium-sourcing/gateway/razorpay', async (req) => {
    const by = sa(req); if (req.query.confirm !== '1') throw new GatewayError('Please confirm: this removes the saved Razorpay keys (env keys, if any, take over)', 400, 'confirm');
    await st.clearRazorpay(by); return out();
  });
  // Cashfree endpoints kept (active gateway can still be switched back).
  api.put<{ Body: Record<string, unknown> }>('/api/premium-sourcing/gateway/cashfree', async (req) => { const by = sa(req); await st.saveCashfree(req.body ?? {}, by); return out(); });
  api.post<{ Body: Record<string, unknown> }>('/api/premium-sourcing/gateway/cashfree/test', async (req) => { const by = sa(req); return { data: await st.testCashfree(req.body ?? {}, by) }; });
  api.delete<{ Querystring: { confirm?: string } }>('/api/premium-sourcing/gateway/cashfree', async (req) => {
    const by = sa(req); if (req.query.confirm !== '1') throw new GatewayError('Please confirm: this removes the saved Cashfree keys (env keys, if any, take over)', 400, 'confirm');
    await st.clearCashfree(by); return out();
  });
  // Backward-compatible aliases for the previous Cashfree-only routes.
  api.put<{ Body: Record<string, unknown> }>('/api/premium-sourcing/gateway', async (req) => { const by = sa(req); await st.saveCashfree(req.body ?? {}, by); return out(); });
  api.post<{ Body: Record<string, unknown> }>('/api/premium-sourcing/gateway/test', async (req) => { const by = sa(req); return { data: await st.testCashfree(req.body ?? {}, by) }; });
  api.delete<{ Querystring: { confirm?: string } }>('/api/premium-sourcing/gateway', async (req) => {
    const by = sa(req); if (req.query.confirm !== '1') throw new GatewayError('Please confirm: this removes the saved keys (env keys, if any, take over)', 400, 'confirm');
    await st.clearCashfree(by); return out();
  });
}
