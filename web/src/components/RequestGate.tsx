import { LogIn, Package, Truck, UserPlus } from 'lucide-react';
import { portalToken } from '../portal/api';

export type RequestPrefill = { product?: string; quantity?: string; unit?: string; message?: string };
const PREFILL = 'se.portalPrefill';
/** Hands product / quantity details from a public page to the portal's new-request form (read once). */
export function savePrefill(p: RequestPrefill) { try { sessionStorage.setItem(PREFILL, JSON.stringify(p)); } catch { /* storage off */ } }
export function takePrefill(): RequestPrefill { try { const v = sessionStorage.getItem(PREFILL); sessionStorage.removeItem(PREFILL); return v ? JSON.parse(v) as RequestPrefill : {}; } catch { return {}; } }

/**
 * Sourcing and shipping requests are only for verified, signed-in customers. Logged-out visitors get a short prompt to log in
 * or register (manual verification by the Source Easy team); signed-in customers jump straight to the portal form.
 */
export function RequestGate({ kind = 'SOURCING', prefill, title, dark = false }: { kind?: 'SOURCING' | 'SHIPPING'; prefill?: RequestPrefill; title?: string; dark?: boolean }) {
  const signedIn = !!portalToken.get();
  const next = kind === 'SHIPPING' ? 'shipping' : 'new';
  const keep = () => { if (prefill && kind === 'SOURCING') savePrefill(prefill); };
  const btn = 'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-5 text-sm font-semibold transition';
  return (
    <div data-testid="request-gate" className={dark ? 'rounded-2xl bg-white/10 p-6 text-white' : 'rounded-2xl border border-brand-100 bg-brand-50/60 p-5 sm:p-6'}>
      <h3 className={`text-lg font-semibold ${dark ? 'text-white' : 'text-ink-900'}`}>{title ?? (signedIn ? 'Raise a request in your portal' : 'Log in or register to raise a request')}</h3>
      <p className={`mt-1 text-sm ${dark ? 'text-white/80' : 'text-ink-600'}`}>
        {signedIn ? 'Send a sourcing or shipping request from your customer portal and follow quotes, orders and shipments there.'
          : 'Sourcing and shipping requests are for verified Source Easy customers. Register once with your mobile number and email — our team will call you to verify and email your login details.'}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        {signedIn ? (<>
          <a href="/portal#/new" onClick={keep} data-testid="gate-sourcing" className={`${btn} bg-warm-500 text-white hover:bg-warm-600`}><Package size={16} />Sourcing request</a>
          <a href="/portal#/s/new" data-testid="gate-shipping" className={`${btn} border border-brand-300 bg-white text-brand-700 hover:bg-brand-50`}><Truck size={16} />Shipping request</a>
        </>) : (<>
          <a href={`/portal?next=${next}`} onClick={keep} data-testid="gate-login" className={`${btn} bg-brand-600 text-white hover:bg-brand-700`}><LogIn size={16} />Log in</a>
          <a href={`/portal?register=1&next=${next}`} onClick={keep} data-testid="gate-register" className={`${btn} border border-brand-300 bg-white text-brand-700 hover:bg-brand-50`}><UserPlus size={16} />Register</a>
        </>)}
      </div>
    </div>
  );
}
