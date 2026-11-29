/**
 * Cashfree Payment Gateway (PG REST API, x-api-version CASHFREE_API_VERSION, default 2025-01-01; 2023-08-01 also works).
 * Server-side only: orders are created here with the amount from our own fee snapshot, payment status is always
 * re-read from Cashfree (GET /orders/{id}) before anything is marked paid, and webhooks are accepted only with a valid
 * x-webhook-signature = base64(HMAC-SHA256(timestamp + rawBody, secret)). Nothing is enabled without CASHFREE_APP_ID
 * and CASHFREE_SECRET_KEY.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface CashfreeConfig { enabled: boolean; env: 'sandbox' | 'production'; appId: string | null; secret: string | null; webhookSecret: string | null; apiVersion: string; base: string; returnUrl: string; notifyUrl: string }
export const cashfreeBase = (mode: 'sandbox' | 'production') => (mode === 'production' ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg');
export function cashfreeConfigFromEnv(env: NodeJS.ProcessEnv = process.env): CashfreeConfig {
  const mode = String(env.CASHFREE_ENV ?? 'sandbox').toLowerCase() === 'production' ? 'production' : 'sandbox';
  const appId = env.CASHFREE_APP_ID || null, secret = env.CASHFREE_SECRET_KEY || null;
  const site = String(env.APP_URL ?? 'https://sourceeasy.in').replace(/\/$/, '');
  return {
    enabled: !!appId && !!secret, env: mode, appId, secret, webhookSecret: env.CASHFREE_WEBHOOK_SECRET || secret,
    apiVersion: env.CASHFREE_API_VERSION || '2025-01-01',
    base: cashfreeBase(mode),
    returnUrl: `${site}/pay/premium?order_id={order_id}`, notifyUrl: `${site}/api/public/payments/cashfree/webhook`,
  };
}

export class CashfreeError extends Error { constructor(msg: string, public status = 502) { super(msg); } }
export type CfOrderStatus = 'ACTIVE' | 'PAID' | 'EXPIRED' | 'TERMINATED' | 'TERMINATION_REQUESTED' | string;

export class Cashfree {
  constructor(public cfg: CashfreeConfig, private http: typeof fetch = fetch) {}
  get enabled() { return this.cfg.enabled; }
  /** Swap the active keys (admin settings saved / cleared). Same HTTP client, so tests keep their mock. */
  setConfig(cfg: CashfreeConfig) { this.cfg = cfg; }
  /**
   * Harmless authenticated check: GET an order id that cannot exist. Valid keys → 404 order_not_found; wrong keys → 401/403.
   * Nothing is created. Never echoes the keys.
   */
  async testConnection(cfg: CashfreeConfig = this.cfg): Promise<{ ok: boolean; status: number; message: string }> {
    if (!cfg.appId || !cfg.secret) return { ok: false, status: 0, message: 'App ID and Secret Key are required' };
    try {
      const r = await this.http(`${cfg.base}/orders/se-connection-test-${Date.now()}`, { method: 'GET', headers: { 'x-client-id': cfg.appId, 'x-client-secret': cfg.secret, 'x-api-version': cfg.apiVersion, accept: 'application/json' } });
      const j: any = await r.json().catch(() => ({}));
      const code = typeof j?.code === 'string' ? j.code.slice(0, 60) : '';
      if (r.status === 404 || r.ok) return { ok: true, status: r.status, message: `Connected to Cashfree ${cfg.env}` };
      if (r.status === 401 || r.status === 403) return { ok: false, status: r.status, message: `Cashfree rejected the keys (${r.status}${code ? ` ${code}` : ''}). Check the App ID, Secret Key and mode.` };
      return { ok: false, status: r.status, message: `Cashfree answered ${r.status}${code ? ` ${code}` : ''}` };
    } catch { return { ok: false, status: 0, message: 'Could not reach Cashfree from the server' }; }
  }
  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (!this.enabled) throw new CashfreeError('Online payment is not configured yet', 503);
    const r = await this.http(`${this.cfg.base}${path}`, { method, headers: { 'x-client-id': this.cfg.appId!, 'x-client-secret': this.cfg.secret!, 'x-api-version': this.cfg.apiVersion, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new CashfreeError(`Payment gateway error (${r.status}${j?.code ? ` ${String(j.code).slice(0, 40)}` : ''})`, r.status >= 500 ? 502 : 400);
    return j as T;
  }
  createOrder(o: { orderId: string; amount: number; customerId: string; phone: string; email?: string | null; name?: string | null; note?: string }) {
    return this.call<{ cf_order_id: string | number; order_id: string; payment_session_id: string; order_status: CfOrderStatus; order_amount: number; order_currency: string }>('POST', '/orders', {
      order_id: o.orderId, order_amount: Math.round(o.amount * 100) / 100, order_currency: 'INR',
      customer_details: { customer_id: o.customerId.replace(/[^\w-]/g, '').slice(0, 50), customer_phone: (o.phone.replace(/\D/g, '').slice(-10)) || '9999999999', ...(o.email ? { customer_email: o.email } : {}), ...(o.name ? { customer_name: o.name.slice(0, 100) } : {}) },
      order_meta: { return_url: this.cfg.returnUrl, notify_url: this.cfg.notifyUrl },
      order_note: (o.note ?? '').slice(0, 200),
    });
  }
  getOrder(orderId: string) { return this.call<{ order_id: string; order_status: CfOrderStatus; order_amount: number; order_currency: string; cf_order_id: string | number }>('GET', `/orders/${encodeURIComponent(orderId)}`); }
  payments(orderId: string) { return this.call<{ cf_payment_id: string | number; payment_status: string; payment_amount: number }[]>('GET', `/orders/${encodeURIComponent(orderId)}/payments`); }
  refund(orderId: string, refundId: string, amount: number, note: string) {
    return this.call<{ refund_id: string; cf_refund_id: string | number; refund_status: string; refund_amount: number }>('POST', `/orders/${encodeURIComponent(orderId)}/refunds`, { refund_amount: Math.round(amount * 100) / 100, refund_id: refundId, refund_note: note.slice(0, 100) });
  }
}

/** Cashfree webhook signature: base64(HMAC-SHA256(timestamp + rawBody, secret)). Rejects timestamps older than 15 min. */
export function verifyCashfreeSignature(secret: string | null, rawBody: string, timestamp: unknown, signature: unknown, now = Date.now()) {
  if (!secret || typeof timestamp !== 'string' || typeof signature !== 'string' || !timestamp || !signature) return false;
  const ts = Number(timestamp); if (!Number.isFinite(ts)) return false;
  const ms = ts > 1e12 ? ts : ts * 1000; if (Math.abs(now - ms) > 15 * 60_000) return false;
  const want = Buffer.from(createHmac('sha256', secret).update(timestamp + rawBody).digest('base64')), got = Buffer.from(signature);
  return want.length === got.length && timingSafeEqual(want, got);
}
export const signCashfree = (secret: string, rawBody: string, timestamp: string) => createHmac('sha256', secret).update(timestamp + rawBody).digest('base64');
