import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { BadgeCheck, CreditCard, KeyRound, FileText, Image as ImageIcon, Library, RefreshCw, Save, Search, Settings2, Share2, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { PageHeader } from '../components/ui';
import { useApp } from '../lib/store';
import { staffReq, staffToken } from '../catalog/api';

// Staff board for premium "Find a supplier" requests. The server masks per role (China: no customer identity; India: no supplier identity).
type Viewer = { seeCustomer: boolean; seeSupplier: boolean; canShare: boolean; canManage: boolean; canEditResult: boolean };
type Result = { source: 'LIBRARY' | 'NEW'; supplierId?: string | null; name?: string; contact?: string | null; phone?: string | null; email?: string | null; wechat?: string | null; website?: string | null; city?: string | null; address?: string | null; products?: string | null; notes?: string | null; hidden?: boolean };
type ServiceType = 'FIND_SUPPLIER' | 'SOURCE_PRODUCT';
type Row = {
  id: string; reference: string; serviceType?: ServiceType; serviceTitle?: string; leadId?: string | null; leadRef?: string | null; referenceUrl?: string | null; product: string; category: string | null; urgency: string; status: string; outcome: string | null; price: { total: number; libraryFee: number; sourcingFee: number; gstPct: number }; topup: { total: number; status: string } | null;
  createdAt: string; sharedAt: string | null; assignedToName: string | null; hasResult: boolean; billingMode?: 'free' | 'paid'; customer: { name: string | null; company: string | null; email: string | null; phone: string | null; masked?: boolean }; result: Result | null;
  description?: string | null; specs?: string | null; targetPrice?: { amount: number; currency: string } | null; quantity?: string | null; destination?: string | null; deadline?: string | null;
  files?: { id: string; name: string; mime: string; size: number }[]; payments?: { purpose: string; status: string; total?: number; orderId?: string; paymentId?: string | null; paidAt?: string | null }[]; events?: { at: string; kind: string; by: string | null }[]; viewer?: Viewer;
};
type Fee = { id: number; enabled: boolean; libraryFee: number; sourcingFee: number; expressSurcharge: number; gstPct: number; categoryRules: { category: string; libraryFee: number | null; sourcingFee: number | null }[]; pitch: string | null; createdAt: string; createdByName?: string | null };
type Banner = { id: string; title: string; link: string | null; startsAt: string | null; endsAt: string | null; sort: number; active: boolean; imageUrl: string; mobileUrl: string | null };

const LABEL: Record<string, string> = { AWAITING_PAYMENT: 'Awaiting payment', PAID: 'Paid', IN_REVIEW: 'In review', FOUND_IN_LIBRARY: 'Found in library', SOURCING: 'Sourcing', SUPPLIER_SHARED: 'Supplier shared', CLOSED: 'Closed', REFUNDED: 'Refunded', CANCELLED: 'Cancelled' };
const COLS = ['PAID', 'IN_REVIEW', 'FOUND_IN_LIBRARY', 'SOURCING', 'SUPPLIER_SHARED', 'CLOSED'];
const NEXT: Record<string, string[]> = { PAID: ['IN_REVIEW', 'FOUND_IN_LIBRARY', 'SOURCING'], IN_REVIEW: ['FOUND_IN_LIBRARY', 'SOURCING'], FOUND_IN_LIBRARY: ['SOURCING'], SOURCING: ['FOUND_IN_LIBRARY'] };
const inr = (n: number | null | undefined) => (n == null ? '—' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
const when = (s: string | null | undefined) => (s ? new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) + ' IST' : '');
const toLocal = (s: string | null) => (s ? new Date(new Date(s).getTime() + 330 * 60000).toISOString().slice(0, 16) : '');
const fromLocal = (s: string) => (s ? new Date(`${s}:00+05:30`).toISOString() : '');

export function PremiumSourcing() {
  const [tab, setTab] = useState<'board' | 'settings' | 'banners'>('board');
  const [rows, setRows] = useState<Row[] | null>(null), [counts, setCounts] = useState<Record<string, number>>({}), [viewer, setViewer] = useState<Viewer | null>(null);
  const [filter, setFilter] = useState(''), [service, setService] = useState<'' | ServiceType>(''), [open, setOpen] = useState<string | null>(null), [err, setErr] = useState<string | null>(null);
  const [billing, setBilling] = useState<{ requested: 'free' | 'paid'; effective: 'free' | 'paid'; warning: string | null } | null>(null);
  const [serviceCounts, setServiceCounts] = useState<Record<string, number>>({});
  const load = useCallback(() => {
    const q = new URLSearchParams(); if (filter) q.set('status', filter); if (service) q.set('serviceType', service);
    return staffReq<{ data: Row[]; counts: Record<string, number>; serviceCounts?: Record<string, number>; viewer: Viewer; paymentConfigured: boolean; billing?: { requested: 'free' | 'paid'; effective: 'free' | 'paid'; warning: string | null } }>('GET', `/api/premium-sourcing${q.toString() ? `?${q}` : ''}`)
    .then((r) => { setRows(r.data); setCounts(r.counts); setViewer(r.viewer); if (r.billing) setBilling(r.billing); if (r.serviceCounts) setServiceCounts(r.serviceCounts); }).catch((e) => setErr(e.message));
  }, [filter, service]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const h = (e: Event) => { if ((e as CustomEvent).detail?.type === 'premium') void load(); }; addEventListener('se:data', h); return () => removeEventListener('se:data', h); }, [load]);
  return (
    <div data-testid="premium-staff">
      <PageHeader title="Premium sourcing" subtitle="Find a supplier and Source a product requests from customers." actions={<button className="btn-outline" onClick={() => void load()}><RefreshCw size={16} />Refresh</button>} />
      <div className="mb-4 flex flex-wrap gap-2">
        {([['board', 'Board'], ...(viewer?.canManage ? [['settings', 'Fees & payment'], ['banners', 'Banners']] : [])] as [typeof tab, string][]).map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} className={tab === k ? 'btn-primary' : 'btn-outline'}>{l}</button>))}
      </div>
      {billing?.warning && <p className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" data-testid="billing-warning">{billing.warning}</p>}
      {billing?.effective === 'free' && billing.warning && <p className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{billing.warning}</p>}
      {billing?.effective === 'free' && !billing.warning && <p className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">Source a product requests are currently free. Switch to Paid in Fees &amp; payment when Razorpay keys are ready.</p>}
      {err && <p role="alert" className="mb-4 text-sm text-rose-600">{err}</p>}
      {tab === 'board' && <>
        {viewer && !viewer.seeCustomer && <p className="mb-3 text-xs text-ink-500">Customer identity and contacts are hidden for your role.</p>}
        {viewer && !viewer.seeSupplier && <p className="mb-3 text-xs text-ink-500">Supplier identity is hidden for your role; you can still share results with the customer.</p>}
        <div className="mb-3 flex flex-wrap gap-1.5">
          {([['', 'All services'], ['FIND_SUPPLIER', 'Find a supplier'], ['SOURCE_PRODUCT', 'Source a product']] as const).map(([k, l]) => (
            <button key={k || 'all'} onClick={() => setService(k)} className={`rounded-full px-3 py-1 text-xs ${service === k ? 'bg-ink-800 text-white' : 'bg-ink-100 text-ink-600 dark:bg-ink-800'}`}>{l}{k && serviceCounts[k] ? ` (${serviceCounts[k]})` : ''}</button>))}
        </div>
        <div className="mb-4 flex flex-wrap gap-1.5">
          <button onClick={() => setFilter('')} className={`rounded-full px-3 py-1 text-xs ${!filter ? 'bg-brand-600 text-white' : 'bg-ink-100 text-ink-600 dark:bg-ink-800'}`}>Open</button>
          {Object.keys(LABEL).map((s) => <button key={s} onClick={() => setFilter(s)} className={`rounded-full px-3 py-1 text-xs ${filter === s ? 'bg-brand-600 text-white' : 'bg-ink-100 text-ink-600 dark:bg-ink-800'}`}>{LABEL[s]} {counts[s] ? `(${counts[s]})` : ''}</button>)}
        </div>
        {rows === null ? <p className="text-sm text-ink-400">Loading…</p> : filter ? <List rows={rows} onOpen={setOpen} /> : (
          <div className="grid gap-3 overflow-x-auto md:grid-cols-3 xl:grid-cols-6">
            {COLS.map((c) => (
              <div key={c} className="min-w-[200px] rounded-2xl bg-ink-100/60 p-2 dark:bg-ink-900/60">
                <p className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-ink-500">{LABEL[c]} · {rows.filter((r) => r.status === c).length}</p>
                <List rows={rows.filter((r) => r.status === c)} onOpen={setOpen} compact />
              </div>))}
          </div>)}
      </>}
      {tab === 'settings' && <FeeSettings />}
      {tab === 'banners' && <Banners />}
      {open && <Drawer id={open} onClose={() => setOpen(null)} onChange={() => void load()} />}
    </div>
  );
}

function List({ rows, onOpen, compact }: { rows: Row[]; onOpen: (id: string) => void; compact?: boolean }) {
  if (!rows.length) return <p className="px-1 py-3 text-xs text-ink-400">Nothing here.</p>;
  return <ul className="space-y-2">{rows.map((r) => (
    <li key={r.id}><button onClick={() => onOpen(r.id)} className="card w-full p-3 text-left hover:border-brand-300" data-testid="premium-card">
      <div className="flex items-center justify-between gap-2"><span className="font-mono text-xs font-semibold text-brand-700">{r.reference}</span><span className="flex gap-1">{r.billingMode === 'free' && <span className="rounded bg-emerald-50 px-1.5 text-[10px] font-semibold text-emerald-700">FREE</span>}{r.urgency === 'EXPRESS' && <span className="rounded bg-warm-50 px-1.5 text-[10px] font-semibold text-warm-600">EXPRESS</span>}</span></div>
      <p className="mt-0.5 text-[10px] font-semibold uppercase tracking-wide text-ink-400">{r.serviceTitle || (r.serviceType === 'SOURCE_PRODUCT' ? 'Source a product' : 'Find a supplier')}</p>
      <p className="mt-1 line-clamp-2 text-sm font-medium text-ink-900 dark:text-white">{r.product}</p>
      <p className="mt-1 text-xs text-ink-500">{r.customer.masked ? r.customer.name : r.customer.company || r.customer.name}{!compact && ` · ${LABEL[r.status]}`}</p>
      <p className="mt-1 text-xs text-ink-400">{r.billingMode === 'free' || r.price.total === 0 ? 'Free' : inr(r.price.total)}{r.topup ? ` · top-up ${r.topup.status.toLowerCase()}` : ''} · {when(r.createdAt)}</p>
    </button></li>))}</ul>;
}

function Drawer({ id, onClose, onChange }: { id: string; onClose: () => void; onChange: () => void }) {
  const [r, setR] = useState<Row | null>(null), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false), [edit, setEdit] = useState(false);
  useEffect(() => { staffReq<{ data: Row }>('GET', `/api/premium-sourcing/requests/${id}`).then((x) => setR(x.data)).catch((e) => setErr(e.message)); }, [id]);
  const act = async (method: string, path: string, body?: unknown) => { setBusy(true); setErr(null); try { const x = await staffReq<{ data: Row }>(method, `/api/premium-sourcing/requests/${id}${path}`, body); setR(x.data); onChange(); return true; } catch (e) { setErr((e as Error).message); return false; } finally { setBusy(false); } };
  const openFile = async (fid: string) => { const res = await fetch(`/api/premium-sourcing/requests/${id}/files/${fid}`, { headers: { authorization: `Bearer ${staffToken()}` } }); if (res.ok) window.open(URL.createObjectURL(await res.blob()), '_blank'); };
  const v = r?.viewer;
  const row = (k: string, val: string | null | undefined) => val ? <div className="flex justify-between gap-4 py-1 text-sm"><dt className="text-ink-500">{k}</dt><dd className="text-right">{val}</dd></div> : null;
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={onClose}>
      <aside className="h-full w-full max-w-xl overflow-y-auto bg-white p-5 shadow-xl dark:bg-ink-950" onClick={(e) => e.stopPropagation()} data-testid="premium-drawer">
        <div className="flex items-start justify-between gap-3"><div><p className="font-mono text-xs text-brand-700">{r?.reference}</p><h2 className="text-lg font-semibold text-ink-900 dark:text-white">{r?.product ?? 'Loading…'}</h2></div><button onClick={onClose} aria-label="Close" className="btn-ghost"><X size={18} /></button></div>
        {r && <>
          <div className="mt-2 flex flex-wrap gap-1.5"><span className="inline-block rounded-full bg-ink-100 px-2.5 py-0.5 text-xs font-medium text-ink-700">{r.serviceTitle || (r.serviceType === 'SOURCE_PRODUCT' ? 'Source a product' : 'Find a supplier')}</span><span className="inline-block rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-medium text-brand-700">{LABEL[r.status]}</span></div>
          <dl className="mt-4 divide-y divide-ink-100 dark:divide-ink-800">
            {row('Customer', r.customer.masked ? 'Hidden for your role' : [r.customer.name, r.customer.company].filter(Boolean).join(' · '))}{row('Email', r.customer.email)}{row('Mobile', r.customer.phone)}
            {row('Category', r.category)}{row('Quantity', r.quantity)}{row('Destination', r.destination)}{row('Timeline', r.deadline)}{row('Urgency', r.urgency)}{row('Reference', r.referenceUrl)}{row('Sourcing request', r.leadRef)}
            {row('Target price', r.targetPrice ? `${r.targetPrice.currency} ${r.targetPrice.amount}` : null)}{row(r.billingMode === 'free' || r.price.total === 0 ? 'Fee' : 'Paid', r.billingMode === 'free' || r.price.total === 0 ? 'Free (no payment)' : `${inr(r.price.total)} (library fee ${inr(r.price.libraryFee)}, sourcing ${inr(r.price.sourcingFee)}, GST ${r.price.gstPct}%)`)}
            {r.topup && row('Top-up', `${inr(r.topup.total)} · ${r.topup.status}`)}{row('Assigned', r.assignedToName)}
          </dl>
          {r.description && <p className="mt-3 whitespace-pre-wrap text-sm">{r.description}</p>}
          {r.specs && <p className="mt-2 whitespace-pre-wrap rounded-xl bg-ink-50 p-3 text-sm dark:bg-ink-900">{r.specs}</p>}
          {!!r.files?.length && <div className="mt-3 flex flex-wrap gap-2">{r.files.map((f) => <button key={f.id} onClick={() => void openFile(f.id)} className="btn-outline text-xs"><FileText size={14} />{f.name}</button>)}</div>}
          <div className="mt-4 flex flex-wrap gap-2">
            {r.serviceType === 'SOURCE_PRODUCT' && !r.leadId && !['AWAITING_PAYMENT', 'CANCELLED', 'REFUNDED', 'CLOSED'].includes(r.status) && <button disabled={busy} onClick={() => void act('POST', '/start-sourcing')} className="btn-primary" data-testid="start-sourcing"><Sparkles size={16} />Start sourcing request</button>}
            {r.leadId && <a href={`#/leads?id=${r.leadId}`} className="btn-outline" data-testid="open-sourcing-lead">Open {r.leadRef || 'sourcing request'}</a>}
            {((r.serviceType === 'SOURCE_PRODUCT' ? { PAID: ['IN_REVIEW', 'SOURCING'], IN_REVIEW: ['SOURCING'], SOURCING: [] } : NEXT)[r.status] ?? []).map((s) => <button key={s} disabled={busy} onClick={() => void act('POST', '/status', { status: s })} className="btn-outline">{s === 'FOUND_IN_LIBRARY' ? <Library size={16} /> : s === 'SOURCING' ? <Sparkles size={16} /> : <Search size={16} />}{LABEL[s]}</button>)}
            {r.serviceType !== 'SOURCE_PRODUCT' && v?.canShare && ['FOUND_IN_LIBRARY', 'SOURCING'].includes(r.status) && <button disabled={busy || !r.hasResult || r.topup?.status === 'DUE'} onClick={() => void act('POST', '/share')} className="btn-primary" title={r.topup?.status === 'DUE' ? 'Waiting for the top-up payment' : !r.hasResult ? 'Add supplier details first' : ''}><Share2 size={16} />Share with customer</button>}
            {((r.serviceType === 'SOURCE_PRODUCT' && ['IN_REVIEW', 'SOURCING'].includes(r.status)) || r.status === 'SUPPLIER_SHARED') && <button disabled={busy} onClick={() => void act('POST', '/close')} className="btn-outline">Close</button>}
            {v?.canManage && r.topup?.status === 'DUE' && <button disabled={busy} onClick={() => void act('POST', '/topup/waive')} className="btn-outline">Waive top-up</button>}
            {r.payments?.some((p) => p.status === 'CREATED') && <button disabled={busy} onClick={() => void act('POST', '/recheck-payment')} className="btn-outline"><CreditCard size={16} />Re-check payment</button>}
            {v?.canManage && !['AWAITING_PAYMENT', 'CANCELLED', 'REFUNDED'].includes(r.status) && <>
              <button disabled={busy} onClick={() => { const note = prompt('Refund note (shown in the log)') ?? ''; if (confirm('Mark as refunded? Use this when you returned the money outside Cashfree.')) void act('POST', '/refund', { mode: 'manual', note, confirm: true }); }} className="btn-ghost text-rose-600">Mark refunded</button>
              {r.payments?.some((p: any) => p.gateway === 'cashfree') && <button disabled={busy} onClick={() => { if (confirm(`Refund ${inr(r.price.total)} through Cashfree now? This cannot be undone.`)) void act('POST', '/refund', { mode: 'cashfree', confirm: true }); }} className="btn-ghost text-rose-600">Refund via Cashfree</button>}
              <p className="text-xs text-ink-500">Razorpay refunds are recorded manually for now — return the money in the Razorpay dashboard, then mark refunded here.</p></>}
          </div>
          {r.serviceType !== 'SOURCE_PRODUCT' && <section className="mt-6">
            <div className="flex items-center justify-between"><h3 className="font-semibold">Supplier result</h3>{v?.canEditResult && !['AWAITING_PAYMENT', 'CANCELLED', 'REFUNDED', 'CLOSED'].includes(r.status) && <button className="btn-ghost text-sm" onClick={() => setEdit(!edit)}>{edit ? 'Cancel' : r.result ? 'Edit' : 'Add supplier'}</button>}</div>
            {edit ? <ResultForm initial={r.result} onSave={async (b) => { if (await act('PUT', '/result', b)) setEdit(false); }} busy={busy} />
              : r.result ? (r.result.hidden ? <p className="mt-2 text-sm text-ink-500">A {r.result.source === 'LIBRARY' ? 'library' : 'newly sourced'} supplier is attached. Details are hidden for your role.</p>
                : <dl className="mt-2 divide-y divide-ink-100 dark:divide-ink-800">{row('Source', r.result.source === 'LIBRARY' ? 'Our library' : 'Newly sourced')}{row('Company', r.result.name)}{row('Contact', r.result.contact)}{row('Phone', r.result.phone)}{row('Email', r.result.email)}{row('WeChat', r.result.wechat)}{row('Website', r.result.website)}{row('City', r.result.city)}{row('Products', r.result.products)}{row('Notes', r.result.notes)}</dl>)
              : <p className="mt-2 text-sm text-ink-400">No supplier attached yet.</p>}
            {r.sharedAt && <p className="mt-2 flex items-center gap-1 text-xs text-emerald-700"><BadgeCheck size={14} />Shared {when(r.sharedAt)}</p>}
          </section>}
          {!!r.payments?.length && <section className="mt-6"><h3 className="font-semibold">Payments</h3><ul className="mt-2 space-y-1 text-sm">{r.payments.map((p, i) => <li key={i} className="flex justify-between gap-2"><span>{p.purpose === 'TOPUP' ? 'Top-up' : 'Fee'} · {p.status}{p.orderId ? ` · ${p.orderId}` : ''}</span><span>{p.total != null ? inr(p.total) : ''} {when(p.paidAt)}</span></li>)}</ul></section>}
          {!!r.events?.length && <section className="mt-6"><h3 className="font-semibold">Activity</h3><ol className="mt-2 space-y-1 text-xs text-ink-500">{r.events.map((e, i) => <li key={i}>{when(e.at)} · {e.kind.replace(/_/g, ' ').toLowerCase()}{e.by ? ` · ${e.by}` : ''}</li>)}</ol></section>}
        </>}
        {err && <p role="alert" className="mt-4 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
      </aside>
    </div>, document.body);
}

function ResultForm({ initial, onSave, busy }: { initial: Result | null; onSave: (b: Record<string, unknown>) => void; busy: boolean }) {
  const [src, setSrc] = useState<'LIBRARY' | 'NEW'>(initial?.source ?? 'LIBRARY'), [q, setQ] = useState(''), [hits, setHits] = useState<{ id: string; name: string; city: string | null }[]>([]);
  const [sel, setSel] = useState<{ id: string; name: string } | null>(initial?.supplierId && initial.source === 'LIBRARY' ? { id: initial.supplierId, name: initial.name ?? '' } : null);
  const [f, setF] = useState<Record<string, string>>(() => Object.fromEntries(['name', 'contact', 'phone', 'email', 'wechat', 'website', 'city', 'address', 'products', 'notes'].map((k) => [k, String((initial as any)?.[k] ?? '')])));
  const [save, setSave] = useState(false);
  useEffect(() => { if (src !== 'LIBRARY') return; const t = setTimeout(() => { staffReq<{ data: typeof hits }>('GET', `/api/premium-sourcing/suppliers?q=${encodeURIComponent(q)}`).then((x) => setHits(x.data)).catch(() => setHits([])); }, 250); return () => clearTimeout(t); }, [q, src]);
  const inp = (k: string, label: string) => <label key={k} className="block"><span className="label">{label}</span><input className="input" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>;
  return (
    <div className="mt-3 space-y-3 rounded-xl border border-ink-200 p-3 dark:border-ink-800">
      <div className="flex gap-2">{(['LIBRARY', 'NEW'] as const).map((s) => <button key={s} onClick={() => setSrc(s)} className={src === s ? 'btn-primary' : 'btn-outline'}>{s === 'LIBRARY' ? 'From our library' : 'Newly sourced'}</button>)}</div>
      {src === 'LIBRARY' && <div>
        <input className="input" placeholder="Search suppliers by name or city" value={q} onChange={(e) => setQ(e.target.value)} />
        <ul className="mt-2 max-h-48 overflow-y-auto text-sm">{hits.map((h) => <li key={h.id}><button onClick={() => { setSel(h); setF({ ...f, name: h.name }); }} className={`w-full rounded-lg px-2 py-1.5 text-left hover:bg-ink-50 dark:hover:bg-ink-900 ${sel?.id === h.id ? 'bg-brand-50 text-brand-700' : ''}`}>{h.name}{h.city ? ` · ${h.city}` : ''}</button></li>)}</ul>
        {sel && <p className="mt-1 text-xs text-ink-500">Selected: {sel.name}. Fields below override the library details for this customer only.</p>}
      </div>}
      <div className="grid gap-2 sm:grid-cols-2">{inp('name', 'Company name')}{inp('contact', 'Contact person')}{inp('phone', 'Phone')}{inp('email', 'Email')}{inp('wechat', 'WeChat')}{inp('website', 'Website')}{inp('city', 'City')}{inp('address', 'Address')}</div>
      {inp('products', 'Products / capability')}
      <label className="block"><span className="label">Notes for the customer</span><textarea className="input" rows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
      {src === 'NEW' && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />Also add this supplier to our library</label>}
      <button disabled={busy || (src === 'LIBRARY' ? !sel : !f.name.trim())} onClick={() => onSave(src === 'LIBRARY' ? { ...f, supplierId: sel!.id } : { ...f, saveToLibrary: save })} className="btn-primary"><Save size={16} />Save supplier</button>
    </div>
  );
}

type Billing = { requested: 'free' | 'paid'; effective: 'free' | 'paid'; warning: string | null; promoText?: string | null; updatedBy: string | null; updatedAt: string | null };

function FeeSettings() {
  const { session } = useApp(); const isSa = session?.role === 'SUPER_ADMIN';
  const [svc, setSvc] = useState<ServiceType>('SOURCE_PRODUCT');
  const [d, setD] = useState<{ data: Fee | null; history: Fee[]; payment: { configured: boolean; mode: string; webhookUrl: string }; billing?: Billing; services?: Record<ServiceType, { data: Fee | null; history: Fee[]; billing: Billing }> } | null>(null);
  const [f, setF] = useState({ enabled: false, libraryFee: '', sourcingFee: '', expressSurcharge: '0', gstPct: '18', pitch: '' }), [rules, setRules] = useState<{ category: string; libraryFee: string; sourcingFee: string }[]>([]);
  const [msg, setMsg] = useState<string | null>(null), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const applyFee = (v: Fee | null | undefined) => {
    if (v) { setF({ enabled: v.enabled, libraryFee: String(v.libraryFee), sourcingFee: String(v.sourcingFee), expressSurcharge: String(v.expressSurcharge), gstPct: String(v.gstPct), pitch: v.pitch ?? '' }); setRules(v.categoryRules.map((r) => ({ category: r.category, libraryFee: r.libraryFee == null ? '' : String(r.libraryFee), sourcingFee: r.sourcingFee == null ? '' : String(r.sourcingFee) }))); }
    else { setF({ enabled: false, libraryFee: '', sourcingFee: '', expressSurcharge: '0', gstPct: '18', pitch: '' }); setRules([]); }
  };
  const load = (which: ServiceType = svc) => staffReq<NonNullable<typeof d>>('GET', '/api/premium-sourcing/settings').then((x) => {
    setD(x); applyFee(x.services?.[which]?.data ?? (which === 'FIND_SUPPLIER' ? x.data : null));
  }).catch((e) => setErr(e.message));
  useEffect(() => { void load(svc); }, [svc]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => { setBusy(true); setErr(null); setMsg(null); try { const x = await staffReq<{ data: Fee }>('PUT', '/api/premium-sourcing/settings', { ...f, sourcingFee: svc === 'SOURCE_PRODUCT' ? (f.sourcingFee || f.libraryFee || '0') : f.sourcingFee, categoryRules: rules, serviceType: svc }); setMsg(`Saved as version ${x.data.id}. New requests use it; existing requests keep the price they were charged.`); void load(svc); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  const setMode = async (billingMode: 'free' | 'paid') => { setBusy(true); setErr(null); setMsg(null); try { await staffReq('PUT', '/api/premium-sourcing/billing', { billingMode, serviceType: svc }); setMsg(billingMode === 'free' ? 'Customers now raise this service for free, with no payment step.' : 'Paid mode selected. It takes effect once Razorpay keys are saved and a fee is in place; until then customers stay on Free.'); void load(svc); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  const lib = Number(f.libraryFee) || 0, gst = Number(f.gstPct) || 0;
  const b = d?.services?.[svc]?.billing ?? (svc === 'FIND_SUPPLIER' ? d?.billing : undefined);
  const history = d?.services?.[svc]?.history ?? (svc === 'FIND_SUPPLIER' ? d?.history : []);
  const title = svc === 'SOURCE_PRODUCT' ? 'Source a product' : 'Find a supplier';
  return (
    <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]" data-testid="premium-settings">
      <div className="card space-y-4 p-5">
        <div className="flex flex-wrap gap-2" data-testid="settings-service-tabs">
          {([['SOURCE_PRODUCT', 'Source a product'], ['FIND_SUPPLIER', 'Find a supplier (retired)']] as const).map(([k, l]) => (
            <button key={k} type="button" onClick={() => setSvc(k)} className={svc === k ? 'btn-primary' : 'btn-outline'}>{l}</button>))}
        </div>
        {svc === 'FIND_SUPPLIER' && <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Find a supplier is retired for new customer requests. Existing records stay on the staff board. You can review fees here, but customers can no longer raise this service.</p>}
        <div data-testid="billing-mode">
          <p className="font-medium">{title} billing</p>
          <p className="mt-1 text-xs text-ink-500">Paid uses the active payment gateway (Razorpay by default) and only goes live when keys are saved and a fee is switched on. If Paid is selected without keys, customers stay on Free so checkout never breaks.</p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            {([
              ['free', 'Free', 'No payment. Requests go straight to the staff board.'],
              ['paid', 'Paid', '₹999 (or the fee you set) collected through Razorpay before staff start work.'],
            ] as const).map(([k, label, hint]) => (
              <button key={k} type="button" disabled={!isSa || busy} data-testid={`billing-mode-${k}`} onClick={() => void setMode(k)}
                className={`rounded-xl border p-3 text-left ${b?.requested === k ? 'border-brand-500 bg-brand-50 ring-2 ring-brand-500/20' : 'border-ink-200 hover:border-brand-300'} disabled:cursor-not-allowed disabled:opacity-70`}>
                <span className="block font-semibold text-ink-800">{label}{b?.effective === k && b?.requested === k ? ' · live' : b?.requested === k && b?.effective !== k ? ' · selected' : ''}</span>
                <span className="mt-1 block text-xs text-ink-500">{hint}</span>
              </button>))}
          </div>
          {!isSa && <p className="mt-2 text-xs text-ink-500">Only the super admin can switch Free and Paid. You can still edit fees and banners.</p>}
          {b?.warning && <p role="alert" className="mt-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-900" data-testid="billing-mode-warning">{b.warning}</p>}
          {b?.effective === 'free' && b?.requested === 'paid' && <p className="mt-2 text-xs text-emerald-700">Customers still see the ₹999 fee, and can raise a request free until Razorpay keys are saved (“Payments opening soon”).</p>}
          {b?.effective === 'free' && b?.requested !== 'paid' && <p className="mt-2 text-xs text-emerald-700">Customers can raise a request without paying.</p>}
        </div>
        <label className="flex items-center justify-between gap-3"><span><span className="font-medium">Paid service on</span><span className="block text-xs text-ink-500">Needed for Paid mode, together with Razorpay keys and a fee above ₹0. Until then customers stay on Free.</span></span>
          <input type="checkbox" className="h-5 w-5" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} data-testid="premium-enabled" /></label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label><span className="label">{svc === 'SOURCE_PRODUCT' ? 'Service fee (₹, charged in Paid mode)' : 'Library fee (₹, charged upfront)'}</span><input className="input" inputMode="decimal" value={f.libraryFee} onChange={(e) => setF({ ...f, libraryFee: e.target.value })} /></label>
          {svc === 'FIND_SUPPLIER' && <label><span className="label">New-sourcing fee (₹, total)</span><input className="input" inputMode="decimal" value={f.sourcingFee} onChange={(e) => setF({ ...f, sourcingFee: e.target.value })} /></label>}
          <label><span className="label">Express surcharge (₹)</span><input className="input" inputMode="decimal" value={f.expressSurcharge} onChange={(e) => setF({ ...f, expressSurcharge: e.target.value })} /></label>
          <label><span className="label">GST %</span><input className="input" inputMode="decimal" value={f.gstPct} onChange={(e) => setF({ ...f, gstPct: e.target.value })} /></label>
        </div>
        <p className="text-xs text-ink-500">{svc === 'SOURCE_PRODUCT' ? `Currency: INR. In Paid mode customers pay this service fee (+ express, + GST). Example now: ${inr(lib + (lib * gst) / 100)} incl. GST.` : `Currency: INR. Customers pay the library fee (+ express, + GST) upfront. If you mark a request “Sourcing”, the difference to the new-sourcing fee (+ GST) becomes a top-up the customer pays before you share. Example now: ${inr(lib + (lib * gst) / 100)} incl. GST.`}</p>
        <div>
          <div className="flex items-center justify-between"><span className="label">Category tiers (optional; blank = base fee)</span><button className="btn-ghost text-xs" onClick={() => setRules([...rules, { category: '', libraryFee: '', sourcingFee: '' }])}>+ Add category</button></div>
          {rules.map((r, i) => <div key={i} className="mt-2 grid grid-cols-[1fr_7rem_7rem_auto] gap-2">
            <input className="input" placeholder="Category" value={r.category} onChange={(e) => setRules(rules.map((x, k) => k === i ? { ...x, category: e.target.value } : x))} />
            <input className="input" placeholder="Library ₹" value={r.libraryFee} onChange={(e) => setRules(rules.map((x, k) => k === i ? { ...x, libraryFee: e.target.value } : x))} />
            <input className="input" placeholder="Sourcing ₹" value={r.sourcingFee} onChange={(e) => setRules(rules.map((x, k) => k === i ? { ...x, sourcingFee: e.target.value } : x))} />
            <button className="btn-ghost" aria-label="Remove" onClick={() => setRules(rules.filter((_, k) => k !== i))}><Trash2 size={16} /></button></div>)}
        </div>
        <label className="block"><span className="label">Pitch text on the section page</span><textarea className="input" rows={3} maxLength={600} value={f.pitch} onChange={(e) => setF({ ...f, pitch: e.target.value })} /></label>
        {err && <p role="alert" className="text-sm text-rose-600">{err}</p>}{msg && <p role="status" className="text-sm text-emerald-700">{msg}</p>}
        <button disabled={busy} onClick={() => void save()} className="btn-primary"><Save size={16} />Save new fee version</button>
      </div>
      <div className="space-y-4">
        {isSa ? <GatewayKeys onChange={() => void load()} /> : <div className="card p-5 text-sm"><p className="flex items-center gap-2 font-medium"><Settings2 size={16} />Payment gateway</p>
          <p className="mt-2">Status: {d?.payment.configured ? <span className="text-emerald-700">keys set ({d.payment.mode})</span> : <span className="text-amber-700">not configured — the super admin adds the keys here</span>}</p>
          <p className="mt-2 text-xs text-ink-500">Webhook URL for the payment dashboard:</p><code className="mt-1 block break-all rounded bg-ink-50 p-2 text-xs dark:bg-ink-900">{d?.payment.webhookUrl}</code></div>}
        <div className="card p-5"><p className="font-medium">Fee history</p>
          <ul className="mt-2 space-y-2 text-xs">{(history ?? []).map((h) => <li key={h.id} className="rounded-lg bg-ink-50 p-2 dark:bg-ink-900"><b>v{h.id}</b> · {h.enabled ? 'on' : 'off'} · library {inr(h.libraryFee)} · sourcing {inr(h.sourcingFee)} · express {inr(h.expressSurcharge)} · GST {h.gstPct}%{h.categoryRules.length ? ` · ${h.categoryRules.length} tiers` : ''}<br /><span className="text-ink-500">{when(h.createdAt)}{h.createdByName ? ` · ${h.createdByName}` : ''}</span></li>)}
            {d && !(history ?? []).length && <li className="text-ink-400">No fee saved yet.</li>}</ul></div>
      </div>
    </div>
  );
}

type RzView = { source: 'settings' | 'env' | 'none'; configured: boolean; mode: 'test' | 'live'; keyId: string | null; secret: string | null; webhookSecret: string | null; updatedAt: string | null; updatedBy: string | null; unreadable: boolean; envConfigured: boolean; webhookUrl: string };
type CfView = { source: 'settings' | 'env' | 'none'; configured: boolean; mode: 'sandbox' | 'production'; appId: string | null; secret: string | null; webhookSecret: string | null; webhookUsesSecret: boolean; updatedAt: string | null; updatedBy: string | null; unreadable: boolean; envConfigured: boolean; webhookUrl: string };
type GatewayBundle = { active: 'razorpay' | 'cashfree'; razorpay: RzView; cashfree: CfView };
type GatewayLog = { provider?: string; action: string; by: string | null; at: string; detail: Record<string, unknown> | null };
const SRC: Record<RzView['source'], string> = { settings: 'Saved here', env: 'Server environment (fallback)', none: 'Not configured' };

/** Super admin only: gateway selector + keys, encrypted on the server. Secrets are write-only — the API only ever returns the last 4. */
function GatewayKeys({ onChange }: { onChange: () => void }) {
  const [g, setG] = useState<{ data: GatewayBundle; history: GatewayLog[] } | null>(null);
  const [f, setF] = useState({ mode: 'test' as 'test' | 'live', keyId: '', secretKey: '', webhookSecret: '' });
  const [cf, setCf] = useState({ mode: 'sandbox' as 'sandbox' | 'production', appId: '', secretKey: '', webhookSecret: '' });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null), [busy, setBusy] = useState(false), [copied, setCopied] = useState(false);
  const take = (x: { data: GatewayBundle; history: GatewayLog[] }) => {
    setG(x);
    setF({ mode: x.data.razorpay.mode, keyId: x.data.razorpay.source === 'settings' ? x.data.razorpay.keyId ?? '' : '', secretKey: '', webhookSecret: '' });
    setCf({ mode: x.data.cashfree.mode, appId: x.data.cashfree.source === 'settings' ? x.data.cashfree.appId ?? '' : '', secretKey: '', webhookSecret: '' });
  };
  const load = () => staffReq<{ data: GatewayBundle; history: GatewayLog[] }>('GET', '/api/premium-sourcing/gateway').then(take).catch((e) => setMsg({ ok: false, text: e.message }));
  useEffect(() => { void load(); }, []);
  const run = async (fn: () => Promise<void>) => { setBusy(true); setMsg(null); try { await fn(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } finally { setBusy(false); } };
  const rzBody = (extra: Record<string, unknown> = {}) => ({ mode: f.mode, keyId: f.keyId.trim(), ...(f.secretKey ? { secretKey: f.secretKey } : {}), ...(f.webhookSecret ? { webhookSecret: f.webhookSecret } : {}), ...extra });
  const saveRz = () => run(async () => { take(await staffReq('PUT', '/api/premium-sourcing/gateway/razorpay', rzBody())); setMsg({ ok: true, text: 'Razorpay keys saved (encrypted). Payments use these keys when Razorpay is the active gateway.' }); onChange(); });
  const testRz = () => run(async () => { const r = await staffReq<{ data: { ok: boolean; message: string } }>('POST', '/api/premium-sourcing/gateway/razorpay/test', f.keyId.trim() ? rzBody() : {}); setMsg({ ok: r.data.ok, text: r.data.message }); void staffReq<{ data: GatewayBundle; history: GatewayLog[] }>('GET', '/api/premium-sourcing/gateway').then(setG).catch(() => {}); });
  const clearRz = () => { if (!confirm('Remove the saved Razorpay keys? Payments stop (or fall back to the server environment keys, if any).')) return;
    void run(async () => { take(await staffReq('DELETE', '/api/premium-sourcing/gateway/razorpay?confirm=1')); setMsg({ ok: true, text: 'Saved Razorpay keys removed.' }); onChange(); }); };
  const setActive = (provider: 'razorpay' | 'cashfree') => run(async () => { take(await staffReq('PUT', '/api/premium-sourcing/gateway/active', { provider })); setMsg({ ok: true, text: `Active gateway is now ${provider === 'razorpay' ? 'Razorpay' : 'Cashfree'}.` }); onChange(); });
  const v = g?.data.razorpay, saved = v?.source === 'settings';
  const webhook = v?.webhookUrl ?? 'https://sourceeasy.in/api/public/payments/razorpay/webhook';
  return (
    <div className="card space-y-3 p-5 text-sm" data-testid="gateway-keys">
      <div className="flex items-center justify-between gap-2"><p className="flex items-center gap-2 font-medium"><KeyRound size={16} />Payment gateway</p>
        <div className="flex flex-wrap items-center gap-1.5">
          {v && <span className={`rounded-full px-2 py-0.5 text-xs ${v.configured ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-800'}`}>{v.configured ? 'Razorpay keys set' : 'Razorpay not configured'}</span>}
          {(v?.mode === 'test' || String(v?.keyId ?? f.keyId).startsWith('rzp_test_')) && <span data-testid="gateway-test-mode" className="rounded-full bg-sky-50 px-2 py-0.5 text-xs text-sky-800">Test mode</span>}
        </div></div>
      <div data-testid="gateway-selector">
        <p className="label">Active gateway</p>
        <div className="mt-1 grid grid-cols-2 gap-2">
          {(['razorpay', 'cashfree'] as const).map((k) => (
            <button key={k} type="button" disabled={busy} onClick={() => void setActive(k)}
              className={`rounded-xl border p-2 text-left font-medium ${g?.data.active === k ? 'border-brand-500 bg-brand-50 ring-2 ring-brand-500/20' : 'border-ink-200 hover:border-brand-300'}`}>
              {k === 'razorpay' ? 'Razorpay' : 'Cashfree'}{g?.data.active === k ? ' · active' : ''}
            </button>))}
        </div>
        <p className="mt-1 text-xs text-ink-500">Razorpay is the default. Cashfree keys and code are kept if you need to switch back.</p>
      </div>
      {v?.unreadable && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-amber-900">Saved Razorpay keys cannot be decrypted (the server secret may have changed). Enter them again.</p>}
      {v && <p className="text-xs text-ink-500">Source: {SRC[v.source]}{v.updatedBy ? ` · last saved by ${v.updatedBy}` : ''}{v.updatedAt ? ` · ${when(v.updatedAt)}` : ''}{v.secret ? ` · Key Secret ${v.secret}` : ''}{v.webhookSecret ? ` · Webhook ${v.webhookSecret}` : ''}</p>}
      <label className="block"><span className="label">Mode</span>
        <select className="input" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value as 'test' | 'live' })}>
          <option value="test">Test</option><option value="live">Live</option>
        </select></label>
      <label className="block"><span className="label">Key ID</span><input className="input" autoComplete="off" spellCheck={false} value={f.keyId} placeholder={v?.source === 'env' ? `${v.keyId} (from server env)` : 'rzp_test_… or rzp_live_…'} onChange={(e) => setF({ ...f, keyId: e.target.value })} /></label>
      <label className="block"><span className="label">Key Secret</span><input className="input" type="password" autoComplete="new-password" value={f.secretKey} placeholder={saved && v?.secret ? 'Leave blank to keep the saved key' : 'Razorpay Key Secret'} onChange={(e) => setF({ ...f, secretKey: e.target.value })} />
        <span className="mt-1 block text-xs text-ink-500">Never shown again. We store it encrypted and only display •••• last 4.</span></label>
      <label className="block"><span className="label">Webhook secret</span><input className="input" type="password" autoComplete="new-password" value={f.webhookSecret} placeholder={v?.webhookSecret ? 'Leave blank to keep the saved secret' : 'From the Razorpay dashboard webhook'} onChange={(e) => setF({ ...f, webhookSecret: e.target.value })} /></label>
      <div><span className="label">Webhook URL (paste in the Razorpay dashboard)</span>
        <div className="flex items-center gap-2"><code className="block flex-1 break-all rounded bg-ink-50 p-2 text-xs dark:bg-ink-900" data-testid="gateway-webhook-url">{webhook}</code>
          <button type="button" className="btn-ghost text-xs" onClick={() => { void navigator.clipboard.writeText(webhook); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? 'Copied' : 'Copy'}</button></div>
        <p className="mt-1 text-xs text-ink-500">Enable events <b>payment.captured</b> and <b>order.paid</b>. Use test mode keys first. Refunds are recorded manually here after you return the money in Razorpay.</p>
      </div>
      {msg && <p role={msg.ok ? 'status' : 'alert'} className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-rose-600'}`} data-testid="gateway-msg">{msg.text}</p>}
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary" disabled={busy || !f.keyId.trim() || (!f.secretKey && !(saved && v?.secret && !v.unreadable))} onClick={() => void saveRz()}><Save size={16} />{saved ? 'Save changes' : 'Save keys'}</button>
        <button className="btn-outline" disabled={busy || (!f.keyId.trim() && !v?.configured)} onClick={() => void testRz()}><BadgeCheck size={16} />Test connection</button>
        {saved && <button className="btn-ghost text-rose-600" disabled={busy} onClick={clearRz}><Trash2 size={16} />Remove keys</button>}
      </div>
      <p className="text-xs text-ink-500">Paid mode uses the active gateway. If Paid is selected without keys, customers stay on Free and can still raise a request.</p>
      <details className="rounded-xl border border-ink-100 p-3">
        <summary className="cursor-pointer text-xs font-medium text-ink-600">Cashfree keys (kept, not active unless selected)</summary>
        <div className="mt-3 space-y-2">
          <p className="text-xs text-ink-500">Status: {g?.data.cashfree.configured ? `keys set (${g.data.cashfree.mode})` : 'not configured'}{g?.data.cashfree.secret ? ` · Secret ${g.data.cashfree.secret}` : ''}</p>
          <label className="block"><span className="label">Mode</span><select className="input" value={cf.mode} onChange={(e) => setCf({ ...cf, mode: e.target.value as 'sandbox' | 'production' })}><option value="sandbox">Sandbox</option><option value="production">Production</option></select></label>
          <label className="block"><span className="label">App ID</span><input className="input" autoComplete="off" value={cf.appId} onChange={(e) => setCf({ ...cf, appId: e.target.value })} /></label>
          <label className="block"><span className="label">Secret Key</span><input className="input" type="password" autoComplete="new-password" value={cf.secretKey} onChange={(e) => setCf({ ...cf, secretKey: e.target.value })} /></label>
          <label className="block"><span className="label">Webhook secret (optional)</span><input className="input" type="password" autoComplete="new-password" value={cf.webhookSecret} onChange={(e) => setCf({ ...cf, webhookSecret: e.target.value })} /></label>
          <p className="text-xs text-ink-500">Webhook: <code className="break-all">{g?.data.cashfree.webhookUrl}</code></p>
          <div className="flex flex-wrap gap-2">
            <button className="btn-outline" disabled={busy || !cf.appId.trim() || (!cf.secretKey && !(g?.data.cashfree.source === 'settings' && g.data.cashfree.secret && !g.data.cashfree.unreadable))} onClick={() => void run(async () => { take(await staffReq('PUT', '/api/premium-sourcing/gateway/cashfree', { mode: cf.mode, appId: cf.appId.trim(), ...(cf.secretKey ? { secretKey: cf.secretKey } : {}), ...(cf.webhookSecret ? { webhookSecret: cf.webhookSecret } : {}) })); setMsg({ ok: true, text: 'Cashfree keys saved.' }); onChange(); })}>Save Cashfree keys</button>
            <button className="btn-ghost" disabled={busy} onClick={() => void run(async () => { const r = await staffReq<{ data: { ok: boolean; message: string } }>('POST', '/api/premium-sourcing/gateway/cashfree/test', cf.appId.trim() ? { mode: cf.mode, appId: cf.appId.trim(), ...(cf.secretKey ? { secretKey: cf.secretKey } : {}) } : {}); setMsg({ ok: r.data.ok, text: r.data.message }); })}>Test Cashfree</button>
          </div>
        </div>
      </details>
      {!!g?.history.length && <details className="text-xs"><summary className="cursor-pointer text-ink-500">Change log</summary>
        <ul className="mt-2 space-y-1">{g.history.map((h, i) => <li key={i}><b>{(h.provider ? `${h.provider} ` : '') + h.action.toLowerCase()}</b>{h.detail?.mode ? ` · ${String(h.detail.mode)}` : ''}{h.detail?.ok != null ? ` · ${h.detail.ok ? 'ok' : 'failed'}` : ''} · {h.by ?? '—'} · {when(h.at)}</li>)}</ul></details>}
    </div>
  );
}

function Banners() {
  const [list, setList] = useState<Banner[] | null>(null), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const load = () => staffReq<{ data: Banner[] }>('GET', '/api/premium-sourcing/banners').then((x) => setList(x.data)).catch((e) => setErr(e.message));
  useEffect(() => { void load(); }, []);
  const add = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault(); const form = e.currentTarget, fd = new FormData(form);
    for (const k of ['startsAt', 'endsAt']) fd.set(k, fromLocal(String(fd.get(k) ?? '')));
    const m = fd.get('mobile') as File | null; fd.delete('mobile'); if (m && m.size) fd.append('image', m);
    setBusy(true); setErr(null); try { await staffReq('POST', '/api/premium-sourcing/banners', fd); form.reset(); void load(); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  const patch = async (b: Banner, body: Record<string, unknown>) => { try { await staffReq('PATCH', `/api/premium-sourcing/banners/${b.id}`, body); void load(); } catch (x) { setErr((x as Error).message); } };
  return (
    <div className="space-y-4" data-testid="premium-banners-admin">
      <form onSubmit={add} className="card grid gap-3 p-5 sm:grid-cols-2">
        <p className="font-medium sm:col-span-2">Add a promo banner</p>
        <label><span className="label">Desktop image (shown 1600×400)</span><input name="image" type="file" accept="image/*" required className="input" /></label>
        <label><span className="label">Mobile image (optional, 800×400)</span><input name="mobile" type="file" accept="image/*" className="input" /></label>
        <label><span className="label">Title (alt text)</span><input name="title" maxLength={120} className="input" /></label>
        <label><span className="label">Link (optional, https:// or /path)</span><input name="link" className="input" /></label>
        <label><span className="label">Starts (IST, optional)</span><input name="startsAt" type="datetime-local" className="input" /></label>
        <label><span className="label">Ends (IST, optional)</span><input name="endsAt" type="datetime-local" className="input" /></label>
        {err && <p role="alert" className="text-sm text-rose-600 sm:col-span-2">{err}</p>}
        <button disabled={busy} className="btn-primary w-fit"><Upload size={16} />{busy ? 'Uploading…' : 'Add banner'}</button>
      </form>
      {list?.length === 0 && <p className="text-sm text-ink-400">No banners yet.</p>}
      <ul className="space-y-3">{list?.map((b, i) => (
        <li key={b.id} className="card flex flex-wrap items-center gap-4 p-3">
          <img src={b.imageUrl} alt="" className="h-16 w-64 rounded-lg object-cover" />
          <div className="min-w-[12rem] flex-1 text-sm"><p className="font-medium">{b.title || <span className="text-ink-400">Untitled</span>}{b.mobileUrl && <ImageIcon size={12} className="ml-1 inline text-ink-400" />}</p>
            <p className="text-xs text-ink-500">{b.link ?? 'No link'} · {b.startsAt ? `from ${when(b.startsAt)}` : 'now'} {b.endsAt ? `to ${when(b.endsAt)}` : ''}</p>
            <div className="mt-1 flex gap-2 text-xs"><input type="datetime-local" className="input !min-h-0 !py-1 !text-xs" defaultValue={toLocal(b.startsAt)} onBlur={(e) => void patch(b, { startsAt: fromLocal(e.target.value) })} /><input type="datetime-local" className="input !min-h-0 !py-1 !text-xs" defaultValue={toLocal(b.endsAt)} onBlur={(e) => void patch(b, { endsAt: fromLocal(e.target.value) })} /></div></div>
          <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={b.active} onChange={(e) => void patch(b, { active: e.target.checked })} />Active</label>
          <div className="flex gap-1">
            <button className="btn-ghost text-xs" disabled={i === 0} onClick={() => void patch(b, { sort: list[i - 1].sort - 1 })}>↑</button>
            <button className="btn-ghost text-xs" disabled={i === list.length - 1} onClick={() => void patch(b, { sort: list[i + 1].sort + 1 })}>↓</button>
            <button className="btn-ghost text-xs text-rose-600" onClick={async () => { if (!confirm('Delete this banner permanently?')) return; try { await staffReq('DELETE', `/api/premium-sourcing/banners/${b.id}?confirm=1`); void load(); } catch (x) { setErr((x as Error).message); } }}><Trash2 size={14} /></button>
          </div>
        </li>))}</ul>
    </div>
  );
}
