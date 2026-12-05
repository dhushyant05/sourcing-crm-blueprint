/** Premium "Source a product" + new-customer registration clients (public + portal realm). */
import { useEffect, useState } from 'react';
import { portalToken } from '../portal/api';

export interface PremiumBanner { id: string; title: string; link: string | null; imageUrl: string; mobileUrl: string | null }
export type ServiceType = 'FIND_SUPPLIER' | 'SOURCE_PRODUCT';
export interface PremiumFee { currency: 'INR'; from: number; sourcingFee: number; expressSurcharge: number; gstPct: number; total?: number; categories: string[] }
export interface PremiumServiceInfo {
  key: ServiceType; title: string; slug: string; enabled: boolean; comingSoon: boolean; billingMode: 'free' | 'paid'; requestedBillingMode: 'free' | 'paid';
  promo: string | null; paymentMode: 'sandbox' | 'production' | null; pitch: string | null; fee: PremiumFee | null;
  retired?: boolean; gateway?: 'razorpay' | 'cashfree' | null; paymentsOpeningSoon?: boolean;
}
export interface PremiumInfo {
  enabled: boolean; comingSoon: boolean; billingMode: 'free' | 'paid'; promo: string | null; paymentMode: 'sandbox' | 'production' | null; pitch: string | null; registration: boolean; banners: PremiumBanner[];
  fee: PremiumFee | null; gateway?: 'razorpay' | 'cashfree' | null; paymentsOpeningSoon?: boolean;
  services?: { FIND_SUPPLIER: PremiumServiceInfo; SOURCE_PRODUCT: PremiumServiceInfo };
}
export interface PremiumPrice { versionId: number; currency: 'INR'; libraryFee: number; sourcingFee: number; express: number; amount: number; gstPct: number; gst: number; total: number; category: string | null; urgency: 'STANDARD' | 'EXPRESS' }
export interface SupplierResult { source: 'LIBRARY' | 'NEW'; supplierId?: string | null; name: string; contact: string | null; phone: string | null; email: string | null; wechat: string | null; website: string | null; city: string | null; address: string | null; products: string | null; notes: string | null }
export interface PremiumRequest {
  id: string; reference: string; serviceType?: ServiceType; serviceTitle?: string; sourcingReference?: string | null; referenceUrl?: string | null; product: string; category: string | null; urgency: string; status: string; statusLabel: string; price: PremiumPrice;
  topup: { amount: number; gst: number; total: number; status: 'DUE' | 'PAID' | 'WAIVED' } | null; createdAt: string; updatedAt: string; billingMode: 'free' | 'paid'; paid: boolean;
  canPay: boolean; canPayTopup: boolean; canCancel: boolean; result: SupplierResult | null; sharedAt: string | null;
  description?: string | null; specs?: string | null; targetPrice?: { amount: number; currency: string } | null; quantity?: string | null; destination?: string | null; deadline?: string | null;
  contactEmail?: string | null; contactPhone?: string | null; files?: { id: string; name: string; mime: string; size: number }[];
  payments?: { purpose: string; status: string; total: number; paidAt: string | null; createdAt: string }[]; timeline?: { at: string; kind: string; text: string }[];
}
export interface SignupStatus { enabled: boolean; email: boolean; mobile: boolean; codeLength: number; validityMinutes: number; resendSeconds: number }
export class ApiError extends Error { status: number; code?: string; constructor(m: string, s: number, c?: string) { super(m); this.status = s; this.code = c; } }

async function req<T>(method: string, path: string, body?: unknown, auth = false): Promise<T> {
  const t = auth ? portalToken.get() : null, fd = body instanceof FormData;
  const r = await fetch(path, { method, cache: 'no-store', headers: { ...(t ? { authorization: `Bearer ${t}` } : {}), ...(body !== undefined && !fd ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : fd ? (body as FormData) : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(j.error ?? `Something went wrong (${r.status})`, r.status, j.code);
  return j as T;
}

export const premiumPublic = { info: () => req<{ data: PremiumInfo }>('GET', '/api/public/premium').then((r) => r.data) };
export const signup = {
  status: () => req<{ data: SignupStatus }>('GET', '/api/portal/auth/register/status').then((r) => r.data),
  generate: (email: string) => req<{ message: string; resendInSec: number; expiresInSec: number }>('POST', '/api/portal/auth/register/otp/generate', { channel: 'email', email }),
  verify: (email: string, otp: string) => req<{ message: string; ticket: string }>('POST', '/api/portal/auth/register/otp/verify', { channel: 'email', email, otp }),
  /** Manual verification: creates a pending registration only (no password, no session). */
  register: (b: { name: string; phone: string; email: string; company?: string; city?: string; gst?: string; website?: string; app?: boolean }) =>
    req<{ ok: true; status: 'PENDING'; message: string }>('POST', '/api/portal/auth/register', b),
};
export const premiumPortal = {
  home: () => req<{ data: { info: PremiumInfo; requests: PremiumRequest[]; contact: { email: string | null; phone: string } } }>('GET', '/api/portal/premium', undefined, true).then((r) => r.data),
  quote: (category: string, urgency: string, serviceType: ServiceType = 'SOURCE_PRODUCT') => req<{ data: PremiumPrice & { serviceType?: ServiceType; topUpIfNewSourcing: { amount: number; gst: number; total: number } } }>('POST', '/api/portal/premium/quote', { category, urgency, serviceType }, true).then((r) => r.data),
  create: (fd: FormData) => req<{ data: PremiumRequest }>('POST', '/api/portal/premium/requests', fd, true).then((r) => r.data),
  get: (id: string) => req<{ data: PremiumRequest }>('GET', `/api/portal/premium/requests/${encodeURIComponent(id)}`, undefined, true).then((r) => r.data),
  pay: (id: string, purpose: 'INITIAL' | 'TOPUP') => req<{ data: { gateway?: 'razorpay' | 'cashfree'; orderId: string; paymentSessionId?: string | null; keyId?: string | null; amount?: number; mode: 'sandbox' | 'production' | 'test' | 'live'; total: number; currency?: string; name?: string; description?: string } }>('POST', `/api/portal/premium/requests/${encodeURIComponent(id)}/pay`, { purpose }, true).then((r) => r.data),
  confirmRazorpay: (id: string, body: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => req<{ data: { paymentStatus: string; request: PremiumRequest } }>('POST', `/api/portal/premium/requests/${encodeURIComponent(id)}/confirm-payment`, body, true).then((r) => r.data),
  verify: (orderId: string) => req<{ data: { paymentStatus: string; request: PremiumRequest } }>('POST', `/api/portal/premium/payments/${encodeURIComponent(orderId)}/verify`, undefined, true).then((r) => r.data),
  cancel: (id: string) => req<{ data: PremiumRequest }>('POST', `/api/portal/premium/requests/${encodeURIComponent(id)}/cancel`, undefined, true).then((r) => r.data),
};

/** Cashfree JS checkout (v3). Loads the SDK on demand and redirects to the hosted payment page; we verify on return. */
export async function cashfreeCheckout(paymentSessionId: string, mode: 'sandbox' | 'production') {
  const w = window as any;
  if (!w.Cashfree) await new Promise<void>((ok, bad) => { const s = document.createElement('script'); s.src = 'https://sdk.cashfree.com/js/v3/cashfree.js'; s.onload = () => ok(); s.onerror = () => bad(new Error('Could not load the payment page. Check your connection and try again.')); document.head.appendChild(s); });
  const cf = w.Cashfree({ mode });
  return cf.checkout({ paymentSessionId, redirectTarget: '_self' });
}
export async function razorpayCheckout(opts: { keyId: string; orderId: string; amount: number; currency?: string; name?: string; description?: string; requestId?: string }) {
  const w = window as any;
  if (!w.Razorpay) await new Promise<void>((ok, bad) => { const s = document.createElement('script'); s.src = 'https://checkout.razorpay.com/v1/checkout.js'; s.onload = () => ok(); s.onerror = () => bad(new Error('Could not load the payment page. Check your connection and try again.')); document.head.appendChild(s); });
  return new Promise<void>((ok, bad) => {
    const rzp = new w.Razorpay({
      key: opts.keyId, amount: opts.amount, currency: opts.currency ?? 'INR', name: opts.name ?? 'Source Easy',
      description: opts.description ?? 'Source a product', order_id: opts.orderId,
      handler: async (res: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
        try {
          if (opts.requestId && portalToken.get()) await premiumPortal.confirmRazorpay(opts.requestId, res);
          else location.replace(`/pay/premium?order_id=${encodeURIComponent(res.razorpay_order_id)}`);
          ok();
        } catch (e) { bad(e instanceof Error ? e : new Error('Payment could not be confirmed')); }
      },
      modal: { ondismiss: () => bad(new Error('Payment was cancelled. You have not been charged.')) },
    });
    rzp.on('payment.failed', (e: { error?: { description?: string } }) => bad(new Error(e?.error?.description ? `Payment failed: ${e.error.description}. You have not been charged.` : 'Payment failed. You have not been charged. Please try again.')));
    rzp.open();
  });
}
export async function startCheckout(p: { gateway?: string; orderId: string; paymentSessionId?: string | null; keyId?: string | null; amount?: number; mode: string; total: number; currency?: string; name?: string; description?: string }, requestId?: string) {
  if (p.gateway === 'razorpay' && p.keyId && p.orderId) {
    return razorpayCheckout({ keyId: p.keyId, orderId: p.orderId, amount: p.amount ?? Math.round(p.total * 100), currency: p.currency, name: p.name, description: p.description, requestId });
  }
  if (!p.paymentSessionId) throw new Error('This payment link is not valid. Start the payment again.');
  return cashfreeCheckout(p.paymentSessionId, p.mode === 'production' ? 'production' : 'sandbox');
}
export const inr = (n: number | null | undefined) => (n == null ? '—' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);

/** Shared public facts for the homepage, nav and premium service pages. */
export function usePremiumInfo() {
  const [info, setInfo] = useState<PremiumInfo | null>(null);
  useEffect(() => { premiumPublic.info().then(setInfo).catch(() => setInfo(null)); }, []);
  return info;
}
export function serviceOf(info: PremiumInfo | null | undefined, key: ServiceType): PremiumServiceInfo | null {
  return info?.services?.[key] ?? (key === 'FIND_SUPPLIER' && info ? { key, title: 'Find a supplier', slug: 'find-supplier', enabled: info.enabled, comingSoon: info.comingSoon, billingMode: info.billingMode, requestedBillingMode: info.billingMode, promo: info.promo, paymentMode: info.paymentMode, pitch: info.pitch, fee: info.fee } : null);
}
export const isFree = (s: { billingMode?: string } | null | undefined) => s?.billingMode !== 'paid';

