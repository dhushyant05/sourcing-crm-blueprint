import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, Check, Copy, Send, Warehouse } from 'lucide-react';
import type { PortalApi, PortalChinaWarehouse, PortalShipping } from './api';
import { ACCEPT, EXT, MAX_FILES, fmtSize, tooBig } from '../components/EnquiryForm';
import { TrackzyLogoWide } from '../components/TrackzyLogo';

// Trackzy · China Drop & Ship (customer portal). Buy on a Chinese platform, ship to our China warehouse, we deliver to India.
const field = 'min-h-[48px] w-full rounded-xl border border-ink-200 bg-white px-4 text-[16px] outline-none focus:border-brand-400 focus:ring-4 focus:ring-brand-500/10';
const btn = 'inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl px-5 font-medium transition disabled:opacity-60';
const primary = `${btn} bg-brand-600 text-white hover:bg-brand-700`;
const ghost = `${btn} border border-ink-200 text-ink-700 hover:bg-ink-50`;
const lbl = 'mb-1 block text-xs font-medium text-ink-600';
export const PLATFORMS = ['Taobao', '1688', 'Alibaba', 'AliExpress', 'Pinduoduo', 'WeChat / Direct Supplier', 'Other'];
const PREFS: [string, string][] = [['AIR', 'Air'], ['SEA', 'Sea'], ['BOTH', 'Quote both']];
export const PREF_LABEL: Record<string, string> = { AIR: 'Air', SEA: 'Sea', BOTH: 'Quote both' };
export const isDrop = (r: PortalShipping) => r.serviceType === 'CHINA_DROP_SHIP';
const UNCONFIGURED = 'Our team will share our China warehouse address and your parcel marking code as soon as you submit your request.';

function CopyBtn({ text, label, id }: { text: string; label: string; id: string }) {
  const [ok, setOk] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(text); } catch { const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); } setOk(true); setTimeout(() => setOk(false), 1800); };
  return <button type="button" onClick={() => void copy()} data-testid={id} className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-brand-300 bg-white px-3 text-xs font-semibold text-brand-700 hover:bg-brand-50">{ok ? <Check size={14} /> : <Copy size={14} />}{ok ? 'Copied' : label}</button>;
}

export function warehouseText(w: NonNullable<PortalChinaWarehouse['warehouse']>, code: string) {
  return [w.contactName && `${w.contactName} ${code}`, w.warehouseName, w.chineseAddress || w.englishAddress, w.englishAddress && w.chineseAddress ? w.englishAddress : '', [w.cityProvince, w.postalCode].filter(Boolean).join(' '), w.phone && `Tel: ${w.phone}`].filter(Boolean).join('\n');
}

/** China warehouse address + this customer's marking code, with copy buttons. */
export function WarehouseCard({ api, info }: { api: PortalApi; info?: PortalChinaWarehouse | null }) {
  const [w, setW] = useState<PortalChinaWarehouse | null>(info ?? null);
  useEffect(() => { if (info) setW(info); else void api.chinaWarehouse().then(setW).catch(() => setW(null)); }, [api, info]);
  if (!w) return null;
  return (
    <section className="rounded-2xl border border-brand-100 bg-brand-50/50 p-4 text-sm" data-testid="drop-warehouse">
      <h2 className="flex items-center gap-2 font-semibold text-ink-900"><Warehouse size={18} className="text-brand-600" />Our China warehouse</h2>
      {w.configured && w.warehouse ? <>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          {w.warehouse.warehouseName && <><dt className="text-ink-500">Warehouse</dt><dd>{w.warehouse.warehouseName}</dd></>}
          {w.warehouse.contactName && <><dt className="text-ink-500">Recipient</dt><dd>{w.warehouse.contactName} {w.markingCode}</dd></>}
          {w.warehouse.chineseAddress && <><dt className="text-ink-500">中文地址</dt><dd className="whitespace-pre-line" data-testid="drop-address-zh">{w.warehouse.chineseAddress}</dd></>}
          {w.warehouse.englishAddress && <><dt className="text-ink-500">Address (English)</dt><dd className="whitespace-pre-line">{w.warehouse.englishAddress}</dd></>}
          {w.warehouse.cityProvince && <><dt className="text-ink-500">City / province</dt><dd>{w.warehouse.cityProvince}</dd></>}
          {w.warehouse.postalCode && <><dt className="text-ink-500">Postal code</dt><dd>{w.warehouse.postalCode}</dd></>}
          {w.warehouse.phone && <><dt className="text-ink-500">Phone</dt><dd>{w.warehouse.phone}</dd></>}
        </dl>
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-white p-3">
          <span className="text-ink-600">Your parcel marking code:</span><span className="font-mono text-base font-bold text-brand-700" data-testid="drop-marking-code">{w.markingCode}</span>
          <CopyBtn text={w.markingCode} label="Copy marking code" id="drop-copy-code" />
        </div>
        <p className="mt-2 text-xs text-ink-600">{w.warehouse.markingInstructions || 'Write your marking code on the parcel and in the delivery address so we can match it to you.'}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {w.warehouse.chineseAddress && <CopyBtn text={`${w.warehouse.chineseAddress}${w.warehouse.contactName ? ` ${w.warehouse.contactName}` : ''} ${w.markingCode}`} label="复制中文地址 · Copy Chinese address" id="drop-copy-zh" />}
          <CopyBtn text={warehouseText(w.warehouse, w.markingCode)} label="Copy full address" id="drop-copy-full" />
        </div>
      </> : <>
        <p className="mt-2 text-ink-600" data-testid="drop-warehouse-unconfigured">{UNCONFIGURED}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-white p-3"><span className="text-ink-600">Your parcel marking code:</span><span className="font-mono text-base font-bold text-brand-700" data-testid="drop-marking-code">{w.markingCode}</span>
          <CopyBtn text={w.markingCode} label="Copy marking code" id="drop-copy-code" /></div>
      </>}
    </section>
  );
}

function Files({ files, setFiles }: { files: File[]; setFiles: (f: File[]) => void }) {
  const add = (l: FileList | null, setErr: (s: string | null) => void) => {
    if (!l) return; const next = [...files];
    for (const f of Array.from(l)) {
      if (next.length >= MAX_FILES) { setErr(`Up to ${MAX_FILES} files.`); break; }
      if (!EXT.includes((f.name.split('.').pop() ?? '').toLowerCase())) { setErr(`File type not allowed: ${f.name}`); continue; }
      if (tooBig(f)) { setErr(`Too large: ${f.name}`); continue; }
      next.push(f);
    }
    setFiles(next);
  };
  return <FilesInner files={files} setFiles={setFiles} add={add} />;
}
function FilesInner({ files, setFiles, add }: { files: File[]; setFiles: (f: File[]) => void; add: (l: FileList | null, e: (s: string | null) => void) => void }) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <div><span className={lbl}>Product / order screenshot or photo (up to {MAX_FILES})</span>
      <input type="file" multiple accept={ACCEPT} data-testid="drop-file-input" className="block w-full text-sm" onChange={(e) => { add(e.target.files, setErr); e.target.value = ''; }} />
      {err && <p role="alert" className="mt-1 text-xs text-rose-600">{err}</p>}
      {files.length > 0 && <ul className="mt-2 space-y-1">{files.map((x, i) => <li key={i} className="flex items-center justify-between rounded-lg border border-ink-100 px-3 py-2 text-sm"><span className="truncate">{x.name} <span className="text-xs text-ink-400">{fmtSize(x.size)}</span></span>
        <button type="button" onClick={() => setFiles(files.filter((_, j) => j !== i))} className="text-xs text-rose-600">Remove</button></li>)}</ul>}
    </div>
  );
}

export function NewDropShip({ api, done, cancel }: { api: PortalApi; done: (r: PortalShipping) => void; cancel: () => void }) {
  const [files, setFiles] = useState<File[]>([]), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false), [pref, setPref] = useState('BOTH');
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); const fd = new FormData(e.currentTarget);
    if (!String(fd.get('goods') ?? '').trim()) return setErr('Enter the product name and description.');
    if (!String(fd.get('destCity') ?? '').trim()) return setErr('Delivery city is required.');
    fd.set('kind', 'CHINA_DROP_SHIP'); fd.set('modePreference', pref);
    for (const [k, v] of [...fd.entries()]) if (v === '') fd.delete(k);
    fd.delete('files'); files.forEach((x) => fd.append('files', x, x.name)); setErr(null); setBusy(true);
    try { done(await api.createShipping(fd)); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="space-y-4" data-testid="portal-drop-form">
      <button type="button" onClick={cancel} className="inline-flex items-center gap-1 text-sm text-ink-500"><ArrowLeft size={16} />Back</button>
      <div className="flex flex-wrap items-center gap-4" data-testid="portal-drop-form-head">
        <span className="inline-flex items-center rounded-2xl border border-ink-100 bg-white px-3 py-1.5 shadow-sm"><TrackzyLogoWide className="h-12 sm:h-14" /></span>
        <div><span className="inline-flex rounded-full bg-brand-600 px-2.5 py-0.5 text-xs font-semibold text-white">Trackzy · China Drop &amp; Ship</span>
        <h1 className="mt-2 text-xl font-semibold text-ink-900">New China Drop &amp; Ship request</h1>
        <p className="mt-1 text-sm text-ink-500">Buy from Taobao, 1688, Alibaba, or AliExpress — ship to our China warehouse and we'll deliver it to India.</p></div>
      </div>
      <WarehouseCard api={api} />
      <div><label className={lbl} htmlFor="d-platform">Platform bought from *</label>
        <select id="d-platform" name="sourcePlatform" className={field} required defaultValue=""><option value="" disabled>Choose platform</option>{PLATFORMS.map((p) => <option key={p} value={p}>{p}</option>)}</select></div>
      <div className="grid grid-cols-2 gap-3">
        <div><label className={lbl} htmlFor="d-trk">China tracking number (optional)</label><input id="d-trk" name="chinaTrackingNumber" className={field} placeholder="Add later if not shipped yet" /></div>
        <div><label className={lbl} htmlFor="d-cour">China courier (optional)</label><input id="d-cour" name="chinaCourier" className={field} placeholder="SF, YTO, ZTO…" /></div>
      </div>
      <div><label className={lbl} htmlFor="d-ref">Order / reference number (optional)</label><input id="d-ref" name="orderReference" className={field} /></div>
      <div><label className={lbl} htmlFor="d-goods">Product name &amp; description *</label><textarea id="d-goods" name="goods" rows={3} required className={`${field} py-3`} /></div>
      <div className="grid grid-cols-3 gap-3">
        <div><label className={lbl} htmlFor="d-qty">Quantity</label><input id="d-qty" name="quantity" inputMode="decimal" className={field} /></div>
        <div><label className={lbl} htmlFor="d-pk">Boxes</label><input id="d-pk" name="packages" inputMode="numeric" className={field} /></div>
        <div><label className={lbl} htmlFor="d-kg">Est. weight (kg)</label><input id="d-kg" name="weightKg" inputMode="decimal" className={field} /></div>
      </div>
      <div><span className={lbl}>Shipping mode preference</span>
        <div role="radiogroup" aria-label="Shipping mode preference" className="grid grid-cols-3 gap-2">{PREFS.map(([k, t]) => <button key={k} type="button" role="radio" aria-checked={pref === k} onClick={() => setPref(k)} data-testid={`drop-pref-${k}`}
          className={`min-h-[44px] rounded-xl border px-3 text-sm font-medium ${pref === k ? 'border-brand-500 bg-brand-50 text-brand-800' : 'border-ink-200 text-ink-600'}`}>{t}</button>)}</div></div>
      <fieldset className="space-y-3"><legend className="mb-1 text-sm font-semibold text-ink-800">Delivery in India</legend>
        <div className="grid grid-cols-2 gap-3">
          <div><label className={lbl} htmlFor="d-dc">City *</label><input id="d-dc" name="destCity" required className={field} /></div>
          <div><label className={lbl} htmlFor="d-dp">Pincode</label><input id="d-dp" name="destPincode" inputMode="numeric" className={field} /></div>
        </div>
        <div><label className={lbl} htmlFor="d-da">Address</label><textarea id="d-da" name="destAddress" rows={2} className={`${field} py-3`} /></div>
      </fieldset>
      <Files files={files} setFiles={setFiles} />
      <div><label className={lbl} htmlFor="d-note">Special notes (fragile, battery/liquid, consolidate parcels…)</label><textarea id="d-note" name="customerNote" rows={2} className={`${field} py-3`} /></div>
      {err && <p role="alert" className="text-sm text-rose-600">{err}</p>}
      <button disabled={busy} className={`${primary} w-full`} data-testid="drop-submit"><Send size={16} />{busy ? 'Sending…' : 'Send China Drop & Ship request'}</button>
      <button type="button" onClick={cancel} className={`${ghost} w-full`}>Cancel</button>
    </form>
  );
}

/** Detail section for a China Drop & Ship request: badge info, warehouse, receipt and tracking update. */
export function DropShipDetail({ api, r, onChange }: { api: PortalApi; r: PortalShipping; onChange: (r: PortalShipping) => void }) {
  const d = r.dropShip!;
  const [trk, setTrk] = useState(d.chinaTrackingNumber ?? ''), [cour, setCour] = useState(d.chinaCourier ?? ''), [ref, setRef] = useState(d.orderReference ?? '');
  const [msg, setMsg] = useState<string | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => { setTrk(d.chinaTrackingNumber ?? ''); setCour(d.chinaCourier ?? ''); setRef(d.orderReference ?? ''); }, [d.chinaTrackingNumber, d.chinaCourier, d.orderReference]);
  const info: PortalChinaWarehouse = { configured: d.warehouseConfigured, warehouse: d.warehouse, markingCode: d.markingCode, notice: null };
  const save = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setMsg(null);
    try { onChange(await api.updateDropTracking(r.id, { chinaTrackingNumber: trk, chinaCourier: cour, orderReference: ref })); setMsg('Saved.'); } catch (x) { setMsg((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-4" data-testid="drop-detail">
      <section className="rounded-2xl border border-ink-100 bg-white p-4 text-sm">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center rounded-xl border border-ink-100 bg-white px-2 py-1 shadow-sm"><TrackzyLogoWide className="h-9" /></span>
          <span className="inline-flex rounded-full bg-brand-600 px-2.5 py-0.5 text-xs font-semibold text-white" data-testid="drop-badge">Trackzy · China Drop &amp; Ship</span>
        </div>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          <dt className="text-ink-500">Platform</dt><dd>{d.sourcePlatform ?? '—'}</dd>
          <dt className="text-ink-500">Marking code</dt><dd className="font-mono font-semibold text-brand-700">{d.markingCode}</dd>
          <dt className="text-ink-500">China tracking</dt><dd>{d.chinaTrackingNumber ?? 'Not added yet'}{d.chinaCourier ? ` · ${d.chinaCourier}` : ''}</dd>
          {d.orderReference && <><dt className="text-ink-500">Order reference</dt><dd>{d.orderReference}</dd></>}
          {d.modePreference && <><dt className="text-ink-500">Mode preference</dt><dd>{PREF_LABEL[d.modePreference] ?? d.modePreference}</dd></>}
          <dt className="text-ink-500">China warehouse</dt><dd data-testid="drop-receipt">{d.received ? `Received${d.warehouseReceivedAt ? ` on ${new Date(d.warehouseReceivedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })}` : ''}` : 'Waiting for your parcel'}</dd>
          {d.actualWeightKg != null && <><dt className="text-ink-500">Actual weight</dt><dd>{d.actualWeightKg} kg</dd></>}
          {d.actualDimensionsCm && <><dt className="text-ink-500">Dimensions</dt><dd>{d.actualDimensionsCm} cm</dd></>}
        </dl>
      </section>
      <WarehouseCard api={api} info={info} />
      {d.canUpdateTracking && <form onSubmit={save} className="space-y-3 rounded-2xl border border-ink-100 bg-white p-4" data-testid="drop-tracking-form">
        <h2 className="font-semibold text-ink-900">{d.chinaTrackingNumber ? 'Update' : 'Add'} China tracking number</h2>
        <p className="text-xs text-ink-500">Paste the tracking number once the Chinese seller ships your parcel to our warehouse.</p>
        <div className="grid grid-cols-2 gap-3">
          <div><label className={lbl} htmlFor="dt-trk">China tracking number</label><input id="dt-trk" value={trk} onChange={(e) => setTrk(e.target.value)} className={field} /></div>
          <div><label className={lbl} htmlFor="dt-cour">China courier</label><input id="dt-cour" value={cour} onChange={(e) => setCour(e.target.value)} className={field} /></div>
        </div>
        <div><label className={lbl} htmlFor="dt-ref">Order / reference number</label><input id="dt-ref" value={ref} onChange={(e) => setRef(e.target.value)} className={field} /></div>
        <button disabled={busy} className={primary} data-testid="drop-tracking-save">{busy ? 'Saving…' : 'Save tracking'}</button>
        {msg && <p role="status" className="text-sm text-ink-600">{msg}</p>}
      </form>}
    </div>
  );
}
