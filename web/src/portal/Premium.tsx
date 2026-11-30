import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, BadgeCheck, CheckCircle2, CreditCard, FileText, ImagePlus, Library, Mail, Plus, Sparkles, X } from 'lucide-react';
import { ApiError, cashfreeCheckout, inr, isFree as serviceIsFree, premiumPortal, serviceOf, signup, type PremiumInfo, type PremiumPrice, type PremiumRequest, type ServiceType, type SignupStatus } from '../premium/api';
import { FreePromo, PremiumBanners } from '../premium/Banners';

const field = 'min-h-[48px] w-full rounded-xl border border-ink-200 bg-white px-4 text-[16px] outline-none focus:border-brand-400 focus:ring-4 focus:ring-brand-500/10';
const area = 'w-full rounded-xl border border-ink-200 bg-white px-4 py-3 text-[16px] outline-none focus:border-brand-400 focus:ring-4 focus:ring-brand-500/10';
const btn = 'inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl px-5 font-medium transition disabled:opacity-60';
const primary = `${btn} bg-brand-600 text-white hover:bg-brand-700`;
const ghost = `${btn} border border-ink-200 text-ink-700 hover:bg-ink-50`;
const when = (s: string | null | undefined) => (s ? new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) + ' IST' : '');
const TONE: Record<string, string> = { AWAITING_PAYMENT: 'bg-amber-50 text-amber-800', SUPPLIER_SHARED: 'bg-emerald-50 text-emerald-800', CLOSED: 'bg-ink-100 text-ink-600', REFUNDED: 'bg-ink-100 text-ink-600', CANCELLED: 'bg-ink-100 text-ink-500' };
const Pill = ({ r }: { r: PremiumRequest }) => <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${TONE[r.status] ?? 'bg-brand-50 text-brand-700'}`}>{r.statusLabel}</span>;
const Lbl = ({ htmlFor, children }: { htmlFor: string; children: string }) => <label htmlFor={htmlFor} className="mb-1 block text-xs font-medium text-ink-600">{children}</label>;

async function payNow(id: string, purpose: 'INITIAL' | 'TOPUP') {
  const p = await premiumPortal.pay(id, purpose);
  await cashfreeCheckout(p.paymentSessionId, p.mode);
}

export function PremiumList({ go }: { go: (h: string) => void }) {
  const [d, setD] = useState<{ info: PremiumInfo; requests: PremiumRequest[] } | null>(null), [err, setErr] = useState<string | null>(null);
  useEffect(() => { premiumPortal.home().then(setD).catch((e) => setErr((e as Error).message)); }, []);
  return (
    <div className="space-y-4" data-testid="premium-list">
      <button onClick={() => go('#/')} className="inline-flex items-center gap-1 text-sm text-ink-500"><ArrowLeft size={16} />My requests</button>
      <div className="flex items-center justify-between gap-3">
        <div><h1 className="text-xl font-semibold text-ink-900">My premium requests</h1><p className="text-sm text-ink-500">Find a supplier and Source a product requests.</p></div>
        {d?.info.enabled && <div className="flex flex-wrap gap-2">
          <button onClick={() => go('#/premium/new/find-supplier')} className={primary} data-testid="premium-new"><Plus size={18} />Find a supplier</button>
          <button onClick={() => go('#/premium/new/source-product')} className={ghost} data-testid="premium-new-source"><Plus size={18} />Source a product</button>
        </div>}
      </div>
      {d && <FreePromo promo={d.info.promo} />}
      {d && d.info.banners.length > 0 && <PremiumBanners banners={d.info.banners} />}
      {err && <p role="alert" className="text-sm text-rose-600">{err}</p>}
      {d && !d.requests.length && <div className="rounded-2xl border border-dashed border-ink-200 p-8 text-center text-sm text-ink-500">No premium requests yet.</div>}
      <ul className="space-y-3">{d?.requests.map((r) => (
        <li key={r.id}><button onClick={() => go(`#/premium/${r.id}`)} className="w-full rounded-2xl border border-ink-100 bg-white p-4 text-left shadow-sm hover:border-brand-200">
          <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">{r.serviceTitle || (r.serviceType === 'SOURCE_PRODUCT' ? 'Source a product' : 'Find a supplier')}</p>
          <div className="flex items-start justify-between gap-3"><div><p className="text-xs text-ink-400">{r.reference} · {when(r.createdAt)}</p><p className="font-medium text-ink-900">{r.product}</p></div><Pill r={r} /></div>
          <p className="mt-2 text-sm text-ink-500">{r.billingMode === 'free' || r.price.total === 0 ? (r.status === 'IN_REVIEW' ? 'Free — in review' : 'Free') : `${inr(r.price.total)} incl. GST`}{r.topup ? ` · top-up ${inr(r.topup.total)} (${r.topup.status.toLowerCase()})` : ''}</p>
        </button></li>))}</ul>
    </div>
  );
}

export function PremiumNew({ go, service }: { go: (h: string) => void; service?: ServiceType }) {
  const [contact, setContact] = useState<{ email: string | null; phone: string }>({ email: null, phone: '' });
  const [info, setInfo] = useState<PremiumInfo | null>(null), [cat, setCat] = useState(''), [urg, setUrg] = useState('STANDARD');
  const [price, setPrice] = useState<(PremiumPrice & { topUpIfNewSourcing: { total: number } }) | null>(null);
  const [files, setFiles] = useState<File[]>([]), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  useEffect(() => { premiumPortal.home().then((d) => { setInfo(d.info); setContact(d.contact); }).catch((e) => setErr((e as Error).message)); }, []);
  const svc = serviceOf(info, service ?? 'FIND_SUPPLIER');
  const isFree = serviceIsFree(svc);
  useEffect(() => { if (!info || (svc && !svc.enabled)) return; const t = setTimeout(() => { premiumPortal.quote(cat, urg, service ?? 'FIND_SUPPLIER').then(setPrice).catch(() => setPrice(null)); }, 250); return () => clearTimeout(t); }, [info, cat, urg, service]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); if (!isFree && !price) return;
    const fd = new FormData(e.currentTarget); fd.set('category', cat); fd.set('urgency', urg); fd.set('expectedTotal', String(isFree ? 0 : price!.total)); fd.set('serviceType', service ?? 'FIND_SUPPLIER');
    fd.delete('files'); for (const f of files) fd.append('files', f);
    setBusy(true); setErr(null);
    try { const r = await premiumPortal.create(fd); if (r.canPay) await payNow(r.id, 'INITIAL'); go(`#/premium/${r.id}`); }
    catch (x) { setErr(x instanceof ApiError && x.code === 'fee_changed' ? 'The fee was just updated. Please check the new amount and try again.' : (x as Error).message); if (x instanceof ApiError && x.code === 'fee_changed') void premiumPortal.quote(cat, urg, service ?? 'FIND_SUPPLIER').then(setPrice); }
    finally { setBusy(false); }
  };
  if (!service) return (
    <div className="space-y-4" data-testid="premium-choose">
      <button type="button" onClick={() => go('#/premium')} className="inline-flex items-center gap-1 text-sm text-ink-500"><ArrowLeft size={16} />My premium requests</button>
      <h1 className="text-xl font-semibold text-ink-900">Choose a premium service</h1>
      <p className="text-sm text-ink-500">Both are premium services, currently free for a limited time.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <button type="button" onClick={() => go('#/premium/new/find-supplier')} className="rounded-2xl border border-ink-100 bg-white p-5 text-left shadow-sm hover:border-brand-300" data-testid="choose-find-supplier"><p className="font-semibold text-ink-900">Find a supplier</p><p className="mt-1 text-sm text-ink-500">We match a manufacturer contact from our library, or find a new one.</p></button>
        <button type="button" onClick={() => go('#/premium/new/source-product')} className="rounded-2xl border border-ink-100 bg-white p-5 text-left shadow-sm hover:border-brand-300" data-testid="choose-source-product"><p className="font-semibold text-ink-900">Source a product</p><p className="mt-1 text-sm text-ink-500">We source and procure a specific product, then quote it in your portal.</p></button>
      </div>
    </div>
  );
  if (info && svc && !svc.enabled) return <div className="space-y-4"><button onClick={() => go('#/premium')} className="inline-flex items-center gap-1 text-sm text-ink-500"><ArrowLeft size={16} />Back</button><p className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900">This service opens soon.</p></div>;
  const source = service === 'SOURCE_PRODUCT';
  return (
    <form onSubmit={submit} className="space-y-5" data-testid="premium-form" data-service={service}>
      <button type="button" onClick={() => go('#/premium')} className="inline-flex items-center gap-1 text-sm text-ink-500"><ArrowLeft size={16} />My premium requests</button>
      <div><h1 className="text-xl font-semibold text-ink-900">{source ? 'Source a product' : 'Find a supplier'}</h1><p className="text-sm text-ink-500">{svc?.pitch || (source ? 'Tell us the product to source and procure. We send a quote through the usual order flow. Supplier identity stays with our team.' : 'We find the right supplier and share their details with you.')}</p></div>
      {svc && <FreePromo promo={svc.promo} />}
      {info && info.banners.length > 0 && <PremiumBanners banners={info.banners} />}
      <div className="space-y-4 rounded-2xl border border-ink-100 bg-white p-4 sm:p-5">
        <div><Lbl htmlFor="ps-product">Product name *</Lbl><input id="ps-product" name="product" required maxLength={300} placeholder="e.g. 750 ml stainless steel bottle" className={field} /></div>
        <div><Lbl htmlFor="ps-desc">Description</Lbl><textarea id="ps-desc" name="description" rows={3} maxLength={3000} placeholder="What it is used for, quality level, branding…" className={area} /></div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><Lbl htmlFor="ps-cat">Category</Lbl><input id="ps-cat" list="ps-cats" value={cat} onChange={(e) => setCat(e.target.value)} maxLength={120} placeholder="e.g. Kitchenware" className={field} />
            <datalist id="ps-cats">{info?.fee?.categories.map((c) => <option key={c} value={c} />)}</datalist></div>
          <div><Lbl htmlFor="ps-qty">Quantity / MOQ</Lbl><input id="ps-qty" name="quantity" maxLength={80} placeholder="e.g. 5,000 pcs" className={field} /></div>
        </div>
        <div><Lbl htmlFor="ps-specs">Specifications</Lbl><textarea id="ps-specs" name="specs" rows={3} maxLength={3000} placeholder="Size, material, colour, certifications, packaging…" className={area} /></div>
        <div className="grid gap-4 sm:grid-cols-3">
          <div><Lbl htmlFor="ps-price">Target price (optional)</Lbl><input id="ps-price" name="targetPrice" inputMode="decimal" placeholder="per unit" className={field} /></div>
          <div><Lbl htmlFor="ps-cur">Currency</Lbl><select id="ps-cur" name="targetCurrency" className={field}><option>INR</option><option>USD</option><option>CNY</option></select></div>
          <div><Lbl htmlFor="ps-dest">Destination</Lbl><input id="ps-dest" name="destination" maxLength={200} placeholder="City, country" className={field} /></div>
        </div>
        {source && <div><Lbl htmlFor="ps-ref">Reference link</Lbl><input id="ps-ref" name="referenceUrl" type="url" maxLength={500} placeholder="https://example.com/product" className={field} /></div>}
        <div className="grid gap-4 sm:grid-cols-2">
          <div><Lbl htmlFor="ps-time">Timeline</Lbl><input id="ps-time" name="timeline" maxLength={120} placeholder="e.g. Need samples in 3 weeks" className={field} /></div>
          <div><span className="mb-1 block text-xs font-medium text-ink-600">Urgency</span>
            <div className="grid grid-cols-2 gap-2">{[['STANDARD', 'Standard'], ['EXPRESS', 'Express']].map(([k, l]) => (
              <button type="button" key={k} onClick={() => setUrg(k)} className={`min-h-[48px] rounded-xl border text-sm font-medium ${urg === k ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-ink-200 text-ink-600'}`}>{l}{k === 'EXPRESS' && info?.fee?.expressSurcharge ? ` (+${inr(info.fee.expressSurcharge)})` : ''}</button>))}</div></div>
        </div>
        <div><span className="mb-1 block text-xs font-medium text-ink-600">Reference images or files (up to 5)</span>
          <label className="flex min-h-[48px] cursor-pointer items-center gap-2 rounded-xl border border-dashed border-ink-300 px-4 text-sm text-ink-600 hover:bg-ink-50"><ImagePlus size={18} />Add photos, drawings or PDFs
            <input type="file" multiple accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx" className="hidden" onChange={(e) => setFiles([...files, ...Array.from(e.target.files ?? [])].slice(0, 5))} /></label>
          {files.length > 0 && <ul className="mt-2 flex flex-wrap gap-2">{files.map((f, i) => <li key={i} className="inline-flex items-center gap-1 rounded-lg bg-ink-50 px-2 py-1 text-xs"><FileText size={12} />{f.name}<button type="button" aria-label="Remove" onClick={() => setFiles(files.filter((_, k) => k !== i))}><X size={12} /></button></li>)}</ul>}</div>
      </div>
      <div className="space-y-3 rounded-2xl border border-ink-100 bg-white p-4 sm:p-5">
        <p className="text-sm font-medium text-ink-800">{source ? 'We will update you at' : 'We will send the supplier details to'}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><Lbl htmlFor="ps-email">Email</Lbl><input id="ps-email" name="email" type="email" required key={contact.email ?? ''} defaultValue={contact.email ?? ''} className={field} /></div>
          <div><Lbl htmlFor="ps-phone">Mobile</Lbl><input id="ps-phone" value={contact.phone} readOnly className={`${field} bg-ink-50 text-ink-500`} /></div>
        </div>
      </div>
      <div className="rounded-2xl border border-brand-100 bg-brand-50/60 p-4 sm:p-5" data-testid="premium-fee">
        {isFree ? (
          <>
            <p className="text-sm font-medium text-ink-800">Fee</p>
            <p className="mt-1 text-2xl font-semibold text-ink-900">Free</p>
            <p className="mt-1 text-sm text-ink-600">{svc?.promo || 'Premium · Free for a limited time'}. No payment is needed today.</p>
          </>
        ) : <>
          <p className="text-sm font-medium text-ink-800">Fee</p>
          {price ? <>
            <dl className="mt-2 space-y-1 text-sm text-ink-700">
              <div className="flex justify-between"><dt className="flex items-center gap-1.5"><Library size={14} />{source ? 'Sourcing fee' : 'Supplier search (from our library)'}</dt><dd>{inr(price.libraryFee)}</dd></div>
              {price.express > 0 && <div className="flex justify-between"><dt>Express handling</dt><dd>{inr(price.express)}</dd></div>}
              <div className="flex justify-between"><dt>GST {price.gstPct}%</dt><dd>{inr(price.gst)}</dd></div>
              <div className="flex justify-between border-t border-brand-100 pt-1 text-base font-semibold text-ink-900"><dt>Pay now</dt><dd>{inr(price.total)}</dd></div>
            </dl>
            {!source && price.topUpIfNewSourcing.total > 0 && <p className="mt-2 flex gap-1.5 text-xs text-ink-500"><Sparkles size={14} className="shrink-0" />If no library supplier fits and we source a new one, a top-up of {inr(price.topUpIfNewSourcing.total)} (incl. GST) is asked before we share the details.</p>}
          </> : <p className="mt-1 text-sm text-ink-500">Calculating…</p>}
        </>}
      </div>
      {err && <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
      <button disabled={busy || (!isFree && !price)} className={`${primary} w-full`} data-testid="premium-pay">{isFree
        ? <><Sparkles size={18} />{busy ? 'Sending request…' : 'Submit request'}</>
        : <><CreditCard size={18} />{busy ? 'Opening secure payment…' : price ? `Pay ${inr(price.total)} securely` : 'Pay'}</>}</button>
      {!isFree && <p className="text-center text-xs text-ink-400">Payments are processed by Cashfree. Source Easy never sees your card or UPI details.</p>}
    </form>
  );
}

export function PremiumDetail({ id, go }: { id: string; go: (h: string) => void }) {
  const [r, setR] = useState<PremiumRequest | null>(null), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const paid = /paid=1/.test(location.hash);
  useEffect(() => { premiumPortal.get(id).then(setR).catch((e) => setErr((e as Error).message)); }, [id]);
  useEffect(() => { const h = (e: Event) => { if ((e as CustomEvent).detail === id) void premiumPortal.get(id).then(setR); }; addEventListener('portal-change', h); return () => removeEventListener('portal-change', h); }, [id]);
  const run = async (f: () => Promise<unknown>) => { setBusy(true); setErr(null); try { await f(); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); } };
  if (!r) return <p className="text-sm text-ink-400">{err ?? 'Loading…'}</p>;
  const row = (k: string, v: string | null | undefined) => v ? <div className="flex justify-between gap-4 py-1.5 text-sm"><dt className="text-ink-500">{k}</dt><dd className="text-right text-ink-800">{v}</dd></div> : null;
  return (
    <div className="space-y-4" data-testid="premium-detail">
      <button onClick={() => go('#/premium')} className="inline-flex items-center gap-1 text-sm text-ink-500"><ArrowLeft size={16} />My premium requests</button>
      {paid && r.paid && <div role="status" className="flex items-center gap-2 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800"><CheckCircle2 size={16} />Payment received. Our team is on it.</div>}
      <div className="rounded-2xl border border-ink-100 bg-white p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3"><div><p className="text-xs text-ink-400">{r.serviceTitle || (r.serviceType === 'SOURCE_PRODUCT' ? 'Source a product' : 'Find a supplier')} · {r.reference} · {when(r.createdAt)}</p><h1 className="text-lg font-semibold text-ink-900">{r.product}</h1></div><Pill r={r} /></div>
        <dl className="mt-3 divide-y divide-ink-50">{row('Category', r.category)}{row('Quantity', r.quantity)}{row('Destination', r.destination)}{row('Timeline', r.deadline)}{row('Urgency', r.urgency === 'EXPRESS' ? 'Express' : 'Standard')}
          {row('Target price', r.targetPrice ? `${r.targetPrice.currency} ${r.targetPrice.amount}` : null)}{row('Reference', r.referenceUrl)}{row('Sourcing request', r.sourcingReference)}{row(r.billingMode === 'free' || r.price.total === 0 ? 'Fee' : 'Paid', r.billingMode === 'free' || r.price.total === 0 ? 'Premium · Free for a limited time' : `${inr(r.price.total)} incl. GST${r.paid ? '' : ' (not paid yet)'}`)}
          {r.topup && row('New-sourcing top-up', `${inr(r.topup.total)} · ${r.topup.status === 'DUE' ? 'due' : r.topup.status.toLowerCase()}`)}</dl>
        {r.specs && <p className="mt-3 whitespace-pre-wrap rounded-xl bg-ink-50 p-3 text-sm text-ink-700">{r.specs}</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          {r.canPay && <button disabled={busy} onClick={() => run(() => payNow(r.id, 'INITIAL'))} className={primary} data-testid="premium-pay-again"><CreditCard size={18} />Pay {inr(r.price.total)}</button>}
          {r.canPayTopup && <button disabled={busy} onClick={() => run(() => payNow(r.id, 'TOPUP'))} className={primary}><CreditCard size={18} />Pay top-up {inr(r.topup!.total)}</button>}
          {r.canCancel && <button disabled={busy} onClick={() => run(async () => setR(await premiumPortal.cancel(r.id)))} className={ghost}>Cancel request</button>}
        </div>
      </div>
      {r.result ? (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 sm:p-5" data-testid="premium-result">
          <p className="flex items-center gap-2 font-semibold text-emerald-900"><BadgeCheck size={18} />Your supplier{r.result.source === 'LIBRARY' ? ' (from our library)' : ''}</p>
          <dl className="mt-2 divide-y divide-emerald-100">{row('Company', r.result.name)}{row('Contact', r.result.contact)}{row('Phone', r.result.phone)}{row('Email', r.result.email)}{row('WeChat', r.result.wechat)}{row('Website', r.result.website)}{row('City', r.result.city)}{row('Address', r.result.address)}{row('Products', r.result.products)}</dl>
          {r.result.notes && <p className="mt-2 whitespace-pre-wrap text-sm text-ink-700">{r.result.notes}</p>}
          <p className="mt-3 text-xs text-ink-500">Shared {when(r.sharedAt)}.</p>
        </div>
      ) : (r.paid || r.billingMode === 'free') && r.serviceType !== 'SOURCE_PRODUCT' && <div className="rounded-2xl border border-dashed border-ink-200 p-4 text-sm text-ink-500">Supplier details will appear here once our team shares them. We also email you.</div>}
      {r.serviceType === 'SOURCE_PRODUCT' && r.sourcingReference && <div className="rounded-2xl border border-brand-100 bg-brand-50/50 p-4 text-sm text-brand-900">Your sourcing request {r.sourcingReference} is on the usual quote and order board. Watch My requests for the quote — supplier identity stays with our team.</div>}
      {!!r.timeline?.length && <div className="rounded-2xl border border-ink-100 bg-white p-4"><p className="mb-2 text-sm font-medium text-ink-800">Timeline</p><ol className="space-y-2">{r.timeline.map((t, i) => <li key={i} className="flex gap-3 text-sm"><span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-brand-400" /><span><span className="block text-ink-800">{t.text}</span><span className="text-xs text-ink-400">{when(t.at)}</span></span></li>)}</ol></div>}
      {err && <p role="alert" className="text-sm text-rose-600">{err}</p>}
    </div>
  );
}

/** New-customer registration: email verified by a one-time code (mobile collected; verified later when switched on). */
export function Register({ status, onDone, onCancel }: { status: SignupStatus; onDone: () => void; onCancel: () => void }) {
  const [step, setStep] = useState<'details' | 'code'>('details'), [form, setForm] = useState({ name: '', company: '', city: '', email: '', phone: '', password: '', again: '' });
  const [code, setCode] = useState(''), [wait, setWait] = useState(0), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null), [note, setNote] = useState<string | null>(null);
  useEffect(() => { if (wait <= 0) return; const t = setTimeout(() => setWait(wait - 1), 1000); return () => clearTimeout(t); }, [wait]);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  const send = async () => { setBusy(true); setErr(null); try { const r = await signup.generate(form.email); setWait(r.resendInSec); setStep('code'); setNote(`We sent a ${status.codeLength}-digit code to ${form.email}. It is valid for ${status.validityMinutes} minutes.`); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); } };
  const details = (e: FormEvent) => { e.preventDefault(); if (form.password.length < 8) return setErr('Use a password of at least 8 characters.'); if (form.password !== form.again) return setErr('The passwords do not match.'); void send(); };
  const finish = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { const v = await signup.verify(form.email, code); await signup.register({ ...form, emailTicket: v.ticket }); onDone(); }
    catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <div data-testid="portal-register">
      <h1 className="text-2xl font-semibold text-ink-900">Create your account</h1>
      <p className="mb-6 mt-1 text-sm text-ink-500">New to Source Easy? Register once with your email and mobile. After that you sign in with your password.</p>
      {step === 'details' ? (
        <form onSubmit={details} className="space-y-4">
          <div><Lbl htmlFor="r-name">Your name *</Lbl><input id="r-name" required value={form.name} onChange={set('name')} autoComplete="name" className={field} /></div>
          <div className="grid gap-4 sm:grid-cols-2"><div><Lbl htmlFor="r-co">Company</Lbl><input id="r-co" value={form.company} onChange={set('company')} autoComplete="organization" className={field} /></div>
            <div><Lbl htmlFor="r-city">City</Lbl><input id="r-city" value={form.city} onChange={set('city')} className={field} /></div></div>
          <div><Lbl htmlFor="r-email">Email *</Lbl><input id="r-email" type="email" required value={form.email} onChange={set('email')} autoComplete="email" className={field} /></div>
          <div><Lbl htmlFor="r-phone">Mobile number *</Lbl><input id="r-phone" type="tel" required value={form.phone} onChange={set('phone')} autoComplete="tel" placeholder="98765 43210" className={field} /></div>
          <div className="grid gap-4 sm:grid-cols-2"><div><Lbl htmlFor="r-pw">Password *</Lbl><input id="r-pw" type="password" required minLength={8} value={form.password} onChange={set('password')} autoComplete="new-password" className={field} /></div>
            <div><Lbl htmlFor="r-pw2">Password again *</Lbl><input id="r-pw2" type="password" required minLength={8} value={form.again} onChange={set('again')} autoComplete="new-password" className={field} /></div></div>
          {err && <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
          <button disabled={busy} className={`${primary} w-full`}><Mail size={18} />{busy ? 'Sending code…' : 'Send email code'}</button>
        </form>
      ) : (
        <form onSubmit={finish} className="space-y-4" data-testid="portal-register-otp">
          {note && <p className="rounded-lg bg-brand-50 px-3 py-2 text-sm text-brand-800">{note}</p>}
          <div><Lbl htmlFor="r-otp">Email code</Lbl><input id="r-otp" inputMode="numeric" autoComplete="one-time-code" pattern="\d*" maxLength={status.codeLength} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} className={`${field} text-center text-2xl tracking-[0.5em]`} /></div>
          {err && <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
          <button disabled={busy || code.length !== status.codeLength} className={`${primary} w-full`}>{busy ? 'Creating account…' : 'Verify and create account'}</button>
          <div className="flex justify-between text-sm"><button type="button" className="text-ink-500" onClick={() => { setStep('details'); setCode(''); }}>Change details</button>
            <button type="button" disabled={wait > 0 || busy} className="text-brand-600 disabled:text-ink-400" onClick={() => void send()}>{wait > 0 ? `Resend in ${wait}s` : 'Resend code'}</button></div>
        </form>
      )}
      <p className="mt-6 text-sm text-ink-500">Already have a login? <button className="text-brand-600 underline" onClick={onCancel}>Sign in</button></p>
    </div>
  );
}
