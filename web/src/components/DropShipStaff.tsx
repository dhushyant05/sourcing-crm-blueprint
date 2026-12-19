import { useEffect, useState } from 'react';
import { useApp } from '../lib/store';
import { staffReq } from '../catalog/api';
import type { ShippingRequestStaff } from '../lib/types';

// Trackzy · China Drop & Ship additions for the staff web app. The server sends China staff an allowlist only
// (no customer identity, Indian address or prices), so this card only renders what the response contains.
export const isDrop = (r: { serviceType?: string | null }) => r.serviceType === 'CHINA_DROP_SHIP';
export const DropBadge = () => <span className="rounded-full bg-accent-50 px-2 py-0.5 text-xs font-semibold text-accent-700 dark:bg-accent-500/10 dark:text-accent-300" data-testid="sr-drop-badge">Trackzy · China Drop &amp; Ship</span>;

export function DropShipStaffCard({ r, onSaved }: { r: ShippingRequestStaff; onSaved: () => void }) {
  const { api, perms, session } = useApp();
  const china = !!session?.role?.startsWith('CHINA') && session?.role !== 'SUPER_ADMIN';
  const [f, setF] = useState({ actualWeightKg: '', actualDimensionsCm: '', warehouseNotes: '' });
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { setF({ actualWeightKg: r.actualWeightKg != null ? String(r.actualWeightKg) : '', actualDimensionsCm: r.actualDimensionsCm ?? '', warehouseNotes: r.warehouseNotes ?? '' }); }, [r.actualWeightKg, r.actualDimensionsCm, r.warehouseNotes]);
  if (!isDrop(r)) return null;
  const canEdit = perms.can('orders.production') || !china ? r.canEdit !== false : false;
  const save = async (received: boolean) => {
    setBusy(true); setMsg(null);
    try {
      const body: Record<string, unknown> = { actualWeightKg: f.actualWeightKg === '' ? null : Number(f.actualWeightKg), actualDimensionsCm: f.actualDimensionsCm || null, warehouseNotes: f.warehouseNotes || null };
      if (received) body.received = true;
      await staffReq('POST', `/api/shipping-requests/${encodeURIComponent(r.id)}/warehouse`, body);
      setMsg('Saved.'); onSaved();
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  const row = (k: string, v: React.ReactNode) => v == null || v === '' ? null : <><dt className="text-ink-500">{k}</dt><dd className="text-ink-900 dark:text-ink-100">{v}</dd></>;
  void api;
  return (
    <div className="space-y-3 rounded-lg border border-accent-200 p-3 dark:border-accent-500/30" data-testid="sr-drop-card">
      <div className="flex flex-wrap items-center gap-2"><DropBadge /><span className="text-xs text-ink-500">{r.warehouseReceivedAt ? `Received at China warehouse · ${new Date(r.warehouseReceivedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST` : 'Not yet received at China warehouse'}</span></div>
      <dl className="grid grid-cols-[9rem_1fr] gap-x-3 gap-y-1 text-sm">
        {row('Marking code', <span className="font-mono font-semibold">{r.warehouseMarkingCode}</span>)}
        {row('Platform', r.sourcePlatform)}
        {row('China tracking', [r.chinaTrackingNumber, r.chinaCourier].filter(Boolean).join(' · ') || 'Not added yet')}
        {row('Order reference', r.orderReference)}
        {row('Mode preference', r.modePreference === 'BOTH' ? 'Quote both' : r.modePreference)}
        {china && row('Customer notes', r.customerNote)}
      </dl>
      {canEdit && !['REJECTED', 'CANCELLED'].includes(r.status) && <div className="space-y-2" data-testid="sr-drop-warehouse-form">
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs">Actual weight (kg)<input className="input" inputMode="decimal" value={f.actualWeightKg} onChange={(e) => setF({ ...f, actualWeightKg: e.target.value })} data-testid="sr-drop-weight" /></label>
          <label className="text-xs">Dimensions (cm)<input className="input" placeholder="40x30x25" value={f.actualDimensionsCm} onChange={(e) => setF({ ...f, actualDimensionsCm: e.target.value })} data-testid="sr-drop-dims" /></label>
        </div>
        <label className="block text-xs">Warehouse notes<input className="input" value={f.warehouseNotes} onChange={(e) => setF({ ...f, warehouseNotes: e.target.value })} data-testid="sr-drop-notes" /></label>
        <div className="flex flex-wrap gap-2">
          {!r.warehouseReceivedAt && <button disabled={busy} className="btn-primary !py-1 text-xs" onClick={() => void save(true)} data-testid="sr-drop-receive">Mark received at China warehouse</button>}
          <button disabled={busy} className="btn-outline !py-1 text-xs" onClick={() => void save(false)} data-testid="sr-drop-save">Save warehouse details</button>
        </div>
        {msg && <p role="status" className="text-xs text-ink-500">{msg}</p>}
      </div>}
    </div>
  );
}

type WH = { warehouseName: string; contactName: string; chineseAddress: string; englishAddress: string; cityProvince: string; postalCode: string; phone: string; markingInstructions: string };
const WH_FIELDS: [keyof WH, string, boolean][] = [['warehouseName', 'Warehouse name', false], ['contactName', 'Recipient / contact name', false], ['chineseAddress', 'Chinese address (customers paste this on Taobao / 1688 / Alibaba / AliExpress)', true],
  ['englishAddress', 'English address', true], ['cityProvince', 'City / province', false], ['postalCode', 'Postal code', false], ['phone', 'Phone number', false], ['markingInstructions', 'Marking instructions', true]];

/** Settings → China Warehouse Address (super admin / India admin). Empty until staff enter the real address. */
export function ChinaWarehouseCard() {
  const { session } = useApp();
  const allowed = session?.role === 'SUPER_ADMIN' || session?.role === 'INDIA_ADMIN';
  const [w, setW] = useState<WH | null>(null), [configured, setConfigured] = useState(false), [msg, setMsg] = useState<string | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => { if (allowed) void staffReq<{ data: { configured: boolean; warehouse: WH } }>('GET', '/api/settings/china-warehouse').then((r) => { setW(r.data.warehouse); setConfigured(r.data.configured); }).catch((e) => setMsg((e as Error).message)); }, [allowed]);
  if (!allowed || session?.demo) return null;
  const save = async () => {
    if (!w) return; setBusy(true); setMsg(null);
    try { const r = await staffReq<{ data: { configured: boolean; warehouse: WH } }>('PUT', '/api/settings/china-warehouse', w); setW(r.data.warehouse); setConfigured(r.data.configured); setMsg('Saved.'); }
    catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <section className="card mt-6 p-6" data-testid="china-warehouse-card">
      <h2 className="font-semibold text-ink-900 dark:text-white">China Warehouse Address · Trackzy China Drop &amp; Ship</h2>
      <p className="mt-1 text-sm text-ink-500">Shown to logged-in customers in the China Drop &amp; Ship form together with their personal marking code (SE-…). {configured ? 'Configured.' : 'Not configured yet — customers see that our team will share the address after they submit.'}</p>
      {w && <div className="mt-4 grid gap-3 sm:grid-cols-2">{WH_FIELDS.map(([k, label, area]) => <label key={k} className={`text-xs ${area ? 'sm:col-span-2' : ''}`}>{label}
        {area ? <textarea className="input" rows={2} value={w[k]} onChange={(e) => setW({ ...w, [k]: e.target.value })} data-testid={`cw-${k}`} />
          : <input className="input" value={w[k]} onChange={(e) => setW({ ...w, [k]: e.target.value })} data-testid={`cw-${k}`} />}</label>)}</div>}
      <div className="mt-4 flex items-center gap-3"><button className="btn-primary" disabled={busy || !w} onClick={() => void save()} data-testid="cw-save">Save warehouse address</button>{msg && <span role="status" className="text-sm text-ink-500">{msg}</span>}</div>
    </section>
  );
}
