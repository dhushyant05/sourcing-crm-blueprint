/**
 * "Share manufacturer details with customer" — per lead, OFF by default. Only the super admin and the Marketplace Team
 * can switch it on, choose the supplier and exactly which fields the customer sees, or revoke it. The customer only ever
 * gets the snapshot of the chosen fields (copied from the supplier record when shared, plus optional fields typed by
 * staff). Every change is written to lead_manufacturer_share_audit. Never part of any public (unauthenticated) API.
 */
import type { FastifyInstance } from 'fastify';
import type { Db } from './db.js';
import type { User } from './users.js';
import { fullView } from './roles.js';

/** Fields read from the supplier record. */
export const RECORD_FIELDS = ['name', 'contact', 'phone', 'wechat', 'city', 'region'] as const;
/** Optional fields staff type in (the supplier record does not hold them). */
export const EXTRA_FIELDS = ['email', 'address', 'website', 'note'] as const;
export const FIELD_LABELS: Record<string, string> = { name: 'Manufacturer', contact: 'Contact person', phone: 'Phone', wechat: 'WeChat', city: 'City', region: 'Region / province',
  email: 'Email', address: 'Address', website: 'Website', note: 'Note from Source Easy' };
export type ShareDetails = { field: string; label: string; value: string }[];

const clip = (v: unknown, n: number) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
export const canToggleShare = (u: { role: string }) => fullView(u.role as never);

export interface ShareDeps {
  db: Db;
  /** Lead must be readable by this user (throws 404 otherwise). */
  attLead: (req: any) => Promise<string>;
  names: () => Map<string, string>;
  notifyCustomer: (leadId: string) => Promise<void>;
  live: (leadId: string) => Promise<void>;
}

export class ManufacturerShares {
  constructor(private db: Db) {}
  async get(leadId: string) { return this.db.get<any>('SELECT * FROM lead_manufacturer_shares WHERE lead_id = ?', leadId); }
  /** What the customer sees on its own request (null unless switched on). */
  async customerView(leadId: string): Promise<{ details: ShareDetails; sharedAt: string } | null> {
    const r = await this.get(leadId);
    if (!r?.enabled || !Array.isArray(r.details) || !r.details.length) return null;
    return { details: (r.details as ShareDetails).map((d) => ({ field: d.field, label: FIELD_LABELS[d.field] ?? d.field, value: String(d.value) })), sharedAt: r.shared_at };
  }
  async candidates(leadId: string) {
    return this.db.all<any>(`SELECT DISTINCT ON (s.id) s.id, s.name, s.contact, s.phone, s.wechat, s.city, s.public_region, (q.status = 'ACCEPTED') AS accepted
      FROM quotes q JOIN suppliers s ON s.id = q.supplier_id WHERE q.lead_id = ? ORDER BY s.id, (q.status = 'ACCEPTED') DESC`, leadId);
  }
  async audit(leadId: string) { return this.db.all<any>('SELECT * FROM lead_manufacturer_share_audit WHERE lead_id = ? ORDER BY at DESC, id DESC LIMIT 30', leadId); }
}

export function registerManufacturerShare(api: FastifyInstance, d: ShareDeps) {
  const store = new ManufacturerShares(d.db);
  const bad = (m: string, status = 400) => Object.assign(new Error(m), { status });
  const recordValue = (s: any, f: string) => (f === 'region' ? s.public_region : s[f]) ?? '';

  const view = async (u: User, leadId: string) => {
    const r = await store.get(leadId);
    const lead = await d.db.get<any>('SELECT customer_id, portal_customer_id FROM leads WHERE id = ?', leadId);
    const base = { leadId, enabled: !!r?.enabled, sharedAt: r?.enabled ? r.shared_at : null, canToggle: canToggleShare(u),
      customerCanSee: !!lead?.customer_id && lead.portal_customer_id === lead.customer_id };
    // Supplier identity: only the super admin / Marketplace Team get details, candidates and the audit trail here.
    if (!canToggleShare(u)) return base;
    const names = d.names();
    const cands = await store.candidates(leadId);
    return { ...base, supplierId: r?.supplier_id ?? null, fields: r?.fields ?? [], details: r?.details ?? null, sharedByName: r?.shared_by ? names.get(r.shared_by) ?? null : null,
      revokedAt: r?.revoked_at ?? null, recordFields: RECORD_FIELDS, extraFields: EXTRA_FIELDS, labels: FIELD_LABELS,
      candidates: cands.map((s) => ({ id: s.id, name: s.name, accepted: !!s.accepted, values: Object.fromEntries(RECORD_FIELDS.map((f) => [f, recordValue(s, f) || null])) })),
      audit: (await store.audit(leadId)).map((a) => ({ action: a.action, at: a.at, by: a.actor_name, fields: a.fields ?? [], supplierId: a.supplier_id })) };
  };

  api.get<{ Params: { id: string } }>('/api/leads/:id/manufacturer-share', async (req) => ({ data: await view(req.user!, await d.attLead(req)) }));

  api.put<{ Params: { id: string }; Body: { enabled?: boolean; supplierId?: string; fields?: string[]; extra?: Record<string, string> } }>('/api/leads/:id/manufacturer-share', async (req) => {
    const u = req.user!;
    if (!canToggleShare(u)) throw bad('Only the super admin or the Marketplace Team can share manufacturer details', 403);
    const leadId = await d.attLead(req), b = req.body ?? {}, cur = await store.get(leadId);
    if (b.enabled !== true) {
      if (cur?.enabled) {
        await d.db.run('UPDATE lead_manufacturer_shares SET enabled = false, details = NULL, revoked_by = ?, revoked_at = now(), updated_at = now() WHERE lead_id = ?', u.id, leadId);
        await d.db.run('INSERT INTO lead_manufacturer_share_audit (lead_id, action, supplier_id, fields, actor_id, actor_name) VALUES (?,?,?,?,?,?)', leadId, 'REVOKED', cur.supplier_id, JSON.stringify(cur.fields ?? []), u.id, u.name);
        await d.live(leadId).catch(() => undefined);
      }
      return { data: await view(u, leadId) };
    }
    const sup = await d.db.get<any>('SELECT * FROM suppliers WHERE id = ?', clip(b.supplierId, 80));
    if (!sup) throw bad('Pick the manufacturer (supplier) to share');
    const want = [...new Set((Array.isArray(b.fields) ? b.fields : []).map(String))];
    const extra = b.extra ?? {};
    const details: ShareDetails = [];
    for (const f of RECORD_FIELDS) if (want.includes(f)) { const v = clip(recordValue(sup, f), 300); if (v) details.push({ field: f, label: FIELD_LABELS[f], value: v }); }
    for (const f of EXTRA_FIELDS) if (want.includes(f)) {
      const v = clip(extra[f], f === 'note' ? 1000 : 300); if (!v) continue;
      if (f === 'website' && !/^https?:\/\//i.test(v)) throw bad('Website must start with http:// or https://');
      if (f === 'email' && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(v)) throw bad('Enter a valid email address');
      details.push({ field: f, label: FIELD_LABELS[f], value: v });
    }
    if (!details.length) throw bad('Choose at least one field that has a value');
    const fields = details.map((x) => x.field);
    const changed = !cur?.enabled || cur.supplier_id !== sup.id || JSON.stringify(cur.details ?? []) !== JSON.stringify(details);
    await d.db.run(`INSERT INTO lead_manufacturer_shares (lead_id, enabled, supplier_id, fields, details, shared_by, shared_at, revoked_by, revoked_at, updated_at)
      VALUES (?, true, ?, ?, ?, ?, now(), NULL, NULL, now())
      ON CONFLICT (lead_id) DO UPDATE SET enabled = true, supplier_id = EXCLUDED.supplier_id, fields = EXCLUDED.fields, details = EXCLUDED.details,
        shared_by = EXCLUDED.shared_by, shared_at = CASE WHEN lead_manufacturer_shares.enabled THEN lead_manufacturer_shares.shared_at ELSE now() END, revoked_by = NULL, revoked_at = NULL, updated_at = now()`,
      leadId, sup.id, JSON.stringify(fields), JSON.stringify(details), u.id);
    if (changed) {
      await d.db.run('INSERT INTO lead_manufacturer_share_audit (lead_id, action, supplier_id, fields, actor_id, actor_name) VALUES (?,?,?,?,?,?)', leadId, cur?.enabled ? 'UPDATED' : 'SHARED', sup.id, JSON.stringify(fields), u.id, u.name);
      if (!cur?.enabled) await d.notifyCustomer(leadId).catch(() => undefined);
      await d.live(leadId).catch(() => undefined);
    }
    return { data: await view(u, leadId) };
  });
  return store;
}
