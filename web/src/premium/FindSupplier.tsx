import { useEffect, useState } from 'react';
import { ArrowLeft, BadgeCheck, Library, Search, ShieldCheck, Sparkles, UserRound } from 'lucide-react';
import { cashfreeCheckout, premiumPortal, premiumPublic, inr, type PremiumInfo } from './api';
import { FreePromo, PremiumBanners } from './Banners';
import { portalToken } from '../portal/api';

/** Public section page for the premium "Find a supplier / Source a product" service. Raising a request needs a portal login. */
export function FindSupplierPage() {
  const [info, setInfo] = useState<PremiumInfo | null>(null), [err, setErr] = useState(false);
  useEffect(() => { document.title = 'Find a supplier · Source Easy'; premiumPublic.info().then(setInfo).catch(() => setErr(true)); }, []);
  const signedIn = !!portalToken.get();
  const start = signedIn ? '/portal#/premium/new' : '/portal?next=premium';
  const steps: [typeof Search, string, string][] = [
    [Search, 'Tell us what you need', 'Product, specs, quantity, target price, destination and photos or drawings.'],
    [Library, 'We check our supplier library', 'If we already work with a matching verified supplier, you get their details quickly.'],
    [Sparkles, 'Or we source a new one', 'Our China team finds and checks a new supplier for you.'],
    [BadgeCheck, 'You get the supplier details', 'Name, contacts and notes appear in your customer portal and app, with an email.'],
  ];
  return (
    <div className="min-h-screen bg-white" data-testid="find-supplier-page">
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
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-xs font-semibold uppercase tracking-wide"><Sparkles size={14} />{info?.billingMode === 'paid' ? 'Premium service' : (info?.promo || 'Find a supplier')}</span>
            <h1 className="mt-4 text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">Find a supplier or source a product</h1>
            <p className="mt-4 max-w-xl text-brand-50">{info?.pitch || 'Tell us what you want to buy. If we already have a trusted supplier in our library we share them right away; if not, our team in China sources one for you.'}</p>
            <div className="mt-6 flex flex-wrap gap-3">
              <a href={start} data-testid="premium-start" className="inline-flex min-h-[48px] items-center rounded-xl bg-warm-500 px-6 font-semibold text-white shadow hover:bg-warm-600">{signedIn ? 'Raise a request' : 'Log in to raise a request'}</a>
              {!signedIn && info?.registration && <a href="/portal?register=1&next=premium" className="inline-flex min-h-[48px] items-center rounded-xl border border-white/60 px-6 font-semibold text-white hover:bg-white/10">Create an account</a>}
            </div>
            {!signedIn && <p className="mt-3 text-sm text-brand-100">You need a Source Easy customer login to use this service.</p>}
          </div>
          <div className="rounded-2xl bg-white/10 p-6 backdrop-blur" data-testid="premium-fee-box">
            {info?.billingMode === 'paid' && info.fee ? (
              <>
                <p className="text-sm font-medium text-brand-100">Service fee</p>
                <p className="mt-1 text-4xl font-semibold">{inr(info.fee.from)}<span className="ml-1 text-base font-normal text-brand-100">+ {info.fee.gstPct}% GST</span></p>
                <ul className="mt-4 space-y-2 text-sm text-brand-50">
                  <li className="flex gap-2"><Library size={16} className="mt-0.5 shrink-0" />From our supplier library: {inr(info.fee.from)}</li>
                  <li className="flex gap-2"><Sparkles size={16} className="mt-0.5 shrink-0" />New sourcing: {inr(info.fee.sourcingFee)} (you pay the difference only if we need to source)</li>
                  {info.fee.expressSurcharge > 0 && <li className="flex gap-2"><ShieldCheck size={16} className="mt-0.5 shrink-0" />Express handling: +{inr(info.fee.expressSurcharge)}</li>}
                </ul>
                <p className="mt-4 text-xs text-brand-100">Secure online payment by Cashfree. The exact fee is shown before you pay.</p>
              </>
            ) : (
              <>
                <p className="text-sm font-medium text-brand-100">Service fee</p>
                <p className="mt-1 text-4xl font-semibold" data-testid="premium-free-price">Free</p>
                <p className="mt-2 text-brand-50">{err ? 'Details are not available right now.' : info ? (info.promo || 'Free for a limited time') + '. Raise a request and our team will find a supplier for you — no payment today.' : 'Loading…'}</p>
              </>
            )}
          </div>
        </div>
      </section>
      {info && (info.promo || info.banners.length > 0) && <div className="mx-auto max-w-6xl space-y-4 px-4 pt-8"><FreePromo promo={info.promo} /><PremiumBanners banners={info.banners} /></div>}
      <section className="mx-auto max-w-6xl px-4 py-12">
        <h2 className="text-2xl font-semibold tracking-tight text-ink-800">How it works</h2>
        <ol className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {steps.map(([Icon, title, body], i) => (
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
      } catch { setMsg('We could not confirm this payment. If money was deducted it will be matched automatically — please check My sourcing requests in a few minutes.'); }
    };
    void check();
  }, []);
  return <div className="grid min-h-screen place-items-center p-6 text-center"><div><img src="/brand/mark.png" alt="" className="mx-auto h-12 w-12" /><p className="mt-4 text-ink-700" role="status">{msg}</p><a href="/portal#/premium" className="mt-4 inline-block text-sm text-brand-600 underline">My sourcing requests</a></div></div>;
}

/** Checkout hand-off for the customer app: the app creates the order (server-side amount) and opens this page in the browser. */
export function PayCheckoutPage() {
  const [msg, setMsg] = useState('Opening secure payment…');
  useEffect(() => {
    const q = new URLSearchParams(location.search), s = q.get('s') ?? '', m = q.get('m') === 'production' ? 'production' : 'sandbox';
    if (!/^[\w-]{10,600}$/.test(s)) { setMsg('This payment link is not valid. Start the payment again from the app.'); return; }
    cashfreeCheckout(s, m).catch((e) => setMsg((e as Error).message));
  }, []);
  return <div className="grid min-h-screen place-items-center p-6 text-center"><div><img src="/brand/mark.png" alt="" className="mx-auto h-12 w-12" /><p className="mt-4 text-ink-700" role="status">{msg}</p></div></div>;
}
