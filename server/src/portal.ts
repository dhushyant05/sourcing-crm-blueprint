/**
 * Customer portal: a login realm completely separate from staff `users`.
 * - `customer_users`: one login per customer (customers.id), phone + password, phone unique across all portal logins.
 * - `portal_login_requests`: raised from the public enquiry form; India admins / super admin approve (manual provisioning).
 * - `portal_audit`: every provisioning action, password change and sign-in.
 * Portal tokens are signed with a key derived from the staff secret, with their own audience, so a portal token never
 * verifies on staff routes and a staff token never verifies on portal routes.
 */
import bcrypt from 'bcryptjs';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { Db } from './db.js';
import { phoneKey } from './customers.js';

export interface CustomerUser {
  id: string; customerId: string; phone: string; phoneKey: string; name: string; email: string | null; active: boolean;
  mustChangePassword: boolean; tokenVersion: number; session?: 'web' | 'app'; lastLoginAt: string | null; issuedBy: string | null; createdAt: string; updatedAt: string;
}
export interface LoginRequest {
  id: string; leadId: string | null; name: string; phone: string; email: string | null; company: string | null; status: 'PENDING' | 'APPROVED' | 'REJECTED';
  reason: string | null; customerId: string | null; decidedBy: string | null; decidedAt: string | null; createdAt: string;
  source: 'ENQUIRY' | 'REGISTER'; city: string | null; gst: string | null; note: string | null; noteBy: string | null; noteAt: string | null;
}
export class PortalError extends Error { constructor(msg: string, public status = 400, public code?: string) { super(msg); } }

const cu = (r: any): CustomerUser => ({ id: r.id, customerId: r.customer_id, phone: r.phone, phoneKey: r.phone_key, name: r.name, email: r.email, active: !!r.active,
  mustChangePassword: !!r.must_change_password, tokenVersion: Number(r.token_version ?? 0), lastLoginAt: r.last_login_at ?? null, issuedBy: r.issued_by ?? null,
  createdAt: r.created_at, updatedAt: r.updated_at });
const lr = (r: any): LoginRequest => ({ id: r.id, leadId: r.lead_id, name: r.name, phone: r.phone, email: r.email, company: r.company, status: r.status, reason: r.reason,
  customerId: r.customer_id, decidedBy: r.decided_by, decidedAt: r.decided_at, createdAt: r.created_at,
  source: r.source === 'REGISTER' ? 'REGISTER' : 'ENQUIRY', city: r.city ?? null, gst: r.gst ?? null, note: r.note ?? null, noteBy: r.note_by ?? null, noteAt: r.note_at ?? null });
const DUMMY = bcrypt.hashSync('not-a-real-portal-password', 10);
export const PORTAL_MIN_PASSWORD = 8;
/** Readable temporary password (no 0/O/1/l), shown once to the issuing staff member. */
export const tempPassword = () => { const a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'; const b = randomBytes(12); return Array.from(b, (x) => a[x % a.length]).join(''); };

export class PortalStore {
  readonly key: string;
  constructor(private db: Db, staffSecret: string, private ttl = '12h', private appTtl = process.env.PORTAL_APP_TTL || '180d') {
    this.key = createHmac('sha256', staffSecret).update('source-easy-customer-portal-v1').digest('base64url');
  }
  // ---- tokens ----
  /**
   * `web` sessions last PORTAL_TTL (12h). `app` sessions (customer Android app) last PORTAL_APP_TTL (default 180 days) and
   * are renewed silently by the app, so customers stay signed in after their first login. Both die immediately on
   * sign-out, password change/reset or a disabled login (token_version).
   */
  sign(u: CustomerUser, kind: 'web' | 'app' = 'web') { return jwt.sign({ sub: u.id, cid: u.customerId, v: u.tokenVersion, ...(kind === 'app' ? { k: 'app' } : {}) }, this.key, { expiresIn: (kind === 'app' ? this.appTtl : this.ttl) as any, audience: 'portal', issuer: 'source-easy' }); }
  async verifyToken(token: string): Promise<(CustomerUser & { session: 'web' | 'app' }) | null> {
    try {
      const p = jwt.verify(token, this.key, { audience: 'portal', issuer: 'source-easy' }) as { sub: string; cid: string; v: number; k?: string };
      const u = await this.byId(p.sub);
      return u && u.active && u.tokenVersion === p.v && u.customerId === p.cid ? { ...u, session: p.k === 'app' ? 'app' : 'web' } : null;
    } catch { return null; }
  }
  // ---- users ----
  async byId(id: string, db: Db = this.db) { const r = await db.get('SELECT * FROM customer_users WHERE id = ?', id); return r ? cu(r) : null; }
  async byCustomer(customerId: string) { const r = await this.db.get('SELECT * FROM customer_users WHERE customer_id = ?', customerId); return r ? cu(r) : null; }
  async byPhone(phone: string) { const k = phoneKey(phone); if (!k) return null; const r = await this.db.get('SELECT * FROM customer_users WHERE phone_key = ?', k); return r ? cu(r) : null; }
  async create(customerId: string, b: { name: string; phone: string; email?: string | null }, password: string, by: string | null, db: Db = this.db) {
    const k = phoneKey(b.phone); if (!k) throw new PortalError('A valid mobile number is required', 400, 'phone');
    if (await db.get('SELECT 1 FROM customer_users WHERE customer_id = ?', customerId)) throw new PortalError('This customer already has a portal login', 409, 'exists');
    if (await db.get('SELECT 1 FROM customer_users WHERE phone_key = ?', k)) throw new PortalError('This mobile number already has a portal login', 409, 'phone_taken');
    const id = randomUUID();
    await db.run(`INSERT INTO customer_users (id, customer_id, phone, phone_key, name, email, password_hash, must_change_password, issued_by) VALUES (?,?,?,?,?,?,?,true,?)`,
      id, customerId, b.phone.trim().slice(0, 40), k, (b.name || b.phone).trim().slice(0, 120), b.email?.trim().slice(0, 160) || null, await bcrypt.hash(password, 12), by);
    const login = await this.byId(id, db);
    if (!login) throw new PortalError('Could not read the new portal login', 500);
    return login;
  }
  /** Only a VERIFIED email (self-registered with an email OTP) can be used as a login ID; otherwise the mobile number. */
  async byVerifiedEmail(email: string) { const r = await this.db.get('SELECT * FROM customer_users WHERE lower(email) = ? AND email_verified_at IS NOT NULL', email.trim().toLowerCase()); return r ? cu(r) : null; }
  async verify(phone: string, password: string): Promise<CustomerUser | null> {
    const u = phone.includes('@') ? await this.byVerifiedEmail(phone) : await this.byPhone(phone);
    const r = u ? await this.db.get('SELECT password_hash FROM customer_users WHERE id = ?', u.id) : null;
    const ok = await bcrypt.compare(password, r?.password_hash ?? DUMMY);
    if (!u || !ok || !u.active) return null;
    await this.db.run('UPDATE customer_users SET last_login_at = now() WHERE id = ?', u.id);
    return u;
  }
  async revokeSessions(id: string) {
    await this.db.run('UPDATE customer_users SET token_version = token_version + 1, updated_at = now() WHERE id = ?', id);
    await this.db.run('DELETE FROM customer_device_tokens WHERE customer_user_id = ?', id);
  }
  async checkPassword(id: string, password: string) { const r = await this.db.get('SELECT password_hash FROM customer_users WHERE id = ?', id); return !!r && bcrypt.compare(password, r.password_hash); }
  /** Sets a password and revokes every session. `mustChange` is true when staff reset it (temporary password). */
  async setPassword(id: string, password: string, mustChange: boolean) {
    await this.db.run('UPDATE customer_users SET password_hash = ?, must_change_password = ?, token_version = token_version + 1, updated_at = now() WHERE id = ?', await bcrypt.hash(password, 12), mustChange, id);
    // Revoked sessions must not keep getting pushes: phones re-register after the next sign-in.
    await this.db.run('DELETE FROM customer_device_tokens WHERE customer_user_id = ?', id);
    return this.byId(id);
  }
  async setActive(id: string, active: boolean) {
    await this.db.run('UPDATE customer_users SET active = ?, token_version = token_version + 1, updated_at = now() WHERE id = ?', active, id);
    if (!active) await this.db.run('DELETE FROM customer_device_tokens WHERE customer_user_id = ?', id);
    return this.byId(id);
  }
  // ---- login requests ----
  async request(b: { leadId: string | null; name: string; phone: string; email?: string | null; company?: string | null }) {
    const k = phoneKey(b.phone); if (!k) return null;
    // One open request per phone: a repeat enquiry does not pile up duplicates.
    const open = await this.db.get("SELECT id FROM portal_login_requests WHERE phone_key = ? AND status = 'PENDING'", k);
    if (open) return this.requestById(open.id);
    const id = randomUUID();
    await this.db.run('INSERT INTO portal_login_requests (id, lead_id, name, phone, phone_key, email, company) VALUES (?,?,?,?,?,?,?)', id, b.leadId, b.name.slice(0, 120), b.phone.slice(0, 40), k, b.email || null, b.company || null);
    return this.requestById(id);
  }
  /** Self-registration from the public form: always a NEW pending request (duplicates are refused by the caller). */
  async register(b: { name: string; phone: string; email: string; company?: string | null; city?: string | null; gst?: string | null }) {
    const k = phoneKey(b.phone); if (!k) throw new PortalError('Enter a valid mobile number', 400, 'phone');
    const id = randomUUID();
    await this.db.run("INSERT INTO portal_login_requests (id, lead_id, name, phone, phone_key, email, company, city, gst, source) VALUES (?,NULL,?,?,?,?,?,?,?,'REGISTER')",
      id, b.name.slice(0, 120), b.phone.slice(0, 40), k, b.email.slice(0, 160), b.company || null, b.city || null, b.gst || null);
    return (await this.requestById(id))!;
  }
  /** True when this phone or email already has a login, or an open / approved registration. Callers must not say which. */
  async identityTaken(phone: string, email: string) {
    const k = phoneKey(phone), e = email.trim().toLowerCase();
    if (await this.db.get('SELECT 1 FROM customer_users WHERE phone_key = ? OR lower(email) = ?', k ?? '-', e)) return true;
    return !!(await this.db.get("SELECT 1 FROM portal_login_requests WHERE status IN ('PENDING','APPROVED') AND (phone_key = ? OR lower(email) = ?)", k ?? '-', e));
  }
  async setNote(id: string, note: string, by: string) {
    await this.db.run('UPDATE portal_login_requests SET note = ?, note_by = ?, note_at = now() WHERE id = ?', note || null, by, id);
    return this.requestById(id);
  }
  async requestById(id: string) { const r = await this.db.get('SELECT * FROM portal_login_requests WHERE id = ?', id); return r ? lr(r) : null; }
  async requests(status?: string) {
    return (await this.db.all(`SELECT * FROM portal_login_requests ${status ? 'WHERE status = ?' : ''} ORDER BY created_at DESC LIMIT 500`, ...(status ? [status] : []))).map(lr);
  }
  async decide(id: string, status: 'APPROVED' | 'REJECTED', by: string, extra: { customerId?: string | null; reason?: string | null }, db: Db = this.db) {
    const n = await db.run("UPDATE portal_login_requests SET status = ?, decided_by = ?, decided_at = now(), customer_id = COALESCE(?, customer_id), reason = ? WHERE id = ? AND status = 'PENDING'",
      status, by, extra.customerId ?? null, extra.reason ?? null, id);
    if (!n) throw new PortalError('This request was already handled', 409, 'decided');
  }
  // ---- audit ----
  async audit(actor: { id: string | null; kind: 'STAFF' | 'CUSTOMER' | 'PUBLIC' }, action: string, subject: string | null, detail: Record<string, unknown> = {}, db: Db = this.db) {
    await db.run('INSERT INTO portal_audit (actor_id, actor_kind, action, subject, detail) VALUES (?,?,?,?,?)', actor.id, actor.kind, action, subject, JSON.stringify(detail));
  }
  async auditFor(subject: string) { return this.db.all('SELECT id, at, actor_id, actor_kind, action, detail FROM portal_audit WHERE subject = ? ORDER BY id DESC LIMIT 100', subject); }
}

/** Staff-safe view of a portal login (never the hash). */
export const loginView = (u: CustomerUser | null) => u && { id: u.id, customerId: u.customerId, phone: u.phone, name: u.name, email: u.email, active: u.active,
  mustChangePassword: u.mustChangePassword, lastLoginAt: u.lastLoginAt, createdAt: u.createdAt };

/** Customer-facing stage of a sourcing request (from the staff workflow stage; no internal steps such as China/sourcing split). */
export const CUSTOMER_STAGES = ['RECEIVED', 'SOURCING', 'QUOTE_READY', 'DECIDED', 'ORDER', 'SHIPPED', 'DELIVERED'] as const;
export function customerStage(staffStage: string, lost: boolean): { stage: string; index: number; closed: boolean } {
  const m: Record<string, (typeof CUSTOMER_STAGES)[number]> = { NEW: 'RECEIVED', CHINA: 'SOURCING', SOURCING: 'SOURCING', QUOTED: 'SOURCING', CQ_SENT: 'QUOTE_READY',
    DECIDED: 'DECIDED', ORDER: 'ORDER', SHIPPED: 'SHIPPED', DELIVERED: 'DELIVERED' };
  const stage = m[staffStage] ?? 'RECEIVED';
  return { stage, index: CUSTOMER_STAGES.indexOf(stage), closed: lost };
}

/**
 * Event kinds a customer may ever see, with the only text they get (built from the kind + a quote number, never from internal data).
 * Everything else (assignment, China, suppliers, send-back notes, SLA, prices between offices, internal notes) stays internal.
 */
export const CUSTOMER_EVENT_TEXT: Record<string, (d: Record<string, unknown>) => string> = {
  CREATED: () => 'Request received',
  CQ_SENT: (d) => `Quote${d.n ? ` Q${d.n}` : ''} ready for you`,
  CQ_ACCEPTED: (d) => `Quote${d.n ? ` Q${d.n}` : ''} accepted`,
  CQ_REJECTED: (d) => `Quote${d.n ? ` Q${d.n}` : ''} declined`,
  CQ_REVERTED: (d) => `Quote${d.n ? ` Q${d.n}` : ''} reopened by Source Easy`,
  ORDER_CREATED: () => 'Order confirmed',
  ORDER_CANCELLED: () => 'Order cancelled',
  SHIPPED: () => 'Shipped',
  COMPLETED: () => 'Delivered and completed',
  LEAD_CLOSED: () => 'Request closed',
  CLOSED_PERMANENT: () => 'Request closed',
};
export const customerText = (kind: string, data: Record<string, unknown>) => {
  const f = CUSTOMER_EVENT_TEXT[kind]; if (!f) return null;
  const n = Number(data.n); return f(Number.isInteger(n) && n > 0 && n < 1000 ? { n } : {});
};


/** Customer-visible progress tracker. Labels are English (portal/app are English-only). Dates only from customer-visible records. */
export type FlowStep = { key: string; label: string; state: 'done' | 'current' | 'upcoming'; at: string | null };
export type Flow = { steps: FlowStep[]; outcome: 'cancelled' | 'rejected' | null };

const iso = (v: unknown) => { const t = v == null ? null : (v instanceof Date ? v.toISOString() : String(v)); return t && !Number.isNaN(Date.parse(t)) ? t : null; };
const pick = (rows: { at?: string; kind?: string }[] | undefined, kind: string) => iso(rows?.find((e) => e.kind === kind)?.at);
const later = (st: string | null | undefined, from: string[]) => from.includes(st ?? '');
function finish(marks: { key: string; label: string; at: string | null; on: boolean }[], outcome: Flow['outcome']): Flow {
  const firstOpen = marks.findIndex((m) => !m.on);
  return {
    outcome,
    steps: marks.map((m, i) => ({
      key: m.key, label: m.label, at: m.on ? m.at : null,
      state: m.on ? 'done' : (!outcome && firstOpen === i ? 'current' : 'upcoming'),
    })),
  };
}

/** Sourcing request: Enquiry → Quoted → Accepted → Order confirmed → Payment → Shipped → In transit → Arrived → Delivered. */
export function sourcingFlow(x: {
  createdAt: unknown;
  quotes: { status: string; sentAt?: unknown; decidedAt?: unknown }[];
  orders: { createdAt?: unknown; paymentStatus?: string | null }[];
  shipment?: { status?: string | null; deliveredAt?: unknown } | null;
  lost?: boolean;
  events?: { at?: string; kind?: string }[];
}): Flow {
  const qs = x.quotes ?? [];
  const sent = qs.find((q) => q.status === 'SENT' || q.status === 'ACCEPTED' || q.status === 'REJECTED');
  const acc = qs.find((q) => q.status === 'ACCEPTED');
  const rejOnly = !acc && !qs.some((q) => q.status === 'SENT') && qs.some((q) => q.status === 'REJECTED');
  const ord = x.orders[0];
  const paid = !!(ord && ord.paymentStatus && ord.paymentStatus !== 'PENDING');
  const sh = x.shipment?.status ?? null;
  const shipOn = later(sh, ['BOOKED', 'IN_TRANSIT', 'ARRIVED', 'CUSTOMS', 'CLEARED', 'OUT_FOR_DELIVERY', 'DELIVERED']);
  const transitOn = later(sh, ['IN_TRANSIT', 'ARRIVED', 'CUSTOMS', 'CLEARED', 'OUT_FOR_DELIVERY', 'DELIVERED']);
  const arrivedOn = later(sh, ['ARRIVED', 'CUSTOMS', 'CLEARED', 'OUT_FOR_DELIVERY', 'DELIVERED']);
  const deliveredOn = sh === 'DELIVERED' || !!x.shipment?.deliveredAt;
  const outcome: Flow['outcome'] = rejOnly ? 'rejected' : (x.lost && !deliveredOn ? 'cancelled' : null);
  return finish([
    { key: 'enquiry', label: 'Enquiry', at: iso(x.createdAt) || pick(x.events, 'CREATED'), on: true },
    { key: 'quoted', label: 'Quoted', at: iso(sent?.sentAt) || pick(x.events, 'CQ_SENT'), on: !!sent },
    { key: 'accepted', label: 'Accepted', at: iso(acc?.decidedAt) || pick(x.events, 'CQ_ACCEPTED'), on: !!acc },
    { key: 'order', label: 'Order confirmed', at: iso(ord?.createdAt) || pick(x.events, 'ORDER_CREATED'), on: !!ord },
    { key: 'payment', label: 'Payment', at: null, on: paid },
    { key: 'shipped', label: 'Shipped', at: pick(x.events, 'SHIPPED'), on: shipOn || transitOn || arrivedOn || deliveredOn },
    { key: 'transit', label: 'In transit', at: null, on: transitOn || arrivedOn || deliveredOn },
    { key: 'arrived', label: 'Arrived', at: null, on: arrivedOn || deliveredOn },
    { key: 'delivered', label: 'Delivered', at: iso(x.shipment?.deliveredAt) || pick(x.events, 'COMPLETED'), on: deliveredOn },
  ], outcome);
}

/** Freight-only shipping request: Submitted → Quoted → Accepted → Booked → In transit → Arrived → Delivered. */
export function freightFlow(x: {
  createdAt: unknown;
  status: string;
  quotes?: { status: string; createdAt?: unknown; decidedAt?: unknown }[];
  tracking?: { stage?: string | null; deliveredAt?: unknown } | null;
  events?: { at?: string; kind?: string }[];
}): Flow {
  const st = x.status;
  const stage = x.tracking?.stage ?? (later(st, ['BOOKED', 'IN_TRANSIT', 'ARRIVED', 'CUSTOMS', 'CLEARED', 'OUT_FOR_DELIVERY', 'DELIVERED']) ? st : null);
  const qs = x.quotes ?? [];
  const quoted = later(st, ['QUOTED', 'ACCEPTED', 'PENDING', 'REJECTED', 'BOOKED', 'IN_TRANSIT', 'ARRIVED', 'CUSTOMS', 'CLEARED', 'OUT_FOR_DELIVERY', 'DELIVERED'])
    || qs.some((q) => q.status === 'SENT' || q.status === 'ACCEPTED');
  const accepted = later(st, ['ACCEPTED', 'PENDING', 'BOOKED', 'IN_TRANSIT', 'ARRIVED', 'CUSTOMS', 'CLEARED', 'OUT_FOR_DELIVERY', 'DELIVERED'])
    || qs.some((q) => q.status === 'ACCEPTED');
  const booked = later(stage ?? st, ['BOOKED', 'IN_TRANSIT', 'ARRIVED', 'CUSTOMS', 'CLEARED', 'OUT_FOR_DELIVERY', 'DELIVERED']);
  const transit = later(stage, ['IN_TRANSIT', 'ARRIVED', 'CUSTOMS', 'CLEARED', 'OUT_FOR_DELIVERY', 'DELIVERED']);
  const arrived = later(stage, ['ARRIVED', 'CUSTOMS', 'CLEARED', 'OUT_FOR_DELIVERY', 'DELIVERED']);
  const delivered = stage === 'DELIVERED' || st === 'DELIVERED' || !!x.tracking?.deliveredAt;
  const outcome: Flow['outcome'] = st === 'CANCELLED' ? 'cancelled' : st === 'REJECTED' ? 'rejected' : null;
  const sentQ = qs.find((q) => q.status === 'SENT' || q.status === 'ACCEPTED');
  const accQ = qs.find((q) => q.status === 'ACCEPTED');
  return finish([
    { key: 'submitted', label: 'Submitted', at: iso(x.createdAt) || pick(x.events, 'SR_CREATED'), on: true },
    { key: 'quoted', label: 'Quoted', at: iso(sentQ?.createdAt) || pick(x.events, 'FQ_SENT') || pick(x.events, 'FQ_REVISED'), on: quoted },
    { key: 'accepted', label: 'Accepted', at: iso(accQ?.decidedAt) || pick(x.events, 'FQ_ACCEPTED'), on: accepted },
    { key: 'booked', label: 'Booked', at: pick(x.events, 'SR_STAGE'), on: booked },
    { key: 'transit', label: 'In transit', at: null, on: transit },
    { key: 'arrived', label: 'Arrived', at: null, on: arrived },
    { key: 'delivered', label: 'Delivered', at: iso(x.tracking?.deliveredAt), on: delivered },
  ], outcome);
}
