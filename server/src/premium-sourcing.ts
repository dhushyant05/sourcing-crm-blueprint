/**
 * Two premium services for signed-in portal customers: Find a supplier, and Source a product.
 *
 * Find a supplier: staff match a supplier from the library or source a new one, and share details with the customer
 * only after they mark them shared. Source a product: staff start a normal sourcing request (quote/order pipeline);
 * supplier identity is never shared on the premium request itself.
 *
 * Find a supplier is retired for new customer requests (existing records stay visible to staff). Source a product is
 * the customer-facing service. Each service still has its own Free/Paid switch and fee. In Free mode the request goes
 * straight to staff with no payment step. Paid mode uses the active gateway (Razorpay by default; Cashfree code is
 * kept): the fee comes ONLY from the current admin fee version, is snapshotted on the request, and the order is created
 * server-side. A request becomes PAID only after the gateway confirms the order as paid with the same amount (Razorpay
 * payment signatures and webhooks are also verified). If Paid is selected without gateway keys (or without an enabled
 * fee), customers stay on Free so the form never breaks; the admin sees a warning. Existing requests keep the billing
 * mode and service type they were created under.
 *
 * Privacy: China staff never see the customer's identity or contact (masked request). India staff never see supplier
 * identity; only the Marketplace Team, China staff and the super admin do. The customer sees supplier details only
 * after staff mark them shared, and only on Find a supplier requests.
 */
import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import sharp from 'sharp';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Db } from './db.js';
import type { User } from './users.js';
import type { PermStore } from './permissions.js';
import type { Attachment, Staged, UploadStore } from './uploads.js';
import type { CustomerUser } from './portal.js';
import { Cashfree, verifyCashfreeSignature } from './cashfree.js';
import { Razorpay, verifyRazorpayPaymentSignature, verifyRazorpayWebhookSignature, razorpayOrderIdFromWebhook } from './razorpay.js';
import type { GatewayProvider } from './payment-settings.js';

export class PsError extends Error { constructor(msg: string, public status = 400, public appCode?: string) { super(msg); } }
const bad = (m: string, s = 400, c?: string): never => { throw new PsError(m, s, c); };
const clip = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n);
const money = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 10_000_000 ? Math.round(n * 100) / 100 : null; };
const r2 = (n: number) => Math.round(n * 100) / 100;
export const psKey = (id: string) => `ps_${id}`;
export const pbKey = (id: string) => `pb_${id}`;

// ---------------------------------------------------------------- pricing
export interface CategoryRule { category: string; libraryFee: number | null; sourcingFee: number | null }
export interface FeeVersion { id: number; enabled: boolean; currency: 'INR'; libraryFee: number; sourcingFee: number; expressSurcharge: number; gstPct: number; categoryRules: CategoryRule[]; pitch: string | null; createdBy: string | null; createdAt: string }
export const URGENCIES = ['STANDARD', 'EXPRESS'] as const;
export type Urgency = (typeof URGENCIES)[number];
export interface PriceSnapshot { versionId: number; currency: 'INR'; libraryFee: number; sourcingFee: number; express: number; amount: number; gstPct: number; gst: number; total: number; category: string | null; urgency: Urgency }

const fv = (r: any): FeeVersion => ({ id: Number(r.id), enabled: !!r.enabled, currency: 'INR', libraryFee: Number(r.library_fee), sourcingFee: Number(r.sourcing_fee), expressSurcharge: Number(r.express_surcharge),
  gstPct: Number(r.gst_pct), categoryRules: Array.isArray(r.category_rules) ? r.category_rules : JSON.parse(r.category_rules ?? '[]'), pitch: r.pitch ?? null, createdBy: r.created_by ?? null, createdAt: r.created_at });

/** Pure fee calculation (tested). Category rules match case-insensitively; a null fee in a rule falls back to the base fee. */
export function priceFor(v: FeeVersion, category: string | null | undefined, urgency: Urgency): PriceSnapshot {
  const cat = clip(category, 120) || null;
  const rule = cat ? v.categoryRules.find((x) => x.category.trim().toLowerCase() === cat.toLowerCase()) : undefined;
  const libraryFee = rule?.libraryFee ?? v.libraryFee, sourcingFee = Math.max(rule?.sourcingFee ?? v.sourcingFee, libraryFee);
  const express = urgency === 'EXPRESS' ? v.expressSurcharge : 0;
  const amount = r2(libraryFee + express), gst = r2((amount * v.gstPct) / 100);
  return { versionId: v.id, currency: 'INR', libraryFee, sourcingFee, express, amount, gstPct: v.gstPct, gst, total: r2(amount + gst), category: cat, urgency };
}
export function topUpFor(p: PriceSnapshot) { const amount = r2(Math.max(0, p.sourcingFee - p.libraryFee)); const gst = r2((amount * p.gstPct) / 100); return { amount, gst, total: r2(amount + gst) }; }

export const BILLING_MODES = ['free', 'paid'] as const;
export type BillingMode = (typeof BILLING_MODES)[number];
export interface BillingState { requested: BillingMode; effective: BillingMode; warning: string | null }
/** Effective customer mode: Paid only when it was selected AND the active gateway keys and an enabled fee are in place; otherwise Free. */
export function billingState(requested: BillingMode, opts: { gatewayEnabled: boolean; feeEnabled: boolean; gatewayName?: string }): BillingState {
  const gw = opts.gatewayName ?? 'Razorpay';
  if (requested !== 'paid') return { requested: 'free', effective: 'free', warning: null };
  if (!opts.gatewayEnabled) return { requested: 'paid', effective: 'free', warning: `Paid mode needs ${gw} keys. Customers stay on Free until the keys are saved and tested.` };
  if (!opts.feeEnabled) return { requested: 'paid', effective: 'free', warning: 'Paid mode needs a fee above ₹0 with the service switched on. Customers stay on Free until then.' };
  return { requested: 'paid', effective: 'paid', warning: null };
}
export const SERVICE_TYPES = ['FIND_SUPPLIER', 'SOURCE_PRODUCT'] as const;
export type ServiceType = (typeof SERVICE_TYPES)[number];
export const SERVICE_META: Record<ServiceType, { title: string; slug: string; pitch: string }> = {
  FIND_SUPPLIER: { title: 'Find a supplier', slug: 'find-supplier', pitch: 'Tell us what you want to buy. If we already have a trusted supplier in our library we share them right away; if not, our team in China sources one for you.' },
  SOURCE_PRODUCT: { title: 'Source a product', slug: 'source-a-product', pitch: 'Source a product — ₹999 per request. Tell us the product, specifications, quantity, target price and a reference. We source and procure it, then send a Source Easy quote through the usual order flow. Supplier identity stays with our team.' },
};
export function parseService(v: unknown, fallback: ServiceType | null = 'SOURCE_PRODUCT'): ServiceType {
  const s = String(v ?? '');
  if ((SERVICE_TYPES as readonly string[]).includes(s)) return s as ServiceType;
  if (fallback) return fallback;
  return bad('Choose Find a supplier or Source a product', 400, 'serviceType');
}
export const FREE_PROMO = 'Premium · Free for a limited time';
export const PAYMENTS_OPENING_SOON = 'Payments opening soon — this request is free for now';
export function promoOf(billing: BillingState, custom?: string | null) {
  if (billing.effective === 'paid') return null;
  const t = clip(custom, 160);
  if (billing.requested === 'paid') return t || PAYMENTS_OPENING_SOON;
  return t || FREE_PROMO;
}
export function freePrice(category: string | null | undefined, urgency: Urgency, versionId = 0): PriceSnapshot {
  return { versionId, currency: 'INR', libraryFee: 0, sourcingFee: 0, express: 0, amount: 0, gstPct: 0, gst: 0, total: 0, category: clip(category, 120) || null, urgency };
}

export function cleanFeeInput(b: Record<string, unknown>) {
  const need = (k: string) => money(b[k]) ?? bad(`${k} must be an amount between 0 and 1,00,00,000`, 400, k);
  const gst = Number(b.gstPct); if (!Number.isFinite(gst) || gst < 0 || gst > 28) bad('GST % must be between 0 and 28', 400, 'gstPct');
  const rules: CategoryRule[] = Array.isArray(b.categoryRules) ? (b.categoryRules as any[]).slice(0, 100).map((x) => ({
    category: clip(x?.category, 120), libraryFee: x?.libraryFee === '' || x?.libraryFee == null ? null : money(x.libraryFee), sourcingFee: x?.sourcingFee === '' || x?.sourcingFee == null ? null : money(x.sourcingFee),
  })).filter((x) => x.category) : [];
  const v = { enabled: b.enabled === true || b.enabled === 'true', libraryFee: need('libraryFee'), sourcingFee: need('sourcingFee'), expressSurcharge: need('expressSurcharge'), gstPct: Math.round(gst * 100) / 100, categoryRules: rules, pitch: clip(b.pitch, 600) || null };
  if (v.enabled && v.libraryFee <= 0) bad('Set a fee above ₹0 before switching the service on', 400, 'libraryFee');
  return v;
}

// ---------------------------------------------------------------- statuses
export const STATUSES = ['AWAITING_PAYMENT', 'PAID', 'IN_REVIEW', 'FOUND_IN_LIBRARY', 'SOURCING', 'SUPPLIER_SHARED', 'CLOSED', 'REFUNDED', 'CANCELLED'] as const;
export type Status = (typeof STATUSES)[number];
const NEXT: Record<string, Status[]> = {
  PAID: ['IN_REVIEW', 'FOUND_IN_LIBRARY', 'SOURCING'], IN_REVIEW: ['FOUND_IN_LIBRARY', 'SOURCING'], FOUND_IN_LIBRARY: ['SOURCING'], SOURCING: ['FOUND_IN_LIBRARY'],
  SUPPLIER_SHARED: ['CLOSED'],
};
export const CUSTOMER_STATUS: Record<string, string> = { AWAITING_PAYMENT: 'Awaiting payment', PAID: 'Paid — in queue', IN_REVIEW: 'In review', FOUND_IN_LIBRARY: 'Supplier found', SOURCING: 'Sourcing a supplier', SUPPLIER_SHARED: 'Supplier shared', CLOSED: 'Closed', REFUNDED: 'Refunded', CANCELLED: 'Cancelled' };
export function customerStatusLabel(service: ServiceType, status: string) {
  if (service === 'SOURCE_PRODUCT') {
    const src: Record<string, string> = { AWAITING_PAYMENT: 'Awaiting payment', PAID: 'Paid — in queue', IN_REVIEW: 'In review', SOURCING: 'Sourcing your product', FOUND_IN_LIBRARY: 'In progress', SUPPLIER_SHARED: 'In progress', CLOSED: 'Closed', REFUNDED: 'Refunded', CANCELLED: 'Cancelled' };
    return src[status] ?? status;
  }
  return CUSTOMER_STATUS[status] ?? status;
}
function nextOf(service: ServiceType, status: string): Status[] {
  if (service === 'SOURCE_PRODUCT') {
    const map: Record<string, Status[]> = { PAID: ['IN_REVIEW', 'SOURCING'], IN_REVIEW: ['SOURCING'], SOURCING: [] };
    return map[status] ?? [];
  }
  return NEXT[status] ?? [];
}

// ---------------------------------------------------------------- viewer rules
export interface Viewer { seeCustomer: boolean; seeSupplier: boolean; canShare: boolean; canManage: boolean; canEditResult: boolean }
export function viewerOf(perms: PermStore, u: User): Viewer | null {
  const sa = u.role === 'SUPER_ADMIN', china = u.role.startsWith('CHINA'), india = u.role.startsWith('INDIA'), mt = u.role === 'MARKETPLACE_TEAM';
  if (!sa && !perms.can(u, 'sourcing.premium.work') && !perms.can(u, 'sourcing.premium.manage')) return null;
  if (u.role === 'SUPPLIER') return null;
  const canManage = sa || perms.can(u, 'sourcing.premium.manage');
  return { seeCustomer: !china, seeSupplier: sa || mt || china, canShare: sa || mt || india, canManage, canEditResult: sa || mt || china };
}
const maskEmail = (e: string | null) => (e ? `${e[0]}•••@${e.split('@')[1]?.replace(/^[^.]+/, '•••') ?? '•••'}` : null);
const maskPhone = (p: string | null) => (p ? `•••• ${String(p).replace(/\D/g, '').slice(-2)}` : null);

export interface SupplierResult { source: 'LIBRARY' | 'NEW'; supplierId: string | null; name: string; contact: string | null; phone: string | null; email: string | null; wechat: string | null; website: string | null; city: string | null; address: string | null; products: string | null; notes: string | null }
function cleanResult(b: Record<string, unknown>): Omit<SupplierResult, 'source' | 'supplierId'> {
  const s = (k: string, n = 200) => clip(b[k], n) || null;
  const name = s('name', 160) ?? bad('Supplier name is required', 400, 'name');
  const website = s('website', 300); if (website && !/^https?:\/\//i.test(website)) bad('Website must start with http:// or https://', 400, 'website');
  return { name: name!, contact: s('contact', 120), phone: s('phone', 60), email: s('email', 160), wechat: s('wechat', 80), website, city: s('city', 120), address: s('address', 500), products: s('products', 1000), notes: s('notes', 2000) };
}

// ---------------------------------------------------------------- deps
export interface PremiumDeps {
  db: Db; uploads: UploadStore; perms: PermStore; secret: string; cashfree: Cashfree; razorpay: Razorpay; activeGateway: () => GatewayProvider; gatewayEnabled: () => boolean;
  readMultipart: (req: FastifyRequest, maxFiles: number) => Promise<{ fields: Record<string, string>; files: Staged[]; err: { status: number; error: string; code: string } | null }>;
  mediaSync?: (key: string, list: Attachment[]) => Promise<void>;
  /** Customer email/app notification (allowlisted template variables only). */
  notify?: (customerId: string, template: 'PREMIUM_PAID' | 'PREMIUM_RECEIPT' | 'PREMIUM_RECEIVED' | 'PREMIUM_SOURCING' | 'PREMIUM_TOPUP_DUE' | 'PREMIUM_SUPPLIER_SHARED', vars: { reference: string; label: string }, dedupe: string, target?: { kind: 'premium'; id: string }) => Promise<void>;
  /** Staff alert (bell + staff app + push if configured): super admin, Marketplace Team and the assigned / fulfilment staff. */
  notifyStaff?: (kind: 'PREMIUM_PAID' | 'PREMIUM_NEW', r: { id: string; ref: string; product: string; assignedTo: string | null; leadId: string | null; detail: string }) => Promise<void>;
  /** Staff live refresh. */
  live?: (id: string) => Promise<void>;
  /** Manufacturer details staff chose to share on the linked sourcing lead (null unless switched on). */
  manufacturerOf?: (leadId: string) => Promise<unknown>;
  log?: { info: (o: unknown, m?: string) => void; error: (o: unknown, m?: string) => void };
  /** Start a normal sourcing lead (quote/order pipeline) from a Source a product request. */
  startSourcingLead?: (input: {
    customerId: string; customerUserId: string | null; product: string; quantity: string | null;
    targetPrice: number | null; targetCurrency: string | null; destination: string | null;
    description: string | null; specs: string | null; referenceUrl: string | null;
    premiumId: string; reference: string;
  }) => Promise<{ leadId: string; leadRef: string }>;
}

export class PremiumStore {
  constructor(private db: Db) {}
  async fee(service: ServiceType = 'FIND_SUPPLIER'): Promise<FeeVersion | null> { const r = await this.db.get('SELECT * FROM premium_fee_versions WHERE service_type = ? ORDER BY id DESC LIMIT 1', service); return r ? fv(r) : null; }
  async feeHistory(service: ServiceType = 'FIND_SUPPLIER') { return (await this.db.all('SELECT * FROM premium_fee_versions WHERE service_type = ? ORDER BY id DESC LIMIT 50', service)).map(fv); }
  async saveFee(v: ReturnType<typeof cleanFeeInput>, by: string, service: ServiceType = 'FIND_SUPPLIER') {
    await this.db.run('INSERT INTO premium_fee_versions (enabled, library_fee, sourcing_fee, express_surcharge, gst_pct, category_rules, pitch, created_by, service_type) VALUES (?,?,?,?,?,?,?,?,?)',
      v.enabled, v.libraryFee, v.sourcingFee, v.expressSurcharge, v.gstPct, JSON.stringify(v.categoryRules), v.pitch, by, service);
    return (await this.fee(service))!;
  }
  async requestedBilling(service: ServiceType = 'FIND_SUPPLIER'): Promise<BillingMode> {
    const r = await this.db.get<{ billing_mode: string }>('SELECT billing_mode FROM premium_service_settings WHERE service_type = ?', service);
    return r?.billing_mode === 'paid' ? 'paid' : 'free';
  }
  async billingOf(deps: Pick<PremiumDeps, 'cashfree' | 'razorpay' | 'activeGateway' | 'gatewayEnabled'>, service: ServiceType = 'FIND_SUPPLIER'): Promise<BillingState> {
    const fee = await this.fee(service);
    return billingState(await this.requestedBilling(service), { gatewayEnabled: deps.gatewayEnabled(), feeEnabled: !!fee?.enabled, gatewayName: deps.activeGateway() === 'cashfree' ? 'Cashfree' : 'Razorpay' });
  }
  async saveBilling(mode: BillingMode, by: string, service: ServiceType = 'FIND_SUPPLIER', promoText?: string | null) {
    const promo = promoText === undefined ? undefined : (clip(promoText, 160) || null);
    if (promo === undefined) {
      await this.db.run(`INSERT INTO premium_service_settings (service_type, billing_mode, updated_by, updated_at) VALUES (?,?,?,now())
        ON CONFLICT (service_type) DO UPDATE SET billing_mode = EXCLUDED.billing_mode, updated_by = EXCLUDED.updated_by, updated_at = now()`, service, mode, by);
    } else {
      await this.db.run(`INSERT INTO premium_service_settings (service_type, billing_mode, promo_text, updated_by, updated_at) VALUES (?,?,?,?,now())
        ON CONFLICT (service_type) DO UPDATE SET billing_mode = EXCLUDED.billing_mode, promo_text = EXCLUDED.promo_text, updated_by = EXCLUDED.updated_by, updated_at = now()`, service, mode, promo, by);
    }
    return mode;
  }
  async billingMeta(service: ServiceType = 'FIND_SUPPLIER') {
    return this.db.get<{ billing_mode: BillingMode; promo_text: string | null; updated_by: string | null; updated_at: string }>('SELECT billing_mode, promo_text, updated_by, updated_at FROM premium_service_settings WHERE service_type = ?', service);
  }
  async servicePublic(deps: Pick<PremiumDeps, 'cashfree' | 'razorpay' | 'activeGateway' | 'gatewayEnabled'>, service: ServiceType) {
    const v = await this.fee(service);
    const billing = await this.billingOf(deps, service);
    const meta = await this.billingMeta(service);
    const paid = billing.effective === 'paid';
    const retired = service === 'FIND_SUPPLIER';
    const showFee = !!v?.enabled && (paid || billing.requested === 'paid');
    const gw = deps.activeGateway();
    const paymentMode = paid ? (gw === 'razorpay' ? (deps.razorpay.cfg.env === 'live' ? 'production' : 'sandbox') : deps.cashfree.cfg.env) : null;
    return {
      key: service, title: SERVICE_META[service].title, slug: SERVICE_META[service].slug,
      enabled: !retired, retired, comingSoon: false, billingMode: billing.effective, requestedBillingMode: billing.requested,
      promo: retired ? null : promoOf(billing, meta?.promo_text ?? null),
      paymentMode, gateway: paid ? gw : null,
      paymentsOpeningSoon: !retired && billing.requested === 'paid' && billing.effective === 'free',
      fee: showFee && v ? { currency: 'INR' as const, from: v.libraryFee, sourcingFee: v.sourcingFee, expressSurcharge: v.expressSurcharge, gstPct: v.gstPct, total: priceFor(v, null, 'STANDARD').total, categories: v.categoryRules.map((r) => r.category) } : null,
      pitch: v?.pitch ?? SERVICE_META[service].pitch,
    };
  }
  async get(id: string) { return this.db.get<any>('SELECT * FROM premium_requests WHERE id = ?', clip(id, 80)); }
  async event(requestId: string, kind: string, actor: { kind: 'STAFF' | 'CUSTOMER' | 'SYSTEM'; id: string | null }, data: Record<string, unknown> = {}, db: Db = this.db) {
    await db.run('INSERT INTO premium_events (request_id, kind, actor_kind, actor_id, data) VALUES (?,?,?,?,?)', requestId, kind, actor.kind, actor.id, JSON.stringify(data));
  }
  async events(requestId: string) { return this.db.all<any>('SELECT * FROM premium_events WHERE request_id = ? ORDER BY id', requestId); }
  async nextRef(db: Db = this.db) {
    const y = new Date().getUTCFullYear();
    const r = await db.get<{ n: number }>("SELECT coalesce(max(substring(ref from 9)::int), 0)::int + 1 AS n FROM premium_requests WHERE ref LIKE ?", `PS-${y}-%`);
    return `PS-${y}-${String(r?.n ?? 1).padStart(4, '0')}`;
  }
}

/** Live banners: active, inside their date window, newest sort first. */
const LIVE_BANNERS = `SELECT * FROM premium_banners WHERE active AND (starts_at IS NULL OR starts_at <= now()) AND (ends_at IS NULL OR ends_at > now()) ORDER BY sort, created_at DESC LIMIT 8`;
const bannerSig = (secret: string, id: string, fid: string, exp: number) => createHmac('sha256', secret).update(`premium-banner:v1:${id}:${fid}:${exp}`).digest('base64url').slice(0, 32);
function sigOk(secret: string, id: string, fid: string, e?: string, s?: string) {
  const exp = Number(e); if (!s || !Number.isFinite(exp) || exp < Date.now() / 1000) return false;
  const a = Buffer.from(bannerSig(secret, id, fid, exp)), b = Buffer.from(String(s)); return a.length === b.length && timingSafeEqual(a, b);
}
const bannerPublic = (b: any) => ({ id: b.id, title: b.title, link: b.link ?? null, imageUrl: `/api/public/premium/banners/${b.id}/image?v=${b.image_file_id}`,
  mobileUrl: b.mobile_file_id ? `/api/public/premium/banners/${b.id}/image?kind=mobile&v=${b.mobile_file_id}` : null });

async function processBanner(path: string, w: number, h: number) {
  try { return await sharp(path, { failOn: 'error' }).rotate().resize({ width: w, height: h, fit: 'cover', position: 'attention' }).webp({ quality: 82 }).toBuffer(); }
  catch { return bad('The banner image could not be read. Use a JPG, PNG or WebP image.', 400, 'image'); }
}

/** Customer-facing public facts for both premium services. Top-level fields stay Find a supplier for older apps. Never internal data. */
async function publicInfo(store: PremiumStore, deps: PremiumDeps, extra: { registration: boolean }) {
  const banners = (await deps.db.all<any>(LIVE_BANNERS)).map(bannerPublic);
  const FIND_SUPPLIER = await store.servicePublic(deps, 'FIND_SUPPLIER');
  const SOURCE_PRODUCT = await store.servicePublic(deps, 'SOURCE_PRODUCT');
  return {
    enabled: true, comingSoon: false, billingMode: SOURCE_PRODUCT.billingMode, requestedBillingMode: SOURCE_PRODUCT.requestedBillingMode,
    promo: SOURCE_PRODUCT.promo, paymentMode: SOURCE_PRODUCT.paymentMode, fee: SOURCE_PRODUCT.fee, pitch: SOURCE_PRODUCT.pitch,
    gateway: SOURCE_PRODUCT.gateway, paymentsOpeningSoon: SOURCE_PRODUCT.paymentsOpeningSoon,
    banners, registration: extra.registration,
    services: { FIND_SUPPLIER, SOURCE_PRODUCT },
  };
}

export function registerPublicPremium(app: FastifyInstance, deps: PremiumDeps, opts: { registration: () => boolean; markPaid: (orderId: string, via: string) => Promise<unknown> }) {
  const store = new PremiumStore(deps.db);
  app.get('/api/public/premium', async (_req, reply) => reply.header('cache-control', 'public, max-age=30').send({ data: await publicInfo(store, deps, { registration: opts.registration() }) }));
  app.get<{ Params: { id: string }; Querystring: { kind?: string; e?: string; s?: string } }>('/api/public/premium/banners/:id/image', async (req, reply) => {
    let b = await deps.db.get<any>(`SELECT * FROM (${LIVE_BANNERS}) x WHERE id = ?`, req.params.id), cache = 'public, max-age=86400';
    const fidOf = (r: any) => (req.query.kind === 'mobile' ? r?.mobile_file_id : r?.image_file_id) as string | null;
    if (!b && req.query.s) { const any = await deps.db.get<any>('SELECT * FROM premium_banners WHERE id = ?', req.params.id); if (any && fidOf(any) && sigOk(deps.secret, any.id, fidOf(any)!, req.query.e, req.query.s)) { b = any; cache = 'private, max-age=600'; } }
    const fid = fidOf(b); if (!b || !fid) return reply.code(404).send({ error: 'Not found' });
    const f = deps.uploads.file(pbKey(b.id), fid); if (!f) return reply.code(404).send({ error: 'Not found' });
    return reply.header('content-type', f.meta.mime).header('cache-control', cache).header('cross-origin-resource-policy', 'cross-origin').send(createReadStream(f.path));
  });

  // Cashfree webhook: raw body kept for the signature; the payload is only a hint — status is re-read from Cashfree.
  app.register(async (hook) => {
    hook.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: 256 * 1024 }, (_req, body, done) => done(null, body));
    hook.post('/api/public/payments/cashfree/webhook', async (req, reply) => {
      const raw = typeof req.body === 'string' ? req.body : '';
      if (!verifyCashfreeSignature(deps.cashfree.cfg.webhookSecret, raw, req.headers['x-webhook-timestamp'], req.headers['x-webhook-signature'])) {
        deps.log?.info({ ip: req.ip }, 'cashfree webhook: bad signature'); return reply.code(401).send({ error: 'Bad signature' });
      }
      let orderId = ''; try { orderId = clip(JSON.parse(raw)?.data?.order?.order_id, 60); } catch { /* ignore */ }
      if (!orderId) return reply.code(200).send({ ok: true });
      try { await opts.markPaid(orderId, 'webhook'); } catch (e) { deps.log?.error({ err: e, orderId }, 'cashfree webhook processing failed'); return reply.code(500).send({ error: 'retry' }); }
      return { ok: true };
    });
    hook.post('/api/public/payments/razorpay/webhook', async (req, reply) => {
      const raw = typeof req.body === 'string' ? req.body : '';
      if (!verifyRazorpayWebhookSignature(deps.razorpay.cfg.webhookSecret, raw, req.headers['x-razorpay-signature'])) {
        deps.log?.info({ ip: req.ip }, 'razorpay webhook: bad signature'); return reply.code(401).send({ error: 'Bad signature' });
      }
      const orderId = clip(razorpayOrderIdFromWebhook(raw), 60);
      if (!orderId) return reply.code(200).send({ ok: true });
      try { await opts.markPaid(orderId, 'webhook'); } catch (e) { deps.log?.error({ err: e, orderId }, 'razorpay webhook processing failed'); return reply.code(500).send({ error: 'retry' }); }
      return { ok: true };
    });
  });
}

/** Shared payment logic: create a gateway order for an amount we computed, and mark paid only after the gateway confirms. */
export function paymentsFor(deps: PremiumDeps) {
  const store = new PremiumStore(deps.db);
  const create = async (req: any, purpose: 'INITIAL' | 'TOPUP', c: { customerId: string; phone: string; email: string | null; name: string }) => {
    const p = purpose === 'INITIAL' ? { amount: Number(req.price.amount), gst: Number(req.price.gst), total: Number(req.price.total) } : { amount: Number(req.topup.amount), gst: Number(req.topup.gst), total: Number(req.topup.total) };
    if (!(p.total > 0)) bad('Nothing to pay', 400, 'amount');
    const gateway = deps.activeGateway();
    // Reuse a fresh open order (same amount and gateway) instead of creating duplicates on double-clicks.
    const open = await deps.db.get<any>("SELECT * FROM premium_payments WHERE request_id = ? AND purpose = ? AND status = 'CREATED' AND total = ? AND gateway = ? AND created_at > now() - interval '20 minutes' ORDER BY created_at DESC LIMIT 1", req.id, purpose, p.total, gateway);
    if (open && (gateway === 'razorpay' ? open.order_id : open.payment_session_id)) return open;
    const n = Number((await deps.db.get<{ n: number }>('SELECT count(*)::int AS n FROM premium_payments WHERE request_id = ?', req.id))?.n ?? 0) + 1;
    const receipt = `${req.ref}-${purpose === 'TOPUP' ? 'T' : 'P'}${n}-${randomUUID().slice(0, 6)}`.replace(/[^\w-]/g, '');
    const id = randomUUID();
    if (gateway === 'razorpay') {
      if (!deps.razorpay.enabled) bad('Online payment is coming soon', 503, 'disabled');
      const o = await deps.razorpay.createOrder({ receipt, amountPaise: Math.round(p.total * 100), notes: { reference: String(req.ref), purpose, requestId: String(req.id) } });
      await deps.db.run('INSERT INTO premium_payments (id, request_id, purpose, order_id, cf_order_id, payment_session_id, amount, gst, total, gateway) VALUES (?,?,?,?,?,?,?,?,?,?)',
        id, req.id, purpose, o.id, receipt, null, p.amount, p.gst, p.total, 'razorpay');
    } else {
      if (!deps.cashfree.enabled) bad('Online payment is coming soon', 503, 'disabled');
      const o = await deps.cashfree.createOrder({ orderId: receipt, amount: p.total, customerId: c.customerId, phone: c.phone, email: c.email, name: c.name, note: `Source Easy premium sourcing ${req.ref}` });
      await deps.db.run('INSERT INTO premium_payments (id, request_id, purpose, order_id, cf_order_id, payment_session_id, amount, gst, total, gateway) VALUES (?,?,?,?,?,?,?,?,?,?)',
        id, req.id, purpose, receipt, String(o.cf_order_id ?? ''), o.payment_session_id, p.amount, p.gst, p.total, 'cashfree');
    }
    await store.event(req.id, 'PAYMENT_STARTED', { kind: 'CUSTOMER', id: c.customerId }, { purpose, total: p.total, gateway });
    return deps.db.get<any>('SELECT * FROM premium_payments WHERE id = ?', id);
  };
  /** Idempotent. Returns the request row after the check. Re-reads status from the gateway; never trusts the client alone. */
  const markPaid = async (orderId: string, via: string, paymentId?: string | null) => {
    const pay = await deps.db.get<any>('SELECT * FROM premium_payments WHERE order_id = ?', clip(orderId, 60));
    if (!pay) return null;
    if (pay.status === 'PAID') return store.get(pay.request_id);
    const gw = pay.gateway === 'razorpay' ? 'razorpay' : 'cashfree';
    let providerPaymentId: string | null = paymentId ?? pay.cf_payment_id ?? null;
    if (gw === 'razorpay') {
      const o = await deps.razorpay.getOrder(pay.order_id);
      if (o.status !== 'paid') return store.get(pay.request_id);
      if (Number(o.amount) !== Math.round(Number(pay.total) * 100) || (o.currency && o.currency !== 'INR')) {
        deps.log?.error({ orderId, got: o.amount, want: Math.round(Number(pay.total) * 100) }, 'razorpay amount mismatch — not marking paid');
        return store.get(pay.request_id);
      }
    } else {
      const o = await deps.cashfree.getOrder(pay.order_id);
      if (o.order_status !== 'PAID') {
        if (o.order_status === 'EXPIRED' || o.order_status === 'TERMINATED') await deps.db.run("UPDATE premium_payments SET status = 'EXPIRED', updated_at = now() WHERE id = ? AND status = 'CREATED'", pay.id);
        return store.get(pay.request_id);
      }
      if (Math.abs(Number(o.order_amount) - Number(pay.total)) > 0.009 || (o.order_currency && o.order_currency !== 'INR')) {
        deps.log?.error({ orderId, got: o.order_amount, want: pay.total }, 'cashfree amount mismatch — not marking paid');
        return store.get(pay.request_id);
      }
      try { const ps = await deps.cashfree.payments(pay.order_id); providerPaymentId = String(ps.find((x) => x.payment_status === 'SUCCESS')?.cf_payment_id ?? '') || providerPaymentId; } catch { /* optional */ }
    }
    let changed = false;
    await deps.db.tx(async (t) => {
      const n = await t.run("UPDATE premium_payments SET status = 'PAID', paid_at = now(), cf_payment_id = ?, updated_at = now() WHERE id = ? AND status <> 'PAID'", providerPaymentId, pay.id);
      if (!n) return; changed = true;
      if (pay.purpose === 'INITIAL') await t.run("UPDATE premium_requests SET status = 'PAID', updated_at = now() WHERE id = ? AND status = 'AWAITING_PAYMENT'", pay.request_id);
      else await t.run("UPDATE premium_requests SET topup = jsonb_set(topup, '{status}', '\"PAID\"'), updated_at = now() WHERE id = ? AND topup IS NOT NULL", pay.request_id);
      await store.event(pay.request_id, pay.purpose === 'INITIAL' ? 'PAID' : 'TOPUP_PAID', { kind: 'SYSTEM', id: null }, { via, total: Number(pay.total), gateway: gw, paymentId: providerPaymentId }, t);
    });
    const r = await store.get(pay.request_id);
    if (changed && r) {
      const amount = `₹${Number(pay.total).toLocaleString('en-IN')}${providerPaymentId ? ` (payment ${String(providerPaymentId).slice(0, 30)})` : ''}`;
      // Customer: in-app + receipt email (when SMTP is set). Staff: bell / app / push. Both once per payment (changed=true only once).
      await deps.notify?.(r.customer_id, 'PREMIUM_RECEIPT', { reference: r.ref, label: amount }, `${r.id}:paid:${pay.id}`, { kind: 'premium', id: r.id }).catch(() => undefined);
      await deps.notifyStaff?.('PREMIUM_PAID', { id: r.id, ref: r.ref, product: r.product, assignedTo: r.assigned_to ?? null, leadId: r.lead_id ?? null,
        detail: `${pay.purpose === 'INITIAL' ? 'Paid' : 'Top-up paid'} ₹${Number(pay.total).toLocaleString('en-IN')} via ${gw === 'razorpay' ? 'Razorpay' : 'Cashfree'}` }).catch(() => undefined);
      await deps.live?.(r.id).catch(() => undefined);
    }
    return r;
  };
  const confirmRazorpay = async (orderId: string, paymentId: string, signature: string) => {
    if (!verifyRazorpayPaymentSignature(deps.razorpay.cfg.secret, orderId, paymentId, signature)) bad('Payment could not be verified. If money was deducted it will be matched automatically.', 400, 'signature');
    const r = await markPaid(orderId, 'checkout', paymentId);
    if (!r) bad('Payment not found', 404, 'not_found');
    return r;
  };
  return { create, markPaid, confirmRazorpay };
}

// ---------------------------------------------------------------- customer realm
export function registerPortalPremium(api: FastifyInstance, deps: PremiumDeps, pay: ReturnType<typeof paymentsFor>, opts: { registration: () => boolean }) {
  const store = new PremiumStore(deps.db);
  const own = async (c: CustomerUser, id: string) => { const r = await store.get(id); if (!r || r.customer_id !== c.customerId) bad('Not found', 404, 'not_found'); return r; };
  const shared = (r: any) => !!r.shared_at && ['SUPPLIER_SHARED', 'CLOSED'].includes(r.status);
  const CUSTOMER_EVENTS: Record<string, string> = { CREATED: 'Request created', PAID: 'Payment received', IN_REVIEW: 'Our team is reviewing your request', FOUND_IN_LIBRARY: 'A matching supplier was found in our library',
    SOURCING: 'We are sourcing a new supplier for you', SOURCING_STARTED: 'We opened a sourcing request for your product', TOPUP_DUE: 'Top-up payment requested for new sourcing', TOPUP_PAID: 'Top-up received', TOPUP_WAIVED: 'Top-up waived', SUPPLIER_SHARED: 'Supplier details shared', CLOSED: 'Request closed', REFUNDED: 'Payment refunded', CANCELLED: 'Request cancelled' };
  const dto = async (r: any, full: boolean) => {
    const pays = await deps.db.all<any>('SELECT purpose, status, total, paid_at, created_at FROM premium_payments WHERE request_id = ? ORDER BY created_at', r.id);
    const base = {
      id: r.id, reference: r.ref, serviceType: r.service_type === 'SOURCE_PRODUCT' ? 'SOURCE_PRODUCT' : 'FIND_SUPPLIER', serviceTitle: SERVICE_META[r.service_type === 'SOURCE_PRODUCT' ? 'SOURCE_PRODUCT' : 'FIND_SUPPLIER'].title, product: r.product, category: r.category, urgency: r.urgency, status: r.status, statusLabel: customerStatusLabel(r.service_type === 'SOURCE_PRODUCT' ? 'SOURCE_PRODUCT' : 'FIND_SUPPLIER', r.status),
      price: r.price, topup: r.topup ?? null, createdAt: r.created_at, updatedAt: r.updated_at, billingMode: r.billing_mode === 'free' ? 'free' : 'paid',
      paid: r.billing_mode === 'free' || pays.some((p) => p.purpose === 'INITIAL' && p.status === 'PAID'),
      canPay: r.status === 'AWAITING_PAYMENT' && r.billing_mode !== 'free' && deps.gatewayEnabled(), canPayTopup: r.topup?.status === 'DUE' && r.billing_mode !== 'free' && deps.gatewayEnabled(),
      canCancel: r.status === 'AWAITING_PAYMENT' || (r.billing_mode === 'free' && r.status === 'IN_REVIEW'),
      result: shared(r) ? r.result : null, sharedAt: shared(r) ? r.shared_at : null,
      paymentStatus: r.billing_mode === 'free' ? 'FREE' : r.status === 'REFUNDED' ? 'REFUNDED' : pays.some((p) => p.purpose === 'INITIAL' && p.status === 'PAID') ? 'PAID' : r.status === 'CANCELLED' ? 'CANCELLED' : 'DUE',
      sourcingLeadId: r.lead_id ?? null,
    };
    if (!full) return base;
    return { ...base, description: r.description, specs: r.specs, targetPrice: r.target_price != null ? { amount: Number(r.target_price), currency: r.target_currency ?? 'INR' } : null,
      quantity: r.quantity, destination: r.destination, referenceUrl: r.reference_url ?? null, sourcingReference: r.lead_ref ?? null, contactEmail: r.contact_email, contactPhone: r.contact_phone, deadline: r.timeline,
      files: deps.uploads.list(psKey(r.id)).map((f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size })),
      payments: pays.map((p) => ({ purpose: p.purpose, status: p.status, total: Number(p.total), paidAt: p.paid_at, createdAt: p.created_at })),
      manufacturer: r.lead_id && deps.manufacturerOf ? await deps.manufacturerOf(r.lead_id).catch(() => null) : null,
      timeline: (await store.events(r.id)).filter((e) => CUSTOMER_EVENTS[e.kind]).map((e) => ({ at: e.at, kind: e.kind, text: CUSTOMER_EVENTS[e.kind] })) };
  };

  api.get('/api/portal/premium', async (req) => {
    const c = req.customer!;
    const rows = await deps.db.all<any>('SELECT * FROM premium_requests WHERE customer_id = ? ORDER BY created_at DESC LIMIT 200', c.customerId);
    const list = []; for (const r of rows) list.push(await dto(r, false));
    return { data: { info: await publicInfo(store, deps, { registration: opts.registration() }), requests: list, contact: { email: c.email, phone: c.phone } } };
  });
  api.post<{ Body: { category?: string; urgency?: string; serviceType?: string } }>('/api/portal/premium/quote', async (req) => {
    const service = parseService(req.body?.serviceType);
    if (service === 'FIND_SUPPLIER') bad('Find a supplier is no longer offered. Please use Source a product.', 410, 'retired');
    const billing = await store.billingOf(deps, service);
    const v = await store.fee(service);
    const u = (URGENCIES as readonly string[]).includes(String(req.body?.urgency)) ? (req.body!.urgency as Urgency) : 'STANDARD';
    if (billing.effective === 'free') {
      const p = freePrice(req.body?.category, u, v?.id ?? 0);
      return { data: { ...p, serviceType: service, topUpIfNewSourcing: { amount: 0, gst: 0, total: 0 } } };
    }
    if (!v?.enabled) bad('This service is coming soon', 503, 'disabled');
    const p = priceFor(v!, req.body?.category, u);
    return { data: { ...p, serviceType: service, topUpIfNewSourcing: service === 'FIND_SUPPLIER' ? topUpFor(p) : { amount: 0, gst: 0, total: 0 } } };
  });
  api.post('/api/portal/premium/requests', async (req, reply) => {
    const c = req.customer!;
    const b: Record<string, string> = {}; let files: Staged[] = [];
    if (req.isMultipart()) { const m = await deps.readMultipart(req, 5); if (m.err) return reply.code(m.err.status).send({ error: m.err.error, code: m.err.code }); Object.assign(b, m.fields); files = m.files; }
    else Object.assign(b, Object.fromEntries(Object.entries((req.body ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')])));
    try {
      const service = parseService(b.serviceType);
      if (service === 'FIND_SUPPLIER') bad('Find a supplier is no longer offered. Please use Source a product.', 410, 'retired');
      const billing = await store.billingOf(deps, service);
      const v = await store.fee(service);
      const product = clip(b.product, 300) || bad('Tell us the product you need', 400, 'product');
      const u: Urgency = b.urgency === 'EXPRESS' ? 'EXPRESS' : 'STANDARD';
      const free = billing.effective === 'free';
      if (!free && !v?.enabled) bad('This service is coming soon', 503, 'disabled');
      const price = free ? freePrice(b.category, u, v?.id ?? 0) : priceFor(v!, b.category, u);
      // Fee check (paid only): the client echoes the total it showed; a changed fee is refused so nobody pays an unseen price.
      if (!free && b.expectedTotal !== undefined && b.expectedTotal !== '' && Math.abs(Number(b.expectedTotal) - price.total) > 0.009) bad('The fee changed. Please review the new fee.', 409, 'fee_changed');
      const target = b.targetPrice ? money(b.targetPrice) : null;
      const referenceUrl = clip(b.referenceUrl, 500) || null;
      if (referenceUrl && !/^https?:\/\/[^\s]+$/i.test(referenceUrl)) bad('Reference link must start with http:// or https://', 400, 'url');
      // Contact = the account's own email and mobile (no extra verification for existing customers).
      const email = clip(b.email, 160) || c.email; const phone = c.phone;
      if (!email || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(email)) bad('Add an email address so we can reach you', 400, 'email');
      const day = `ps:day:${c.id}:${new Date().toISOString().slice(0, 10)}`;
      const n = Number((await deps.db.get<{ n: number }>("SELECT count(*)::int AS n FROM premium_requests WHERE customer_user_id = ? AND created_at > now() - interval '1 day'", c.id))?.n ?? 0);
      if (n >= 10) bad('Too many requests today. Please contact Source Easy.', 429, day);
      const id = randomUUID();
      let ref = '';
      for (let i = 0; i < 5; i++) {
        try {
          ref = await store.nextRef();
          await deps.db.run(`INSERT INTO premium_requests (id, ref, customer_id, customer_user_id, product, description, category, specs, target_price, target_currency, quantity, destination, timeline, urgency, contact_email, contact_phone, status, fee_version_id, price, billing_mode, service_type, reference_url)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, ref, c.customerId, c.id, product, clip(b.description, 3000) || null, price.category, clip(b.specs, 3000) || null, target, target != null ? (['INR', 'USD', 'CNY'].includes(b.targetCurrency) ? b.targetCurrency : 'INR') : null,
            clip(b.quantity, 80) || null, clip(b.destination, 200) || null, clip(b.timeline, 120) || null, u, email, phone, free ? 'IN_REVIEW' : 'AWAITING_PAYMENT', v?.id ?? null, JSON.stringify(price), free ? 'free' : 'paid', service, referenceUrl);
          break;
        } catch (e: any) { if (!/unique|duplicate/i.test(String(e?.message)) || i === 4) throw e; }
      }
      if (files.length) { const list = deps.uploads.commit(psKey(id), files); files = []; await deps.mediaSync?.(psKey(id), list); }
      await store.event(id, 'CREATED', { kind: 'CUSTOMER', id: c.id }, { total: price.total, version: v?.id ?? null, billingMode: free ? 'free' : 'paid', serviceType: service });
      if (free) {
        await deps.notify?.(c.customerId, 'PREMIUM_RECEIVED', { reference: ref, label: ref }, `${id}:received`, { kind: 'premium', id }).catch(() => undefined);
        await deps.notifyStaff?.('PREMIUM_NEW', { id, ref, product, assignedTo: null, leadId: null, detail: 'New Source a product request (free)' }).catch(() => undefined);
      }
      return reply.code(201).send({ data: await dto(await store.get(id), true) });
    } finally { if (files.length) deps.uploads.discard(files); }
  });
  api.get<{ Params: { id: string } }>('/api/portal/premium/requests/:id', async (req) => ({ data: await dto(await own(req.customer!, req.params.id), true) }));
  api.get<{ Params: { id: string; fid: string } }>('/api/portal/premium/requests/:id/files/:fid', async (req, reply) => {
    const r = await own(req.customer!, req.params.id); const f = deps.uploads.file(psKey(r.id), req.params.fid); if (!f) bad('Not found', 404);
    return reply.header('content-type', f!.meta.mime).header('content-disposition', `inline; filename="${f!.meta.name.replace(/[^\w.\- ]/g, '_')}"`).header('cache-control', 'private, no-store').send(createReadStream(f!.path));
  });
  api.post<{ Params: { id: string }; Body: { purpose?: string } }>('/api/portal/premium/requests/:id/pay', async (req) => {
    const c = req.customer!; const r = await own(c, req.params.id);
    const purpose = req.body?.purpose === 'TOPUP' ? 'TOPUP' : 'INITIAL';
    if (r.billing_mode === 'free') bad('This request is free and does not need payment', 409, 'free');
    if (purpose === 'INITIAL' && r.status !== 'AWAITING_PAYMENT') bad('This request is already paid', 409, 'paid');
    if (purpose === 'TOPUP' && r.topup?.status !== 'DUE') bad('No top-up is due', 409, 'no_topup');
    if (!deps.gatewayEnabled()) bad('Online payment is coming soon', 503, 'disabled');
    const p = await pay.create(r, purpose, { customerId: c.customerId, phone: c.phone, email: r.contact_email ?? c.email, name: c.name });
    const gw = p.gateway === 'cashfree' ? 'cashfree' : 'razorpay';
    if (gw === 'razorpay') {
      return { data: {
        gateway: 'razorpay' as const, order_id: p.order_id, orderId: p.order_id, keyId: deps.razorpay.cfg.keyId, amount: Math.round(Number(p.total) * 100),
        currency: 'INR', mode: deps.razorpay.cfg.env, total: Number(p.total), name: 'Source Easy',
        description: `Source a product — ₹${Number(p.total).toLocaleString('en-IN')}`, paymentSessionId: null,
      } };
    }
    return { data: { gateway: 'cashfree' as const, orderId: p.order_id, paymentSessionId: p.payment_session_id, mode: deps.cashfree.cfg.env, total: Number(p.total), currency: 'INR' } };
  });
  api.post<{ Params: { id: string }; Body: { razorpay_order_id?: string; razorpay_payment_id?: string; razorpay_signature?: string } }>('/api/portal/premium/requests/:id/confirm-payment', async (req) => {
    const c = req.customer!; const r = await own(c, req.params.id);
    const orderId = clip(req.body?.razorpay_order_id, 60), paymentId = clip(req.body?.razorpay_payment_id, 60), signature = clip(req.body?.razorpay_signature, 200);
    if (!orderId || !paymentId || !signature) bad('Payment details are incomplete', 400, 'signature');
    const payRow = await deps.db.get<any>('SELECT * FROM premium_payments WHERE order_id = ? AND request_id = ?', orderId, r.id);
    if (!payRow) bad('Payment not found', 404, 'not_found');
    await pay.confirmRazorpay(orderId, paymentId, signature);
    const after = await deps.db.get<any>('SELECT status FROM premium_payments WHERE id = ?', payRow.id);
    return { data: { paymentStatus: after.status, request: await dto(await store.get(r.id), true) } };
  });
  /** The customer is back from checkout: re-check with the gateway (never trusts the browser). */
  api.post<{ Params: { orderId: string } }>('/api/portal/premium/payments/:orderId/verify', async (req) => {
    const c = req.customer!;
    const p = await deps.db.get<any>('SELECT p.*, r.customer_id FROM premium_payments p JOIN premium_requests r ON r.id = p.request_id WHERE p.order_id = ?', clip(req.params.orderId, 60));
    if (!p || p.customer_id !== c.customerId) bad('Not found', 404, 'not_found');
    const r = await pay.markPaid(p.order_id, 'return');
    const after = await deps.db.get<any>('SELECT status FROM premium_payments WHERE id = ?', p.id);
    return { data: { paymentStatus: after.status, request: await dto(r, true) } };
  });
  api.post<{ Params: { id: string } }>('/api/portal/premium/requests/:id/cancel', async (req) => {
    const c = req.customer!; const r = await own(c, req.params.id);
    const cancellable = r.status === 'AWAITING_PAYMENT' || (r.billing_mode === 'free' && r.status === 'IN_REVIEW');
    if (!cancellable) bad('This request cannot be cancelled here. Please contact Source Easy.', 409, 'paid');
    const n = await deps.db.run("UPDATE premium_requests SET status = 'CANCELLED', updated_at = now() WHERE id = ? AND status = ?", r.id, r.status);
    if (!n) bad('This request cannot be cancelled here. Please contact Source Easy.', 409, 'paid');
    await store.event(r.id, 'CANCELLED', { kind: 'CUSTOMER', id: c.id });
    return { data: await dto(await store.get(r.id), true) };
  });
}

// ---------------------------------------------------------------- staff realm
export function registerStaffPremium(api: FastifyInstance, deps: PremiumDeps, pay: ReturnType<typeof paymentsFor>, nameOf: (id: string | null) => string | null) {
  const store = new PremiumStore(deps.db);
  const who = (u: User) => viewerOf(deps.perms, u) ?? bad('You do not have permission for premium sourcing', 403, 'forbidden');
  const manage = (u: User) => { const v = who(u); if (!v.canManage) bad('Only admins of premium sourcing can do this', 403, 'forbidden'); return v; };
  const rowOf = async (id: string) => (await store.get(id)) ?? bad('Not found', 404, 'not_found');
  const dto = async (r: any, v: Viewer, full: boolean) => {
    const cust = v.seeCustomer ? await deps.db.get<any>('SELECT name, company FROM customers WHERE id = ?', r.customer_id) : null;
    const result = r.result ? (v.seeSupplier ? r.result : { source: r.result.source, hidden: true }) : null;
    const base = {
      id: r.id, reference: r.ref, serviceType: r.service_type === 'SOURCE_PRODUCT' ? 'SOURCE_PRODUCT' : 'FIND_SUPPLIER', serviceTitle: SERVICE_META[r.service_type === 'SOURCE_PRODUCT' ? 'SOURCE_PRODUCT' : 'FIND_SUPPLIER'].title, product: r.product, category: r.category, urgency: r.urgency, status: r.status, outcome: r.outcome, price: r.price, topup: r.topup ?? null,
      billingMode: r.billing_mode === 'free' ? 'free' : 'paid',
      createdAt: r.created_at, updatedAt: r.updated_at, sharedAt: r.shared_at, assignedTo: r.assigned_to, assignedToName: nameOf(r.assigned_to), hasResult: !!r.result, leadId: r.lead_id ?? null, leadRef: r.lead_ref ?? null,
      customer: v.seeCustomer ? { id: r.customer_id, name: cust?.name ?? null, company: cust?.company ?? null, email: r.contact_email, phone: r.contact_phone }
        : { id: null, name: 'Customer (hidden)', company: null, email: maskEmail(r.contact_email), phone: maskPhone(r.contact_phone), masked: true },
      result,
    };
    if (!full) return base;
    const pays = await deps.db.all<any>('SELECT purpose, status, total, order_id, cf_payment_id, paid_at, created_at, refund, gateway FROM premium_payments WHERE request_id = ? ORDER BY created_at', r.id);
    return { ...base, description: r.description, specs: r.specs, targetPrice: r.target_price != null ? { amount: Number(r.target_price), currency: r.target_currency } : null,
      quantity: r.quantity, destination: r.destination, referenceUrl: r.reference_url ?? null, deadline: r.timeline,
      files: deps.uploads.list(psKey(r.id)).map((f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size })),
      payments: v.seeCustomer ? pays.map((p) => ({ purpose: p.purpose, status: p.status, total: Number(p.total), orderId: p.order_id, paymentId: p.cf_payment_id, paidAt: p.paid_at, createdAt: p.created_at, refund: p.refund })) : pays.map((p) => ({ purpose: p.purpose, status: p.status })),
      events: (await store.events(r.id)).map((e) => ({ at: e.at, kind: e.kind, by: e.actor_kind === 'STAFF' ? nameOf(e.actor_id) : e.actor_kind === 'CUSTOMER' ? (v.seeCustomer ? 'Customer' : 'Customer') : 'System' })),
      viewer: v };
  };
  const done = async (u: User, id: string) => { await deps.live?.(id).catch(() => undefined); return { data: await dto(await rowOf(id), who(u), true) }; };

  api.get<{ Querystring: { status?: string; serviceType?: string } }>('/api/premium-sourcing', async (req) => {
    const v = who(req.user!);
    const st = (STATUSES as readonly string[]).includes(String(req.query.status)) ? String(req.query.status) : null;
    const svc = (SERVICE_TYPES as readonly string[]).includes(String(req.query.serviceType)) ? String(req.query.serviceType) : null;
    const where = [st ? 'status = ?' : "status <> 'AWAITING_PAYMENT' AND status <> 'CANCELLED'", svc ? 'service_type = ?' : null].filter(Boolean).join(' AND ');
    const args = [...(st ? [st] : []), ...(svc ? [svc] : [])];
    const rows = await deps.db.all<any>(`SELECT * FROM premium_requests WHERE ${where} ORDER BY created_at DESC LIMIT 500`, ...args);
    const data = []; for (const r of rows) data.push(await dto(r, v, false));
    const counts = Object.fromEntries((await deps.db.all<any>('SELECT status, count(*)::int AS n FROM premium_requests GROUP BY status')).map((x) => [x.status, Number(x.n)]));
    const serviceCounts = Object.fromEntries((await deps.db.all<any>("SELECT service_type, count(*)::int AS n FROM premium_requests WHERE status <> 'AWAITING_PAYMENT' AND status <> 'CANCELLED' GROUP BY service_type")).map((x) => [x.service_type, Number(x.n)]));
    const billing = await store.billingOf(deps, 'FIND_SUPPLIER');
    const sourceBilling = await store.billingOf(deps, 'SOURCE_PRODUCT');
    return { data, counts, serviceCounts, viewer: v, paymentConfigured: deps.gatewayEnabled(), billing, services: { FIND_SUPPLIER: billing, SOURCE_PRODUCT: sourceBilling } };
  });
  api.get<{ Params: { id: string } }>('/api/premium-sourcing/requests/:id', async (req) => ({ data: await dto(await rowOf(req.params.id), who(req.user!), true) }));
  api.get<{ Params: { id: string; fid: string } }>('/api/premium-sourcing/requests/:id/files/:fid', async (req, reply) => {
    who(req.user!); const r = await rowOf(req.params.id); const f = deps.uploads.file(psKey(r.id), req.params.fid); if (!f) bad('Not found', 404);
    return reply.header('content-type', f!.meta.mime).header('content-disposition', `inline; filename="${f!.meta.name.replace(/[^\w.\- ]/g, '_')}"`).header('cache-control', 'private, no-store').send(createReadStream(f!.path));
  });

  api.post<{ Params: { id: string }; Body: { status?: string; note?: string } }>('/api/premium-sourcing/requests/:id/status', async (req) => {
    const u = req.user!; who(u); const r = await rowOf(req.params.id);
    const to = String(req.body?.status ?? '') as Status;
    const service = (r.service_type === 'SOURCE_PRODUCT' ? 'SOURCE_PRODUCT' : 'FIND_SUPPLIER') as ServiceType;
    if (!nextOf(service, r.status).includes(to)) bad(`Cannot move from ${r.status} to ${to}`, 409, 'transition');
    const set: Record<string, unknown> = { status: to };
    if (to === 'FOUND_IN_LIBRARY') { set.outcome = 'LIBRARY'; if (r.topup?.status === 'DUE') set.topup = null; }
    if (to === 'SOURCING') {
      set.outcome = 'SOURCING';
      if (service === 'FIND_SUPPLIER' && r.billing_mode !== 'free') {
        const t = topUpFor(r.price);
        if (t.total > 0 && !r.topup) set.topup = JSON.stringify({ ...t, status: 'DUE' });
      }
    }
    if (!r.assigned_to) set.assigned_to = u.id;
    const cols = Object.keys(set);
    await deps.db.run(`UPDATE premium_requests SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = now() WHERE id = ? AND status = ?`, ...cols.map((c) => set[c]), r.id, r.status);
    await store.event(r.id, to, { kind: 'STAFF', id: u.id }, { note: clip(req.body?.note, 500) || undefined });
    if (set.topup) {
      await store.event(r.id, 'TOPUP_DUE', { kind: 'SYSTEM', id: null }, { total: topUpFor(r.price).total });
      await deps.notify?.(r.customer_id, 'PREMIUM_TOPUP_DUE', { reference: r.ref, label: r.ref }, `${r.id}:topup`, { kind: 'premium', id: r.id }).catch(() => undefined);
    }
    return done(u, r.id);
  });
  api.post<{ Params: { id: string } }>('/api/premium-sourcing/requests/:id/topup/waive', async (req) => {
    const u = req.user!; manage(u); const r = await rowOf(req.params.id);
    if (r.topup?.status !== 'DUE') bad('No top-up is due', 409, 'no_topup');
    await deps.db.run("UPDATE premium_requests SET topup = jsonb_set(topup, '{status}', '\"WAIVED\"'), updated_at = now() WHERE id = ?", r.id);
    await store.event(r.id, 'TOPUP_WAIVED', { kind: 'STAFF', id: u.id });
    return done(u, r.id);
  });
  /** Supplier picker from the library (supplier identity: China, Marketplace, super admin only). */
  api.get<{ Querystring: { q?: string } }>('/api/premium-sourcing/suppliers', async (req) => {
    const v = who(req.user!); if (!v.seeSupplier) bad('Supplier details are not visible to your role', 403, 'forbidden');
    const q = clip(req.query.q, 80);
    const rows = await deps.db.all<any>(`SELECT id, name, contact, phone, wechat, city FROM suppliers ${q ? 'WHERE lower(name) LIKE ? OR lower(coalesce(city,\'\')) LIKE ?' : ''} ORDER BY lower(name) LIMIT 30`, ...(q ? [`%${q.toLowerCase()}%`, `%${q.toLowerCase()}%`] : []));
    return { data: rows };
  });
  api.put<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/premium-sourcing/requests/:id/result', async (req) => {
    const u = req.user!; const v = who(u); if (!v.canEditResult) bad('Your role cannot see or edit supplier details', 403, 'forbidden');
    const r = await rowOf(req.params.id);
    if (r.service_type === 'SOURCE_PRODUCT') bad('Source a product requests use the normal sourcing pipeline, not a shared supplier result', 409, 'service');
    if (['AWAITING_PAYMENT', 'CANCELLED', 'REFUNDED', 'CLOSED'].includes(r.status)) bad('This request is not open', 409, 'closed');
    const b = req.body ?? {};
    let result: SupplierResult;
    if (b.supplierId) {
      const s = await deps.db.get<any>('SELECT * FROM suppliers WHERE id = ?', clip(b.supplierId, 80)) ?? bad('Supplier not found in the library', 400, 'supplier');
      const extra = cleanResult({ ...b, name: b.name || s.name });
      result = { ...extra, source: 'LIBRARY', supplierId: s.id, name: s.name, contact: extra.contact ?? s.contact, phone: extra.phone ?? s.phone, wechat: extra.wechat ?? s.wechat, city: extra.city ?? s.city };
    } else {
      const x = cleanResult(b); let supplierId: string | null = null;
      if (b.saveToLibrary === true || b.saveToLibrary === 'true') { supplierId = randomUUID(); await deps.db.run('INSERT INTO suppliers (id, name, contact, phone, wechat, city, notes, created_by) VALUES (?,?,?,?,?,?,?,?)', supplierId, x.name, x.contact, x.phone, x.wechat, x.city, x.notes, u.id); }
      result = { ...x, source: 'NEW', supplierId };
    }
    await deps.db.run('UPDATE premium_requests SET result = ?, updated_at = now() WHERE id = ?', JSON.stringify(result), r.id);
    await store.event(r.id, 'RESULT_SAVED', { kind: 'STAFF', id: u.id }, { source: result.source });
    return done(u, r.id);
  });
  api.post<{ Params: { id: string } }>('/api/premium-sourcing/requests/:id/share', async (req) => {
    const u = req.user!; const v = who(u); if (!v.canShare) bad('Your role cannot share results with customers', 403, 'forbidden');
    const r = await rowOf(req.params.id);
    if (r.service_type === 'SOURCE_PRODUCT') bad('Source a product requests do not share supplier details with the customer', 409, 'service');
    if (!['FOUND_IN_LIBRARY', 'SOURCING'].includes(r.status)) bad('Mark the request "Found in library" or "Sourcing" first', 409, 'transition');
    if (!r.result) bad('Add the supplier details first', 409, 'no_result');
    if (r.topup?.status === 'DUE') bad('The customer has not paid the new-sourcing top-up yet', 409, 'topup_due');
    const n = await deps.db.run("UPDATE premium_requests SET status = 'SUPPLIER_SHARED', shared_at = now(), shared_by = ?, updated_at = now() WHERE id = ? AND status = ?", u.id, r.id, r.status);
    if (n) {
      await store.event(r.id, 'SUPPLIER_SHARED', { kind: 'STAFF', id: u.id });
      await deps.notify?.(r.customer_id, 'PREMIUM_SUPPLIER_SHARED', { reference: r.ref, label: r.ref }, `${r.id}:shared`, { kind: 'premium', id: r.id }).catch(() => undefined);
    }
    return done(u, r.id);
  });
  api.post<{ Params: { id: string } }>('/api/premium-sourcing/requests/:id/close', async (req) => {
    const u = req.user!; who(u); const r = await rowOf(req.params.id);
    const closable = r.service_type === 'SOURCE_PRODUCT' ? ['IN_REVIEW', 'SOURCING'].includes(r.status) : r.status === 'SUPPLIER_SHARED';
    if (!closable) bad(r.service_type === 'SOURCE_PRODUCT' ? 'This request cannot be closed yet' : 'Share the supplier before closing', 409, 'transition');
    await deps.db.run("UPDATE premium_requests SET status = 'CLOSED', closed_at = now(), updated_at = now() WHERE id = ?", r.id);
    await store.event(r.id, 'CLOSED', { kind: 'STAFF', id: u.id });
    return done(u, r.id);
  });
  /** Refund: "manual" marks it refunded (money returned outside the gateway); "cashfree" calls the refund API. */
  api.post<{ Params: { id: string }; Body: { mode?: string; note?: string; confirm?: boolean } }>('/api/premium-sourcing/requests/:id/refund', async (req) => {
    const u = req.user!; manage(u); const r = await rowOf(req.params.id);
    if (req.body?.confirm !== true) bad('Please confirm the refund', 400, 'confirm');
    if (['AWAITING_PAYMENT', 'CANCELLED', 'REFUNDED'].includes(r.status)) bad('Nothing to refund', 409, 'not_paid');
    const note = clip(req.body?.note, 200) || 'Premium sourcing refund';
    const paid = await deps.db.all<any>("SELECT * FROM premium_payments WHERE request_id = ? AND status = 'PAID'", r.id);
    if (!paid.length) bad('Nothing to refund', 409, 'not_paid');
    for (const p of paid) {
      let refund: Record<string, unknown> = { mode: 'manual', note, by: u.id, at: new Date().toISOString() };
      if (req.body?.mode === 'cashfree') {
        const x = await deps.cashfree.refund(p.order_id, `RF-${p.order_id}`.slice(0, 40), Number(p.total), note);
        refund = { ...refund, mode: 'cashfree', refundId: x.refund_id, cfRefundId: String(x.cf_refund_id ?? ''), status: x.refund_status };
      }
      await deps.db.run("UPDATE premium_payments SET status = 'REFUNDED', refund = ?, updated_at = now() WHERE id = ?", JSON.stringify(refund), p.id);
    }
    await deps.db.run("UPDATE premium_requests SET status = 'REFUNDED', closed_at = now(), updated_at = now() WHERE id = ?", r.id);
    await store.event(r.id, 'REFUNDED', { kind: 'STAFF', id: u.id }, { mode: req.body?.mode === 'cashfree' ? 'cashfree' : 'manual' });
    return done(u, r.id);
  });
  api.post<{ Params: { id: string } }>('/api/premium-sourcing/requests/:id/recheck-payment', async (req) => {
    const u = req.user!; who(u); const r = await rowOf(req.params.id);
    for (const p of await deps.db.all<any>("SELECT order_id FROM premium_payments WHERE request_id = ? AND status = 'CREATED'", r.id)) await pay.markPaid(p.order_id, 'staff-recheck');
    return done(u, r.id);
  });

  api.post<{ Params: { id: string } }>('/api/premium-sourcing/requests/:id/start-sourcing', async (req) => {
    const u = req.user!; who(u);
    const r = await rowOf(req.params.id);
    if (r.service_type !== 'SOURCE_PRODUCT') bad('Only Source a product requests can be opened as a sourcing request', 409, 'service');
    if (['AWAITING_PAYMENT', 'CANCELLED', 'REFUNDED'].includes(r.status)) bad('This request is not ready to start sourcing', 409, 'transition');
    if (r.lead_id) return done(u, r.id);
    const start = deps.startSourcingLead; if (!start) return bad('Sourcing hand-off is not available', 503, 'disabled');
    const out = await start({
      customerId: r.customer_id, customerUserId: r.customer_user_id, product: r.product, quantity: r.quantity,
      targetPrice: r.target_price != null ? Number(r.target_price) : null, targetCurrency: r.target_currency,
      destination: r.destination, description: r.description, specs: r.specs, referenceUrl: r.reference_url,
      premiumId: r.id, reference: r.ref,
    });
    const setStatus = r.status === 'IN_REVIEW' || r.status === 'PAID' ? ", status = 'SOURCING', outcome = 'SOURCING'" : '';
    await deps.db.run(`UPDATE premium_requests SET lead_id = ?, lead_ref = ?${setStatus}, updated_at = now() WHERE id = ? AND lead_id IS NULL`, out.leadId, out.leadRef, r.id);
    await store.event(r.id, 'SOURCING_STARTED', { kind: 'STAFF', id: u.id }, { leadRef: out.leadRef });
    await deps.notify?.(r.customer_id, 'PREMIUM_SOURCING', { reference: r.ref, label: out.leadRef }, `${r.id}:sourcing`, { kind: 'premium', id: r.id }).catch(() => undefined);
    if (setStatus) await store.event(r.id, 'SOURCING', { kind: 'STAFF', id: u.id }, { leadRef: out.leadRef });
    return done(u, r.id);
  });

  // ---- settings (versioned) ----
  const billingDto = async (service: ServiceType) => {
    const billing = await store.billingOf(deps, service);
    const meta = await store.billingMeta(service);
    return { serviceType: service, title: SERVICE_META[service].title, ...billing, promoText: meta?.promo_text ?? null, updatedBy: nameOf(meta?.updated_by ?? null), updatedAt: meta?.updated_at ?? null };
  };
  const serviceSettings = async (service: ServiceType) => {
    const history = await store.feeHistory(service);
    return { billing: await billingDto(service), data: history[0] ?? null, history: history.map((h) => ({ ...h, createdByName: nameOf(h.createdBy) })) };
  };
  api.get('/api/premium-sourcing/settings', async (req) => {
    manage(req.user!);
    const find = await serviceSettings('FIND_SUPPLIER');
    const source = await serviceSettings('SOURCE_PRODUCT');
    return {
      data: source.data, history: source.history,
      payment: {
        active: deps.activeGateway(), configured: deps.gatewayEnabled(),
        mode: deps.activeGateway() === 'razorpay' ? (deps.razorpay.cfg.env === 'live' ? 'production' : 'sandbox') : deps.cashfree.cfg.env,
        webhookUrl: deps.activeGateway() === 'razorpay' ? deps.razorpay.cfg.notifyUrl : deps.cashfree.cfg.notifyUrl,
        razorpay: { configured: deps.razorpay.enabled, mode: deps.razorpay.cfg.env, webhookUrl: deps.razorpay.cfg.notifyUrl },
        cashfree: { configured: deps.cashfree.enabled, mode: deps.cashfree.cfg.env, webhookUrl: deps.cashfree.cfg.notifyUrl },
      },
      billing: source.billing,
      services: { FIND_SUPPLIER: find, SOURCE_PRODUCT: source },
    };
  });
  api.put<{ Body: Record<string, unknown> }>('/api/premium-sourcing/settings', async (req) => {
    const u = req.user!; manage(u);
    const service = parseService((req.body ?? {}).serviceType);
    const v = await store.saveFee(cleanFeeInput(req.body ?? {}), u.id, service);
    deps.log?.info({ by: u.id, version: v.id, enabled: v.enabled, serviceType: service }, 'premium sourcing fee saved');
    return { data: v, billing: await store.billingOf(deps, service), serviceType: service };
  });
  api.put<{ Body: { billingMode?: string; serviceType?: string; promoText?: string | null } }>('/api/premium-sourcing/billing', async (req) => {
    const u = req.user!;
    if (u.role !== 'SUPER_ADMIN') bad('Only the super admin can switch Free and Paid mode', 403, 'forbidden');
    const service = parseService(req.body?.serviceType);
    const mode: BillingMode = req.body?.billingMode === 'paid' ? 'paid' : req.body?.billingMode === 'free' ? 'free' : bad('Choose Free or Paid', 400, 'billingMode');
    await store.saveBilling(mode, u.id, service, req.body?.promoText);
    deps.log?.info({ by: u.id, billingMode: mode, serviceType: service }, 'premium sourcing billing mode saved');
    return { data: await billingDto(service) };
  });

  // ---- banners ----
  const signed = (id: string, fid: string, kind: 'desktop' | 'mobile') => { const exp = Math.floor(Date.now() / 1000) + 3600; return `/api/public/premium/banners/${id}/image?${kind === 'mobile' ? 'kind=mobile&' : ''}v=${fid}&e=${exp}&s=${bannerSig(deps.secret, id, fid, exp)}`; };
  const bdto = (b: any) => ({ id: b.id, title: b.title, link: b.link, startsAt: b.starts_at, endsAt: b.ends_at, sort: b.sort, active: !!b.active, createdAt: b.created_at,
    imageUrl: signed(b.id, b.image_file_id, 'desktop'), mobileUrl: b.mobile_file_id ? signed(b.id, b.mobile_file_id, 'mobile') : null });
  const date = (v: unknown) => { const s = clip(v, 40); if (!s) return null; const t = Date.parse(s); return Number.isFinite(t) ? new Date(t).toISOString() : bad('Dates must be valid', 400, 'date'); };
  const link = (v: unknown) => { const s = clip(v, 300); if (!s) return null; if (!/^(https:\/\/|\/)/.test(s)) bad('Link must start with https:// or /', 400, 'link'); return s; };
  api.get('/api/premium-sourcing/banners', async (req) => { manage(req.user!); return { data: (await deps.db.all<any>('SELECT * FROM premium_banners ORDER BY sort, created_at DESC')).map(bdto) }; });
  api.post('/api/premium-sourcing/banners', async (req, reply) => {
    const u = req.user!; manage(u);
    if (!req.isMultipart()) bad('Upload the banner as multipart/form-data');
    const m = await deps.readMultipart(req, 2); if (m.err) return reply.code(m.err.status).send({ error: m.err.error, code: m.err.code });
    try {
      const imgs = m.files.filter((f) => f.mime.startsWith('image/'));
      if (!imgs.length) bad('Attach a banner image (JPG, PNG or WebP)', 400, 'image');
      const desk = await processBanner(imgs[0].path, 1600, 400), mob = imgs[1] ? await processBanner(imgs[1].path, 800, 400) : null;
      const id = randomUUID(), key = pbKey(id);
      const saved = deps.uploads.save(key, [{ name: 'banner.webp', mime: 'image/webp', data: desk }, ...(mob ? [{ name: 'banner-mobile.webp', mime: 'image/webp', data: mob }] : [])]);
      const minSort = (await deps.db.get<{ n: number | null }>('SELECT min(sort)::int AS n FROM premium_banners'))?.n;
      await deps.db.run('INSERT INTO premium_banners (id, title, image_file_id, mobile_file_id, link, starts_at, ends_at, sort, active, created_by) VALUES (?,?,?,?,?,?,?,?,?,?)',
        id, clip(m.fields.title, 120), saved.find((a) => a.name === 'banner.webp')!.id, mob ? saved.find((a) => a.name === 'banner-mobile.webp')?.id ?? null : null,
        link(m.fields.link), date(m.fields.startsAt), date(m.fields.endsAt), minSort == null ? 0 : minSort - 1, m.fields.active !== 'false', u.id);
      await deps.mediaSync?.(key, deps.uploads.list(key));
      return reply.code(201).send({ data: bdto(await deps.db.get('SELECT * FROM premium_banners WHERE id = ?', id)) });
    } finally { deps.uploads.discard(m.files); }
  });
  api.patch<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/premium-sourcing/banners/:id', async (req) => {
    const u = req.user!; manage(u);
    const b = await deps.db.get<any>('SELECT * FROM premium_banners WHERE id = ?', req.params.id) ?? bad('Banner not found', 404);
    const x = req.body ?? {}, set: Record<string, unknown> = {};
    if (x.title !== undefined) set.title = clip(x.title, 120);
    if (x.link !== undefined) set.link = link(x.link);
    if (x.startsAt !== undefined) set.starts_at = date(x.startsAt);
    if (x.endsAt !== undefined) set.ends_at = date(x.endsAt);
    if (x.active !== undefined) set.active = x.active === true || x.active === 'true';
    if (x.sort !== undefined && Number.isFinite(Number(x.sort))) set.sort = Math.trunc(Number(x.sort));
    const cols = Object.keys(set);
    if (cols.length) await deps.db.run(`UPDATE premium_banners SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = now() WHERE id = ?`, ...cols.map((c) => set[c]), b.id);
    return { data: bdto(await deps.db.get('SELECT * FROM premium_banners WHERE id = ?', b.id)) };
  });
  api.delete<{ Params: { id: string }; Querystring: { confirm?: string } }>('/api/premium-sourcing/banners/:id', async (req, reply) => {
    const u = req.user!; manage(u);
    if (req.query.confirm !== '1') bad('Please confirm: deleting a banner is permanent', 400, 'confirm');
    const b = await deps.db.get<any>('SELECT * FROM premium_banners WHERE id = ?', req.params.id) ?? bad('Banner not found', 404);
    await deps.db.run('DELETE FROM premium_banners WHERE id = ?', b.id); deps.uploads.removeAll(pbKey(b.id)); await deps.mediaSync?.(pbKey(b.id), []);
    return reply.code(204).send();
  });
}
