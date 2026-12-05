/**
 * Razorpay Payment Gateway (Orders + Checkout + webhooks).
 * Server-side only: orders are created here with the amount from our own fee snapshot (paise).
 * A request is marked paid only after Razorpay reports the order as paid with the same amount,
 * or after a payment signature (HMAC-SHA256 of order_id|payment_id with the key secret) is verified
 * and the order is then re-read from Razorpay. Webhooks are accepted only with a valid
 * X-Razorpay-Signature = hex(HMAC-SHA256(rawBody, webhook secret)).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export type RazorpayMode = 'test' | 'live';
export interface RazorpayConfig {
  enabled: boolean;
  env: RazorpayMode;
  keyId: string | null;
  secret: string | null;
  webhookSecret: string | null;
  base: string;
  notifyUrl: string;
}

export const razorpayBase = () => 'https://api.razorpay.com/v1';
export const razorpayModeFromKey = (keyId: string | null | undefined): RazorpayMode =>
  String(keyId ?? '').startsWith('rzp_live_') ? 'live' : 'test';

export function razorpayConfigFromEnv(env: NodeJS.ProcessEnv = process.env): RazorpayConfig {
  const keyId = env.RAZORPAY_KEY_ID || null, secret = env.RAZORPAY_KEY_SECRET || null;
  const site = String(env.APP_URL ?? 'https://sourceeasy.in').replace(/\/$/, '');
  const forced = String(env.RAZORPAY_ENV ?? '').toLowerCase();
  const mode: RazorpayMode = forced === 'live' || forced === 'production' ? 'live' : forced === 'test' || forced === 'sandbox' ? 'test' : razorpayModeFromKey(keyId);
  return {
    enabled: !!keyId && !!secret, env: mode, keyId, secret,
    webhookSecret: env.RAZORPAY_WEBHOOK_SECRET || null,
    base: razorpayBase(),
    notifyUrl: `${site}/api/public/payments/razorpay/webhook`,
  };
}

export class RazorpayError extends Error { constructor(msg: string, public status = 502) { super(msg); } }

export type RzOrder = { id: string; amount: number; currency: string; status: string; receipt?: string };
const auth = (cfg: RazorpayConfig) => 'Basic ' + Buffer.from(`${cfg.keyId}:${cfg.secret}`).toString('base64');

export class Razorpay {
  constructor(public cfg: RazorpayConfig, private http: typeof fetch = fetch) {}
  get enabled() { return this.cfg.enabled; }
  setConfig(cfg: RazorpayConfig) { this.cfg = cfg; }
  /**
   * Authenticated check: create a ₹1 (100 paise) test order. Valid keys → 200 with an order id; wrong keys → 401.
   * Never echoes the keys. The tiny unpaid order is left in the Razorpay test account (no capture, no charge).
   */
  async testConnection(cfg: RazorpayConfig = this.cfg): Promise<{ ok: boolean; status: number; message: string }> {
    if (!cfg.keyId || !cfg.secret) return { ok: false, status: 0, message: 'Key ID and Key Secret are required' };
    try {
      const receipt = `se-test-${Date.now()}`.slice(0, 40);
      const r = await this.http(`${cfg.base}/orders`, {
        method: 'POST',
        headers: { authorization: auth(cfg), accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ amount: 100, currency: 'INR', receipt, notes: { purpose: 'source-easy-connection-test' }, payment_capture: 1 }),
      });
      const j: any = await r.json().catch(() => ({}));
      if (r.ok && j?.id) return { ok: true, status: r.status, message: `Connected to Razorpay ${cfg.env} (test order ${String(j.id).slice(0, 20)})` };
      if (r.status === 401 || r.status === 403) return { ok: false, status: r.status, message: 'Razorpay rejected the keys. Check the Key ID, Key Secret and mode (test vs live).' };
      const desc = typeof j?.error?.description === 'string' ? j.error.description.slice(0, 80) : '';
      return { ok: false, status: r.status, message: `Razorpay answered ${r.status}${desc ? `: ${desc}` : ''}` };
    } catch { return { ok: false, status: 0, message: 'Could not reach Razorpay from the server' }; }
  }
  private async call<T>(method: string, path: string, body?: unknown, cfg: RazorpayConfig = this.cfg): Promise<T> {
    if (!cfg.enabled) throw new RazorpayError('Online payment is not configured yet', 503);
    const r = await this.http(`${cfg.base}${path}`, {
      method,
      headers: { authorization: auth(cfg), accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (r.status === 401 || r.status === 403) throw new RazorpayError('Payment gateway authentication failed', 401);
      // Never include keys or raw gateway bodies in the message (logs and client errors).
      throw new RazorpayError('Payment gateway error', 500);
    }
    return j as T;
  }
  createOrder(o: { receipt: string; amountPaise: number; notes?: Record<string, string> }) {
    if (!Number.isInteger(o.amountPaise) || o.amountPaise < 100) throw new RazorpayError('Invalid payment amount', 400);
    return this.call<RzOrder>('POST', '/orders', {
      amount: o.amountPaise, currency: 'INR', receipt: o.receipt.slice(0, 40),
      notes: o.notes ?? {}, payment_capture: 1,
    });
  }
  getOrder(orderId: string) { return this.call<RzOrder>('GET', `/orders/${encodeURIComponent(orderId)}`); }
  getPayment(paymentId: string) {
    return this.call<{ id: string; order_id: string; amount: number; currency: string; status: string }>('GET', `/payments/${encodeURIComponent(paymentId)}`);
  }
}

/** Checkout signature: hex(HMAC-SHA256(order_id + '|' + payment_id, key secret)). */
export function verifyRazorpayPaymentSignature(secret: string | null, orderId: unknown, paymentId: unknown, signature: unknown) {
  if (!secret || typeof orderId !== 'string' || typeof paymentId !== 'string' || typeof signature !== 'string') return false;
  if (!orderId || !paymentId || !signature) return false;
  const want = Buffer.from(createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex'));
  const got = Buffer.from(signature);
  return want.length === got.length && timingSafeEqual(want, got);
}
export const signRazorpayPayment = (secret: string, orderId: string, paymentId: string) =>
  createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');

/** Webhook signature: hex(HMAC-SHA256(rawBody, webhook secret)). Header: X-Razorpay-Signature. */
export function verifyRazorpayWebhookSignature(secret: string | null, rawBody: string, signature: unknown) {
  if (!secret || typeof signature !== 'string' || !signature || rawBody == null) return false;
  const want = Buffer.from(createHmac('sha256', secret).update(rawBody).digest('hex'));
  const got = Buffer.from(signature);
  return want.length === got.length && timingSafeEqual(want, got);
}
export const signRazorpayWebhook = (secret: string, rawBody: string) =>
  createHmac('sha256', secret).update(rawBody).digest('hex');

export function razorpayOrderIdFromWebhook(raw: string): string {
  try {
    const j = JSON.parse(raw);
    const ev = String(j?.event ?? '');
    if (ev === 'order.paid') return String(j?.payload?.order?.entity?.id ?? '');
    if (ev === 'payment.captured') return String(j?.payload?.payment?.entity?.order_id ?? '');
    return String(j?.payload?.payment?.entity?.order_id || j?.payload?.order?.entity?.id || '');
  } catch { return ''; }
}
