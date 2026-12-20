import { ArrowRight, Boxes, CheckCircle2, LogIn, PackageCheck, Plane, Scale, Ship, Truck, UserPlus, Warehouse } from 'lucide-react';
import { portalToken } from '../portal/api';
import { TrackzyLogoFull, TrackzyLogoWide, useTrackzyTab } from '../components/TrackzyLogo';

// Trackzy — Shipping & China Drop & Ship (public landing page at /shipping; trackzy.in forwards here via GoDaddy Forwarding).
// Same Source Easy backend and the same customer login/registration: every request needs a verified, signed-in customer.
const DROP_DESC = 'Buy from Taobao, 1688, Alibaba, or AliExpress — ship it to our China warehouse and we’ll deliver it to India.';

export function TrackzyShippingPage() {
  const signedIn = !!portalToken.get();
  useTrackzyTab();
  const dropHref = signedIn ? '/portal#/s/drop' : '/portal?next=drop-ship';
  const shipHref = signedIn ? '/portal#/s/new' : '/portal?next=shipping';
  const homeHref = /^(www\.)?trackzy\.in$/i.test(location.hostname) ? '/' : '/shipping';
  const steps = [
    [Boxes, 'Buy and ship to our China warehouse', 'Order on Taobao, 1688, Alibaba, AliExpress or another platform and enter our China warehouse address with your personal marking code (SE-…).'],
    [Scale, 'We receive, check and weigh', 'Our China warehouse team matches the parcel to your marking code, checks it and records the actual weight and size.'],
    [Plane, 'Get your Air or Sea quote', 'We send you a freight quote for Air, Sea, or both. You accept the one you prefer in your portal.'],
    [Truck, 'Delivered to India', 'We ship your parcel to India and you follow every step until delivery.'],
  ] as const;
  return (
    <div className="min-h-screen bg-white text-ink-800" data-testid="trackzy-shipping-page">
      <header className="sticky top-0 z-10 border-b border-ink-100 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <a href={homeHref} className="flex min-w-0 items-center gap-2" aria-label="Trackzy shipping">
            <TrackzyLogoWide className="h-10 sm:h-12" />
            <span className="hidden rounded-md bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-700 md:inline">by Source Easy</span>
          </a>
          <nav className="flex items-center gap-2 text-sm">
            <a href="/" className="hidden rounded-lg px-3 py-2 text-ink-600 hover:bg-ink-50 sm:inline-block">Source Easy home</a>
            {signedIn ? <a href="/portal" className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-brand-600 px-4 font-semibold text-white hover:bg-brand-700" data-testid="trackzy-portal">My portal</a>
              : <><a href="/portal" className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-brand-300 px-3 font-semibold text-brand-700 hover:bg-brand-50" data-testid="trackzy-login"><LogIn size={16} />Log in</a>
                <a href="/portal?register=1" className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-brand-600 px-3 font-semibold text-white hover:bg-brand-700" data-testid="trackzy-register"><UserPlus size={16} />Register</a></>}
          </nav>
        </div>
      </header>

      <section className="bg-gradient-to-br from-brand-700 via-brand-600 to-accent-600 text-white">
        <div className="mx-auto grid max-w-6xl items-center gap-8 px-4 py-12 sm:px-6 sm:py-16 md:grid-cols-[1fr_auto]">
          <div className="flex justify-center md:col-start-2 md:row-start-1">
            <div className="rounded-3xl bg-white p-4 shadow-lift sm:p-6" data-testid="trackzy-hero-logo">
              <TrackzyLogoFull className="h-48 sm:h-60 md:h-72 lg:h-80" />
            </div>
          </div>
          <div className="md:col-start-1 md:row-start-1">
          <p className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-xs font-semibold uppercase tracking-wide"><Truck size={14} />Trackzy · Shipping &amp; China Drop &amp; Ship</p>
          <h1 className="mt-4 max-w-3xl text-3xl font-semibold leading-tight tracking-tight sm:text-5xl">Ship from China to India with Trackzy</h1>
          <p className="mt-4 max-w-2xl text-lg text-brand-50">Standard freight shipping and China Drop &amp; Ship, handled by the Source Easy team in China and India. Sign in with your Source Easy customer account to raise a request.</p>
          <div className="mt-8 flex flex-wrap gap-3">
            <a href={dropHref} data-testid="trackzy-cta-drop" className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-warm-500 px-6 font-semibold text-white shadow hover:bg-warm-600"><Warehouse size={18} />Start China Drop &amp; Ship<ArrowRight size={16} /></a>
            <a href={shipHref} data-testid="trackzy-cta-shipping" className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-white px-6 font-semibold text-brand-700 shadow hover:bg-brand-50"><Ship size={18} />Standard Shipping Request</a>
          </div>
          {!signedIn && <p className="mt-4 text-sm text-brand-100">Shipping requests are for registered, approved Source Easy customers. New here? Register with your mobile number and email — our team will call you to verify and email your login details.</p>}
          </div>
        </div>
      </section>

      <section className="mx-auto grid max-w-6xl gap-6 px-4 py-14 sm:px-6 md:grid-cols-2">
        <article className="flex flex-col rounded-3xl border border-brand-100 bg-brand-50/40 p-6 shadow-soft sm:p-8" data-testid="trackzy-card-drop">
          <span className="grid h-11 w-11 place-items-center rounded-xl bg-brand-600 text-white"><Warehouse size={22} /></span>
          <h2 className="mt-4 text-2xl font-semibold tracking-tight text-ink-900">China Drop &amp; Ship</h2>
          <p className="mt-2 flex-1 text-ink-600">{DROP_DESC}</p>
          <a href={dropHref} className="mt-5 inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-brand-600 px-5 font-semibold text-white hover:bg-brand-700">Start China Drop &amp; Ship</a>
        </article>
        <article className="flex flex-col rounded-3xl border border-ink-100 bg-white p-6 shadow-soft sm:p-8" data-testid="trackzy-card-standard">
          <span className="grid h-11 w-11 place-items-center rounded-xl bg-accent-600 text-white"><Ship size={22} /></span>
          <h2 className="mt-4 text-2xl font-semibold tracking-tight text-ink-900">Standard Freight / Shipping</h2>
          <p className="mt-2 flex-1 text-ink-600">Regular freight forwarding from China to India: ship your own goods or an order you placed with Source Easy, by air or sea, with a freight quote you review before booking.</p>
          <a href={shipHref} className="mt-5 inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-brand-300 px-5 font-semibold text-brand-700 hover:bg-brand-50">Standard Shipping Request</a>
        </article>
      </section>

      <section className="border-y border-ink-100 bg-ink-50/60">
        <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
          <h2 className="text-2xl font-semibold tracking-tight text-ink-900 sm:text-3xl">How China Drop &amp; Ship works</h2>
          <ol className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {steps.map(([I, title, body], i) => (
              <li key={title} className="rounded-2xl border border-ink-100 bg-white p-6 shadow-soft">
                <div className="flex items-center gap-3"><span className="grid h-10 w-10 place-items-center rounded-xl bg-brand-50 text-brand-700"><I size={20} /></span><span className="text-sm font-semibold text-brand-700">Step {i + 1}</span></div>
                <h3 className="mt-4 font-semibold text-ink-900">{title}</h3>
                <p className="mt-1 text-sm text-ink-600">{body}</p>
              </li>))}
          </ol>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
        <div className="rounded-3xl border border-ink-100 p-6 sm:p-8">
          <h2 className="flex items-center gap-2 text-xl font-semibold text-ink-900"><PackageCheck size={20} className="text-brand-600" />One account for everything</h2>
          <ul className="mt-4 grid gap-3 text-sm text-ink-600 sm:grid-cols-3">
            {['Same Source Easy customer login and registration', 'Track quotes, parcels and deliveries in your portal or the customer app', 'Chat with our support team from your portal'].map((t) => (
              <li key={t} className="flex gap-2"><CheckCircle2 size={18} className="mt-0.5 shrink-0 text-accent-600" />{t}</li>))}
          </ul>
        </div>
      </section>

      <footer className="border-t border-ink-100 py-6 text-center text-sm text-ink-500"><TrackzyLogoWide className="mx-auto mb-3 h-12" /><p>© {new Date().getFullYear()} Trackzy · Source Easy<br />Developed and maintained by Fortune AI Technologies</p></footer>
    </div>
  );
}
