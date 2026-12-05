import { useEffect, useState } from 'react';
import { ArrowLeft, BadgeCheck, FileText, Library, Package, Search, Sparkles, UserRound } from 'lucide-react';
import { startCheckout, isFree, premiumPortal, premiumPublic, inr, type PremiumInfo, type PremiumServiceInfo, type ServiceType } from './api';
import { FreePromo, PremiumBanners } from './Banners';
import { portalToken } from '../portal/api';

const COPY: Record<ServiceType, { steps: [typeof Search, string, string][]; heading: string; feeFree: string; testid: string; next: string }> = {
  FIND_SUPPLIER: {
    heading: 'Find a supplier',
    testid: 'find-supplier-page',
    next: 'find-supplier',
    feeFree: 'Raise a request and our team will find a supplier for you — no payment today.',
    steps: [
      [Search, 'Tell us what you need', 'Product category, what you want to buy, and any notes that help us match a supplier.'],
      [Library, 'We check our supplier library', 'If we already work with a matching verified supplier, you get their details quickly.'],
      [Sparkles, 'Or we find a new one', 'Our China team finds and checks a new supplier for you.'],
      [BadgeCheck, 'You get the supplier details', 'Name, contacts and notes appear in your customer portal and app, with an email.'],
    ],
  },
  SOURCE_PRODUCT: {
    heading: 'Source a product',
    testid: 'source-product-page',
    next: 'source-product',
    feeFree: 'Tell us the product, specifications, quantity, target price and a reference. We source and procure it, then send a Source Easy quote through the usual order flow.',
    steps: [
      [Package, 'Tell us the product', 'Specifications, quantity, target price, and photos or a reference link.'],
      [Search, 'We source it', 'Our India and China team find a factory and work the request like any Source Easy order.'],
      [FileText, 'You review the quote', 'The quote appears in your customer portal and app. Supplier identity stays with our team.'],
      [BadgeCheck, 'We handle the order', 'Once you accept, we manage production, quality and shipping as usual.'],
    ],
  },
};

function pickService(info: PremiumInfo | null, key: ServiceType): PremiumServiceInfo | null {
  return info?.services?.[key] ?? (key === 'FIND_SUPPLIER' && info ? { key, title: 'Find a supplier', slug: 'find-supplier', enabled: info.enabled, comingSoon: info.comingSoon, billingMode: info.billingMode, requestedBillingMode: info.billingMode, promo: info.promo, paymentMode: info.paymentMode, pitch: info.pitch, fee: info.fee } : null);
}

/** Public section page for one premium service. Raising a request needs a portal login. */
export function PremiumServicePage({ service }: { service: ServiceType }) {
  const [info, setInfo] = useState<PremiumInfo | null>(null), [err, setErr] = useState(false);
  const copy = COPY[service];
  useEffect(() => { document.title = `${copy.heading} · Source Easy`; premiumPublic.info().then(setInfo).catch(() => setErr(true)); }, [copy.heading]);
  const svc = pickService(info, service);
  const signedIn = !!portalToken.get();
  const start = signedIn ? `/portal#/premium/new/${copy.next}` : `/portal?next=${copy.next}`;
  const free = isFree(svc);
  const promo = svc?.promo || (free ? 'Premium · Free for a limited time' : null);
  return (
    <div className="min-h-screen bg-white" data-testid={copy.testid}>
      <header className="sticky top-0 z-20 border-b border-ink-100 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
          <a href="/" className="flex items-center gap-2.5"><img src="/brand/mark.png" alt="" className="h-9 w-9 object-contain" /><span className="font-semibold text-ink-800">Source Easy</span></a>
          <div className="flex items-center gap-2">
            <a href="/" className="hidden items-center gap-1 rounded-lg px-3 py-2 text-sm text-ink-600 hover:bg-ink-50 sm:inline-flex"><ArrowLeft size={16} />Marketplace</a>
            <a href="/portal" className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-brand-200 px-3 text-sm font-semibold text-brand-700 hover:bg-brand-50"><UserRound size={16} />{signedIn ? 'My portal' : 'Customer login'}</a>
          </div>
        </div>
      </header>
      <section className="relative overflow-hidden bg-gradient-to-br from-brand-700 via-brand-600 to-accent-600 text-white">
        <div className="mx-auto grid max-w-6xl gap-8 px-4 py-12 md:grid-cols-[1.2fr_1fr] md:py-16">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-xs font-semibold uppercase tracking-wide"><Sparkles size={14} />{svc?.paymentsOpeningSoon ? (promo || 'Premium service') : 'Premium service'}</span>
            <h1 className="mt-4 text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">{copy.heading}{service === 'SOURCE_PRODUCT' && svc?.fee ? ` — ${inr(svc.fee.total ?? svc.fee.from)} per request` : ''}</h1>
            <p className="mt-4 max-w-xl text-brand-50">{svc?.pitch || (service === 'FIND_SUPPLIER' ? 'Tell us what you want to buy. If we already have a trusted supplier in our library we share them right away; if not, our team in China sources one for you.' : 'Tell us the product you need. We source and procure it, then send you a Source Easy quote through the usual order flow.')}</p>
            <div className="mt-6 flex flex-wrap gap-3">
              <a href={start} data-testid="premium-start" className="inline-flex min-h-[48px] items-center rounded-xl bg-warm-500 px-6 font-semibold text-white shadow hover:bg-warm-600">{signedIn ? 'Raise a request' : 'Log in to raise a request'}</a>
              {!signedIn && info?.registration && <a href={`/portal?register=1&next=${copy.next}`} className="inline-flex min-h-[48px] items-center rounded-xl border border-white/60 px-6 font-semibold text-white hover:bg-white/10">Create an account</a>}
            </div>
            {!signedIn && <p className="mt-3 text-sm text-brand-100">You need a Source Easy customer login to use this service.</p>}
          </div>
          <div className="rounded-2xl bg-white/10 p-6 backdrop-blur" data-testid="premium-fee-box">
            {svc?.fee ? (
              <>
                <p className="text-sm font-medium text-brand-100">Service fee</p>
                <p className="mt-1 text-4xl font-semibold" data-testid="premium-price">{inr(svc.fee.total ?? svc.fee.from)}<span className="ml-1 text-base font-normal text-brand-100">per request{svc.fee.gstPct > 0 ? ` incl. ${svc.fee.gstPct}% GST` : ''}</span></p>
                <p className="mt-3 text-sm text-brand-50">{copy.feeFree}</p>
                {svc.paymentsOpeningSoon ? (
                  <p className="mt-4 text-sm text-brand-50" data-testid="premium-opening-soon">{promo || 'Payments opening soon — this request is free for now.'}</p>
                ) : !free ? (
                  <p className="mt-4 text-xs text-brand-100">Secure online payment by Razorpay. The exact fee is shown before you pay.</p>
                ) : (
                  <p className="mt-4 text-sm text-brand-50">{promo}</p>
                )}
              </>
            ) : (
              <>
                <p className="text-sm font-medium text-brand-100">Service fee</p>
                <p className="mt-1 text-4xl font-semibold" data-testid="premium-free-price">Free</p>
                <p className="mt-2 text-brand-50">{err ? 'Details are not available right now.' : info ? `${promo ? promo + '. ' : ''}${copy.feeFree}` : 'Loading…'}</p>
              </>
            )}
          </div>
        </div>
      </section>
      {info && (promo || (info.banners?.length ?? 0) > 0) && <div className="mx-auto max-w-6xl space-y-4 px-4 pt-8"><FreePromo promo={promo} /><PremiumBanners banners={info.banners} /></div>}
      <section className="mx-auto max-w-6xl px-4 py-12">
        <h2 className="text-2xl font-semibold tracking-tight text-ink-800">How it works</h2>
        <ol className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {copy.steps.map(([Icon, title, body], i) => (
            <li key={title} className="rounded-2xl border border-ink-100 p-5 shadow-soft">
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-brand-50 text-brand-700"><Icon size={20} /></span>
              <p className="mt-3 text-xs font-semibold text-ink-400">Step {i + 1}</p>
              <p className="font-semibold text-ink-800">{title}</p>
              <p className="mt-1 text-sm text-ink-500">{body}</p>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

export function FindSupplierPage() { return <PremiumServicePage service="FIND_SUPPLIER" />; }
export function SourceProductPage() { return <PremiumServicePage service="SOURCE_PRODUCT" />; }

/** Cashfree return page: re-checks the payment on our server, then opens the request in the portal. */
export function PayReturnPage() {
  const [msg, setMsg] = useState('Checking your payment…');
  useEffect(() => {
    const orderId = new URLSearchParams(location.search).get('order_id') ?? '';
    // Paid from the customer app (system browser, no web session): the app confirms the payment when it reopens.
    if (!portalToken.get()) { setMsg('Payment submitted. Go back to the Source Easy app — your request updates automatically.'); return; }
    let tries = 0;
    const check = async () => {
      try {
        const r = await premiumPortal.verify(orderId);
        if (r.paymentStatus === 'PAID' || tries >= 5) { location.replace(`/portal#/premium/${r.request.id}${r.paymentStatus === 'PAID' ? '?paid=1' : ''}`); return; }
        tries++; setMsg('Waiting for the bank to confirm…'); setTimeout(check, 2500);
      } catch { setMsg('We could not confirm this payment. If money was deducted it will be matched automatically — please check My premium requests in a few minutes.'); }
    };
    void check();
  }, []);
  return <div className="grid min-h-screen place-items-center p-6 text-center"><div><img src="/brand/mark.png" alt="" className="mx-auto h-12 w-12" /><p className="mt-4 text-ink-700" role="status">{msg}</p><a href="/portal#/premium" className="mt-4 inline-block text-sm text-brand-600 underline">My premium requests</a></div></div>;
}

/** Checkout hand-off for the customer app: the app creates the order (server-side amount) and opens this page in the browser. */
export function PayCheckoutPage() {
  const [msg, setMsg] = useState('Opening secure payment…');
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    if (q.get('g') === 'razorpay' || (q.get('order') && q.get('key'))) {
      const order = q.get('order') ?? '', key = q.get('key') ?? '', amount = Number(q.get('amount') ?? '0');
      if (!order || !key || !(amount >= 100)) { setMsg('This payment link is not valid. Start the payment again from the app.'); return; }
      startCheckout({ gateway: 'razorpay', orderId: order, keyId: key, amount, total: amount / 100, currency: 'INR', mode: q.get('m') === 'live' ? 'live' : 'test', name: 'Source Easy', description: 'Source a product' })
        .then(() => { setMsg('Payment submitted. Go back to the Source Easy app — your request updates automatically.'); })
        .catch((e) => setMsg((e as Error).message));
      return;
    }
    const s = q.get('s') ?? '', m = q.get('m') === 'production' ? 'production' : 'sandbox';
    if (!/^[\w-]{10,600}$/.test(s)) { setMsg('This payment link is not valid. Start the payment again from the app.'); return; }
    startCheckout({ gateway: 'cashfree', orderId: 'session', paymentSessionId: s, mode: m, total: 0 }).catch((e) => setMsg((e as Error).message));
  }, []);
  return <div className="grid min-h-screen place-items-center p-6 text-center"><div><img src="/brand/mark.png" alt="" className="mx-auto h-12 w-12" /><p className="mt-4 text-ink-700" role="status">{msg}</p></div></div>;
}
