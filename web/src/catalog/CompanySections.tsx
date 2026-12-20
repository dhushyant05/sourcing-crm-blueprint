import { ClipboardList, Factory, FileText, Mail, MapPin, MessageCircle, Phone, Ship, Sparkles } from 'lucide-react';
import { RequestGate } from '../components/RequestGate';
import { serviceOf, usePremiumInfo } from '../premium/api';
import { TrackzyLogoWide } from '../components/TrackzyLogo';

const PHONE = '+91 72995 41489', TEL = '+917299541489', EMAIL = 'fortuneengineering05@gmail.com';
const WA = 'https://wa.me/917299541489';

export function CompanySections() {
  const info = usePremiumInfo();
  const source = serviceOf(info, 'SOURCE_PRODUCT');
  return (
    <div className="bg-white">
      <section id="how" className="mx-auto max-w-7xl px-4 py-16 sm:px-6">
        <h2 className="text-2xl font-semibold tracking-tight text-ink-800 sm:text-3xl">How Source Easy works</h2>
        <p className="mt-2 max-w-2xl text-ink-500">Tell us what you need. We source it, quote it, and ship it — with a single team in India and China.</p>
        <ol className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {[
            [ClipboardList, 'Share your requirement'],
            [Factory, 'We source and sample'],
            [FileText, 'You review the quote'],
            [Ship, 'We handle the shipment'],
          ].map(([I, title], i) => (
            <li key={i} className="rounded-2xl border border-ink-100 bg-white p-6 shadow-soft transition duration-300 hover:-translate-y-1 hover:shadow-lift">
              <span className="grid h-11 w-11 place-items-center rounded-xl bg-gradient-to-br from-brand-500 to-accent-500 text-white"><I size={20} /></span>
              <h3 className="mt-5 font-semibold text-ink-800">{title as string}</h3>
            </li>
          ))}
        </ol>
        <div data-testid="homepage-premium-services" className="mt-10">
          {(() => {
            const opening = !!source?.paymentsOpeningSoon;
            const paid = source?.billingMode === 'paid';
            const feeLabel = source?.fee ? `₹${Number(source.fee.total ?? source.fee.from).toLocaleString('en-IN')} per request` : '₹999 per request';
            const promo = source?.promo;
            return (
              <aside data-testid="homepage-source-product" className="flex flex-col overflow-hidden rounded-3xl bg-gradient-to-br from-brand-700 via-brand-600 to-accent-600 p-6 text-white shadow-lift sm:p-8 md:max-w-2xl">
                <p className="inline-flex w-fit items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-xs font-semibold uppercase tracking-wide"><Sparkles size={14} />Premium</p>
                {promo && <p className="mt-3"><span data-testid="homepage-source-product-promo" className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold uppercase tracking-wide text-emerald-800">{promo}</span></p>}
                <h3 className="mt-3 text-2xl font-semibold tracking-tight">Source a product — {feeLabel}</h3>
                <p className="mt-2 flex-1 text-brand-50">Tell us the product, specifications, quantity, target price and a reference. We source and procure it, then send a Source Easy quote through the usual order flow. Supplier identity stays with our team.{opening ? ' Payments are opening soon — this request is free for now.' : paid ? ' Pay securely online with Razorpay.' : ''}</p>
                <a href="/source-a-product" data-testid="homepage-source-product-cta" className="mt-5 inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-warm-500 px-6 font-semibold text-white shadow hover:bg-warm-600">
                  {paid ? 'Raise a request' : 'Raise a free request'}
                </a>
              </aside>
            );
          })()}
        </div>
          <aside data-testid="homepage-china-drop-ship" className="mt-5 flex flex-col overflow-hidden rounded-3xl border border-brand-100 bg-brand-50/50 p-6 shadow-soft sm:p-8 md:max-w-2xl">
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center rounded-2xl border border-brand-100 bg-white px-3 py-1.5 shadow-soft"><TrackzyLogoWide className="h-12 sm:h-14" /></span>
              <p className="inline-flex w-fit items-center gap-1.5 rounded-full bg-brand-600 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-white"><Ship size={14} />Trackzy Shipping</p>
            </div>
            <h3 className="mt-3 text-2xl font-semibold tracking-tight text-ink-900">China Drop &amp; Ship</h3>
            <p className="mt-2 flex-1 text-ink-600">Buy from Taobao, 1688, Alibaba, or AliExpress — ship to our China warehouse and we'll deliver it to India. Standard freight shipping from China to India is here too, all under Trackzy.</p>
            <a href="/shipping" data-testid="homepage-china-drop-ship-cta" className="mt-5 inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-brand-600 px-6 font-semibold text-white shadow hover:bg-brand-700">Explore Trackzy Shipping</a>
          </aside>
      </section>
      <section id="services" className="border-y border-ink-100 bg-ink-50/60">
        <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6">
          <h2 className="text-2xl font-semibold tracking-tight text-ink-800 sm:text-3xl">Services</h2>
          <p className="mt-2 max-w-2xl text-ink-500">Product sourcing, quality checks, customer quotes, and door-to-door shipping — all in one place.</p>
        </div>
      </section>
      <section id="contact" className="mx-auto max-w-7xl scroll-mt-56 px-4 py-16 sm:px-6">
        <h2 className="text-2xl font-semibold tracking-tight text-ink-800 sm:text-3xl">Contact</h2>
        <div className="mt-6 flex flex-col gap-3 text-sm text-ink-700">
          <a href={`tel:${TEL}`} className="inline-flex items-center gap-2 hover:text-brand-700"><Phone size={16} />{PHONE}</a>
          <a href={`mailto:${EMAIL}`} className="inline-flex items-center gap-2 hover:text-brand-700"><Mail size={16} />{EMAIL}</a>
          <a href={WA} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 hover:text-brand-700"><MessageCircle size={16} />WhatsApp {PHONE}</a>
          <p className="inline-flex items-center gap-2"><MapPin size={16} />India and China offices</p>
        </div>
        <div id="quote" className="mt-10 max-w-2xl scroll-mt-56">
          <RequestGate />
        </div>
      </section>
    </div>
  );
}
