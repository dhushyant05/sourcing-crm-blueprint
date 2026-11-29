/**
 * Payment gateway keys entered by the super admin (Premium sourcing → Fees & payment).
 * - Secrets are encrypted at rest with AES-256-GCM. The key is derived from the existing JWT_SECRET via HKDF-SHA256 with
 *   its own info label, so no new env var is needed. Rotating JWT_SECRET makes saved secrets unreadable → the env
 *   fallback is used and the card asks for the keys again.
 * - Secrets never go back to the client: only "saved •••• last4" with who/when.
 * - Precedence: a complete DB row (App ID + Secret) wins; otherwise CASHFREE_* env vars stay in effect.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Db } from './db.js';
import { Cashfree, cashfreeBase, type CashfreeConfig } from './cashfree.js';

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

export interface GatewayView {
  source: 'settings' | 'env' | 'none'; mode: 'sandbox' | 'production'; appId: string | null; secret: string | null; webhookSecret: string | null;
  webhookUsesSecret: boolean; updatedAt: string | null; updatedBy: string | null; unreadable: boolean; envConfigured: boolean; webhookUrl: string; configured: boolean;
}
type Input = { mode?: unknown; appId?: unknown; secretKey?: unknown; webhookSecret?: unknown; clearWebhookSecret?: unknown };
const clip = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
export class GatewayError extends Error { constructor(msg: string, public status = 400, public appCode = 'invalid') { super(msg); } }

export class PaymentSettings {
  private key: Buffer;
  private unreadable = false;
  constructor(private db: Db, rootSecret: string, private cf: Cashfree, private envCfg: CashfreeConfig = cf.cfg, private log?: { warn: (o: unknown, m?: string) => void }) {
    if (!rootSecret || rootSecret.length < 32) throw new Error('A server secret of at least 32 characters is required to encrypt payment keys');
    this.key = settingsKey(rootSecret);
  }
  private row() { return this.db.get<any>("SELECT * FROM payment_gateway_settings WHERE provider = 'cashfree'"); }
  /** Effective config: DB row (if complete and decryptable) else env. Applied to the shared Cashfree client. */
  async load(): Promise<CashfreeConfig> {
    const r = await this.row().catch(() => null);
    let cfg = this.envCfg; this.unreadable = false;
    if (r?.app_id && r?.secret_enc) {
      try {
        const secret = unseal(this.key, r.secret_enc), wh = r.webhook_enc ? unseal(this.key, r.webhook_enc) : null;
        const mode = r.mode === 'production' ? 'production' : 'sandbox';
        cfg = { ...this.envCfg, enabled: true, env: mode, appId: r.app_id, secret, webhookSecret: wh || secret, base: cashfreeBase(mode) };
      } catch { this.unreadable = true; this.log?.warn({ provider: 'cashfree' }, 'saved payment keys cannot be decrypted (server secret changed?) — using env fallback'); }
    }
    this.cf.setConfig(cfg);
    return cfg;
  }
  async view(nameOf: (id: string | null) => string | null = () => null): Promise<GatewayView> {
    const r = await this.row(); const fromDb = !!(r?.app_id && r?.secret_enc) && !this.unreadable;
    const env = this.envCfg;
    return {
      source: fromDb ? 'settings' : env.enabled ? 'env' : 'none',
      mode: fromDb ? (r.mode === 'production' ? 'production' : 'sandbox') : env.env,
      appId: fromDb ? r.app_id : env.appId,
      secret: fromDb ? masked(r.secret_last4) : env.secret ? masked(last4(env.secret)) : null,
      webhookSecret: fromDb ? masked(r.webhook_last4) : null, webhookUsesSecret: fromDb ? !r.webhook_enc : true,
      updatedAt: r?.updated_at ?? null, updatedBy: nameOf(r?.updated_by ?? null), unreadable: this.unreadable, envConfigured: env.enabled,
      webhookUrl: this.cf.cfg.notifyUrl, configured: this.cf.enabled,
    };
  }
  /** Save (partial updates allowed: empty secret keeps the saved one). Returns the audit detail (no secrets). */
  async save(b: Input, by: string) {
    const r = await this.row();
    const mode = b.mode === 'production' ? 'production' : b.mode === 'sandbox' ? 'sandbox' : (r?.mode ?? 'sandbox');
    const appId = clip(b.appId, 100) || r?.app_id || '';
    const secret = clip(b.secretKey, 300), wh = clip(b.webhookSecret, 300);
    if (!appId) throw new GatewayError('Enter the Cashfree App ID', 400, 'appId');
    if (!/^[\w.-]{4,100}$/.test(appId)) throw new GatewayError('The App ID has unexpected characters', 400, 'appId');
    if (!secret && !(r?.secret_enc && !this.unreadable)) throw new GatewayError('Enter the Cashfree Secret Key', 400, 'secretKey');
    if (secret && (secret.length < 8 || /\s/.test(secret))) throw new GatewayError('The Secret Key looks incomplete', 400, 'secretKey');
    const clearWh = b.clearWebhookSecret === true;
    const next = {
      secret_enc: secret ? seal(this.key, secret) : r.secret_enc, secret_last4: secret ? last4(secret) : r.secret_last4,
      webhook_enc: clearWh ? null : wh ? seal(this.key, wh) : (r?.webhook_enc ?? null), webhook_last4: clearWh ? null : wh ? last4(wh) : (r?.webhook_last4 ?? null),
    };
    await this.db.run(`INSERT INTO payment_gateway_settings (provider, mode, app_id, secret_enc, secret_last4, webhook_enc, webhook_last4, updated_by, updated_at)
      VALUES ('cashfree',?,?,?,?,?,?,?,now()) ON CONFLICT (provider) DO UPDATE SET mode = EXCLUDED.mode, app_id = EXCLUDED.app_id, secret_enc = EXCLUDED.secret_enc,
      secret_last4 = EXCLUDED.secret_last4, webhook_enc = EXCLUDED.webhook_enc, webhook_last4 = EXCLUDED.webhook_last4, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      mode, appId, next.secret_enc, next.secret_last4, next.webhook_enc, next.webhook_last4, by);
    const detail = { mode, appIdChanged: appId !== r?.app_id, secretReplaced: !!secret, webhookSecret: clearWh ? 'cleared' : wh ? 'replaced' : 'unchanged', secretLast4: next.secret_last4 };
    await this.audit(r ? 'UPDATED' : 'CREATED', by, detail);
    await this.load();
    return detail;
  }
  async clear(by: string) {
    const n = await this.db.run("DELETE FROM payment_gateway_settings WHERE provider = 'cashfree'");
    if (n) await this.audit('CLEARED', by, {});
    await this.load();
    return !!n;
  }
  /** Test the keys in the request (or the active ones) without saving. */
  async test(b: Input, by: string) {
    const r = await this.row();
    const mode = b.mode === 'production' ? 'production' : b.mode === 'sandbox' ? 'sandbox' : this.cf.cfg.env;
    let secret = clip(b.secretKey, 300) || null;
    const appId = clip(b.appId, 100) || null;
    let cfg: CashfreeConfig = this.cf.cfg;
    if (appId || secret || b.mode) {
      if (!secret) { try { secret = r?.secret_enc && (!appId || appId === r.app_id) ? unseal(this.key, r.secret_enc) : (this.cf.cfg.appId === (appId ?? this.cf.cfg.appId) ? this.cf.cfg.secret : null); } catch { secret = null; } }
      cfg = { ...this.cf.cfg, env: mode, base: cashfreeBase(mode), appId: appId ?? this.cf.cfg.appId, secret, enabled: !!(appId ?? this.cf.cfg.appId) && !!secret };
    }
    const res = await this.cf.testConnection(cfg);
    await this.audit('TESTED', by, { mode: cfg.env, ok: res.ok, status: res.status });
    return res;
  }
  async audit(action: string, by: string | null, detail: Record<string, unknown>) {
    await this.db.run("INSERT INTO payment_gateway_audit (provider, action, actor_id, detail) VALUES ('cashfree',?,?,?)", action, by, JSON.stringify(detail));
  }
  async history(limit = 20) { return this.db.all<any>("SELECT action, actor_id, detail, at FROM payment_gateway_audit WHERE provider = 'cashfree' ORDER BY at DESC, id DESC LIMIT ?", limit); }
}

/** Super admin only (Marketplace Team manages fees and banners, never the keys). Mounted inside the staff auth plugin. */
export function registerGatewayAdmin(api: FastifyInstance, st: PaymentSettings, nameOf: (id: string | null) => string | null) {
  const sa = (req: any) => { if (req.user?.role !== 'SUPER_ADMIN') throw new GatewayError('Only the super admin can manage payment keys', 403, 'forbidden'); return req.user.id as string; };
  const out = async () => ({ data: await st.view(nameOf), history: (await st.history()).map((h) => ({ action: h.action, by: nameOf(h.actor_id), at: h.at, detail: h.detail })) });
  api.get('/api/premium-sourcing/gateway', async (req) => { sa(req); return out(); });
  api.put<{ Body: Record<string, unknown> }>('/api/premium-sourcing/gateway', async (req) => { const by = sa(req); await st.save(req.body ?? {}, by); return out(); });
  api.post<{ Body: Record<string, unknown> }>('/api/premium-sourcing/gateway/test', async (req) => { const by = sa(req); return { data: await st.test(req.body ?? {}, by) }; });
  api.delete<{ Querystring: { confirm?: string } }>('/api/premium-sourcing/gateway', async (req) => {
    const by = sa(req); if (req.query.confirm !== '1') throw new GatewayError('Please confirm: this removes the saved keys (env keys, if any, take over)', 400, 'confirm');
    await st.clear(by); return out();
  });
}
