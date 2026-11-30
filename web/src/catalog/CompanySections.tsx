import { ClipboardList, Factory, FileText, Mail, MapPin, MessageCircle, Phone, Search, Ship, Sparkles } from 'lucide-react';
import { EnquireForm } from './EnquireForm';
import { isFree, serviceOf, usePremiumInfo } from '../premium/api';

const PHONE = '+91 72995 41489', TEL = '+917299541489', EMAIL = 'fortuneengineering05@gmail.com';
const WA = 'https://wa.me/917299541489';

export function CompanySections() {
  const info = usePremiumInfo();
  const find = serviceOf(info, 'FIND_SUPPLIER');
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
        <div data-testid="homepage-premium-services" className="mt-10 grid gap-5 md:grid-cols-2">
          {([
            { key: 'FIND_SUPPLIER' as const, href: '/find-supplier', testid: 'homepage-find-supplier', icon: Search, title: 'Find a supplier', body: 'Need a manufacturer contact for a product or category? We match our supplier library first, and if there is no match our China team finds a new one.', svc: find },
            { key: 'SOURCE_PRODUCT' as const, href: '/source-a-product', testid: 'homepage-source-product', icon: Sparkles, title: 'Source a product', body: 'Need Source Easy to source and procure a specific product? Send the specs, quantity and a reference, and we quote it through the usual order flow.', svc: source },
          ]).map((c) => {
            const free = isFree(c.svc);
            const promo = c.svc?.promo || (free ? 'Premium · Free for a limited time' : null);
            const Icon = c.icon;
            return (
              <aside key={c.key} data-testid={c.testid} className="flex flex-col overflow-hidden rounded-3xl bg-gradient-to-br from-brand-700 via-brand-600 to-accent-600 p-6 text-white shadow-lift sm:p-8">
                <p className="inline-flex w-fit items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-xs font-semibold uppercase tracking-wide"><Icon size={14} />Premium</p>
                {free && promo && <p className="mt-3"><span data-testid={`${c.testid}-promo`} className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold uppercase tracking-wide text-emerald-800">{promo}</span></p>}
                <h3 className="mt-3 text-2xl font-semibold tracking-tight">{c.title}</h3>
                <p className="mt-2 flex-1 text-brand-50">{c.body} {free ? 'No payment today.' : 'A service fee is shown before you pay.'}</p>
                <a href={c.href} data-testid={`${c.testid}-cta`} className="mt-5 inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-warm-500 px-6 font-semibold text-white shadow hover:bg-warm-600">
                  {free ? `Raise a free request` : c.title}
                </a>
              </aside>
            );
          })}
        </div>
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
        <div id="quote" className="mt-10 scroll-mt-56 rounded-2xl border border-ink-100 bg-white p-5 shadow-soft sm:p-8">
          <h3 className="text-xl font-semibold tracking-tight text-ink-800">Request a quote</h3>
          <p className="mt-1 text-sm text-ink-500">Tell us what you need. We’ll come back with a Source Easy quote. This is not a checkout.</p>
          <div className="mt-5"><EnquireForm /></div>
        </div>
      </section>
    </div>
  );
}
