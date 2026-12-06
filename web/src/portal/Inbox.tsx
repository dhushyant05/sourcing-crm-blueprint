import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { desktopNotify, playPortalBell, portalMuted, setPortalMuted, setupAlerts } from '../lib/live';
import { AlertCircle, Bell, BellRing, CheckCheck, ChevronRight, ClipboardList, Clock3, CreditCard, Factory, FileText, MessageCircle, Package, Truck, Volume2, VolumeX } from 'lucide-react';
import type { PortalApi, PortalDashboard, PortalManufacturer, PortalNotification, PortalTarget } from './api';
import { DASH_CARDS, cardHref } from './dashLinks';
import { openSupportWidget } from '../support/open-support';

const ago = (s: string) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(s)) / 60000));
  if (m < 1) return 'just now'; if (m < 60) return `${m} min ago`; const h = Math.round(m / 60); if (h < 24) return `${h} h ago`;
  return new Date(s).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' });
};
/** Opens the screen a notification / action points at. */
export function openTarget(t: PortalTarget, go: (h: string) => void) {
  if (t.kind === 'request' && t.id) return go(`#/r/${t.id}`);
  if (t.kind === 'shipping' && t.id) return go(`#/s/${t.id}`);
  if (t.kind === 'premium' && t.id) return go(`#/premium/${t.id}`);
  if (t.kind === 'support') { openSupportWidget({ source: 'notification' }); return; }
  go('#/');
}
const ICON: Record<string, typeof Bell> = { QUOTE_READY: FileText, QUOTE_REOPENED: FileText, FREIGHT_QUOTE_READY: Truck, SHIPPED: Truck, DELIVERED: Truck, ORDER_CONFIRMED: Package, ORDER_UPDATE: Package, ORDER_CANCELLED: Package,
  PREMIUM_RECEIPT: CreditCard, PREMIUM_PAID: CreditCard, PREMIUM_RECEIVED: ClipboardList, PREMIUM_SOURCING: ClipboardList, SUPPORT_REPLY: MessageCircle, MANUFACTURER_SHARED: Factory, NEEDS_INFO: AlertCircle };

/** Portal bell: unread count, list, mark read, deep link. Refreshes on live "notification" events (refreshKey). */
export function PortalBell({ api, go, refreshKey }: { api: PortalApi; go: (h: string) => void; refreshKey: number }) {
  const [open, setOpen] = useState(false), [rows, setRows] = useState<PortalNotification[] | null>(null), [unread, setUnread] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const [muted, setMuted] = useState(portalMuted), [perm, setPerm] = useState<string>(() => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission));
  const seen = useRef<Set<string> | null>(null), goRef = useRef(go); goRef.current = go;
  // Same as the staff bell: a new alert rings once, pops up an in-page toast (tab visible, or no desktop-notification permission), and a browser notification when the tab is hidden.
  const [toasts, setToasts] = useState<{ id: string; title: string; body: string; target: PortalTarget; template: string }[]>([]);
  const dropToast = (id: string) => setToasts((x) => x.filter((y) => y.id !== id));
  const load = useCallback(() => api.notifications().then((r) => {
    const first = !seen.current; seen.current ??= new Set();
    const fresh = r.data.filter((n) => !n.read && !seen.current!.has(n.id));
    r.data.forEach((n) => seen.current!.add(n.id));
    setRows(r.data); setUnread(r.unread);
    const chatUnread = r.chatUnread ?? r.data.filter((n) => !n.read && n.template === 'SUPPORT_REPLY').length;
    dispatchEvent(new CustomEvent('portal-chat-unread', { detail: chatUnread }));
    if (first || !fresh.length) return;
    const watching = document.visibilityState === 'visible' && (window as any).__seChatOpen === true && fresh.every((n) => n.template === 'SUPPORT_REPLY');
    if (watching) return; // they are reading that very chat
    playPortalBell();
    const canDesktop = typeof Notification !== 'undefined' && Notification.permission === 'granted';
    if (document.hidden && canDesktop && !portalMuted()) {
      desktopNotify(fresh[0]!.title, fresh[0]!.body, `se-${fresh[0]!.id}`, () => openTarget(fresh[0]!.target, goRef.current));
    }
    if (!document.hidden || !canDesktop) {
      setToasts((x) => {
        const add = fresh.slice(0, 3).map((n) => ({
          id: n.id,
          title: n.template === 'SUPPORT_REPLY' ? 'Source Easy support' : n.title,
          body: n.body,
          target: n.target,
          template: n.template,
        }));
        const ids = new Set(add.map((t) => t.id));
        return [...add, ...x.filter((y) => !ids.has(y.id))].slice(0, 4);
      });
      fresh.slice(0, 3).forEach((n) => setTimeout(() => setToasts((x) => x.filter((y) => y.id !== n.id)), 10_000));
    }
  }).catch(() => undefined), [api]);
  useEffect(() => { setupAlerts({ askPermission: false }); }, []);
  useEffect(() => {
    const h = () => setToasts((x) => x.filter((y) => y.template !== 'SUPPORT_REPLY'));
    addEventListener('se:support-open', h); return () => removeEventListener('se:support-open', h);
  }, []);

  useEffect(() => { void load(); }, [load, refreshKey]);
  useEffect(() => { const h = () => void load(); addEventListener('portal-notif-refresh', h); return () => removeEventListener('portal-notif-refresh', h); }, [load]);
  useEffect(() => { const t = setInterval(() => void load(), 60_000); return () => clearInterval(t); }, [load]); // fallback if the live stream drops
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    addEventListener('mousedown', h); addEventListener('keydown', k); return () => { removeEventListener('mousedown', h); removeEventListener('keydown', k); };
  }, [open]);
  const pick = async (n: PortalNotification) => {
    setOpen(false);
    if (!n.read) { setRows((x) => x?.map((y) => (y.id === n.id ? { ...y, read: true } : y)) ?? x); setUnread((u) => Math.max(0, u - 1)); void api.readNotification(n.id).then((r) => setUnread(r.unread)).catch(() => undefined); }
    openTarget(n.target, go);
  };
  return (
    <div className="relative" ref={box}>
      <button onClick={() => setOpen((o) => !o)} aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'} aria-expanded={open} data-testid="portal-bell"
        className="relative grid h-10 w-10 place-items-center rounded-lg text-ink-600 hover:bg-ink-50">
        <Bell size={19} />
        {unread > 0 && <span data-testid="portal-bell-badge" className="absolute right-0.5 top-0.5 min-w-[18px] rounded-full bg-rose-500 px-1 text-center text-[10px] font-semibold leading-[18px] text-white">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-2 w-[min(92vw,380px)] overflow-hidden rounded-2xl border border-ink-100 bg-white shadow-lift" role="dialog" aria-label="Notifications" data-testid="portal-notifications">
          <div className="flex items-center justify-between border-b border-ink-100 px-4 py-3">
            <span className="font-semibold text-ink-900">Notifications</span>
            <div className="flex items-center gap-1">
              <button onClick={() => { const m = !muted; setPortalMuted(m); setMuted(m); }} data-testid="portal-bell-mute" aria-pressed={muted} aria-label={muted ? 'Turn notification sound on' : 'Mute notification sound'} title={muted ? 'Sound is off' : 'Sound is on'}
                className="grid h-7 w-7 place-items-center rounded-lg text-ink-500 hover:bg-ink-50">{muted ? <VolumeX size={15} /> : <Volume2 size={15} />}</button>
              {unread > 0 && <button onClick={() => { setRows((x) => x?.map((y) => ({ ...y, read: true })) ?? x); setUnread(0); void api.readAllNotifications().catch(() => undefined); }} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-brand-700 hover:bg-brand-50"><CheckCheck size={14} />Mark all read</button>}
              <button onClick={() => { setOpen(false); go('#/alerts'); }} className="rounded-lg px-2 py-1 text-xs text-ink-500 hover:bg-ink-50">Settings</button>
            </div>
          </div>
          {perm === 'default' && (
            <button data-testid="portal-bell-allow" onClick={() => void Notification.requestPermission().then((p) => setPerm(p)).catch(() => undefined)}
              className="flex w-full items-center gap-2 border-b border-ink-100 bg-brand-50/60 px-4 py-2 text-left text-xs text-brand-700 hover:bg-brand-50"><BellRing size={14} />Get a pop-up when we reply while this tab is in the background</button>)}
          <ul className="max-h-[60vh] divide-y divide-ink-50 overflow-y-auto">
            {rows === null ? <li className="p-4 text-sm text-ink-400">Loading…</li> : rows.length === 0 ? <li className="p-6 text-center text-sm text-ink-500">No notifications yet. We will tell you here when a quote is ready, a payment is received or your order moves.</li>
              : rows.map((n) => { const I = ICON[n.template] ?? Bell; return (
                <li key={n.id}><button onClick={() => void pick(n)} data-testid="portal-notification" className={`flex w-full gap-3 px-4 py-3 text-left hover:bg-ink-50 ${n.read ? '' : 'bg-brand-50/50'}`}>
                  <span className={`mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full ${n.read ? 'bg-ink-100 text-ink-500' : 'bg-brand-100 text-brand-700'}`}><I size={16} /></span>
                  <span className="min-w-0 flex-1"><span className={`block text-sm ${n.read ? 'text-ink-700' : 'font-semibold text-ink-900'}`}>{n.title}</span>
                    <span className="mt-0.5 line-clamp-2 block text-xs text-ink-500">{n.body}</span>
                    <span className="mt-1 block text-[11px] text-ink-400">{ago(n.createdAt)}</span></span>
                  {!n.read && <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-brand-600" aria-label="Unread" />}
                </button></li>); })}
          </ul>
        </div>
      )}
      {toasts.length > 0 && createPortal(
        <div className="fixed bottom-24 right-4 z-[80] flex w-[22rem] max-w-[calc(100vw-2rem)] flex-col gap-2" data-testid="portal-toasts">
          {toasts.map((n) => (
            <div key={n.id} role="alert" data-testid="portal-toast" className="flex gap-3 rounded-xl border border-ink-200 bg-white p-3 shadow-lift">
              <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-100 text-brand-700"><MessageCircle size={16} /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-ink-900">{n.title}</span>
                <span className="mt-0.5 line-clamp-2 block text-xs text-ink-500">{n.body}</span>
                <span className="mt-1.5 flex gap-3 text-xs">
                  <button type="button" data-testid="portal-toast-open" className="font-medium text-brand-700" onClick={() => { if (n.template === 'SUPPORT_REPLY' || n.target.kind === 'support') setToasts((x) => x.filter((y) => y.template !== 'SUPPORT_REPLY')); else dropToast(n.id); openTarget(n.target, goRef.current); }}>Open</button>
                  <button type="button" data-testid="portal-toast-close" className="text-ink-500" onClick={() => dropToast(n.id)}>Close</button>
                </span>
              </span>
            </div>
          ))}
        </div>, document.body)}
    </div>
  );
}

const PAY_TONE: Record<string, string> = { PAID: 'bg-emerald-50 text-emerald-700', FREE: 'bg-accent-50 text-accent-800', DUE: 'bg-amber-50 text-amber-800', REFUNDED: 'bg-ink-100 text-ink-600', CANCELLED: 'bg-ink-100 text-ink-500' };
const PAY_TEXT: Record<string, string> = { PAID: 'Paid', FREE: 'Free', DUE: 'Payment due', REFUNDED: 'Refunded', CANCELLED: 'Cancelled' };

/** Customer dashboard: summary cards, "Action needed", premium payment status and recent activity. */
export function Dashboard({ api, go, refreshKey }: { api: PortalApi; go: (h: string) => void; refreshKey: number }) {
  const [d, setD] = useState<PortalDashboard | null>(null), [err, setErr] = useState(false);
  useEffect(() => { api.dashboard().then((x) => { setD(x); setErr(false); }).catch(() => setErr(true)); }, [api, refreshKey]);
  if (err && !d) return null;
  const tone: Record<string, string> = {
    openRequests: 'text-brand-700 bg-brand-50', awaitingAction: 'text-amber-700 bg-amber-50', quotesToReview: 'text-violet-700 bg-violet-50',
    ordersInProgress: 'text-emerald-700 bg-emerald-50', shipments: 'text-sky-700 bg-sky-50',
  };
  const icon = { openRequests: ClipboardList, awaitingAction: AlertCircle, quotesToReview: FileText, ordersInProgress: Package, shipments: Truck };
  return (
    <div className="space-y-4" data-testid="portal-dashboard">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {DASH_CARDS.map((c) => {
          const n = d?.summary[c.key], I = icon[c.key], href = d ? cardHref(d.cardLinks?.[c.key] ?? { filter: c.filter }) : undefined;
          return (
            <button key={c.key} type="button" disabled={!href} onClick={() => href && go(href)}
              data-testid={`portal-summary-card-${c.filter}`} data-href={href}
              aria-label={n == null ? c.label : `${c.label}: ${n}. Open ${n === 1 ? 'it' : 'the list'}.`}
              className="rounded-2xl border border-ink-100 bg-white p-3 text-left shadow-sm transition hover:border-brand-200 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 disabled:cursor-default enabled:cursor-pointer">
              <span className={`grid h-8 w-8 place-items-center rounded-lg ${tone[c.key]}`}><I size={16} /></span>
              <div className="mt-2 text-2xl font-semibold tabular-nums text-ink-900">{n ?? '–'}</div>
              <div className="text-xs leading-tight text-ink-500">{c.label}</div>
            </button>
          );
        })}
      </div>
      {!!d?.actionNeeded.length && (
        <section className="rounded-2xl border border-amber-200 bg-amber-50/60 p-4" data-testid="portal-action-needed">
          <h2 className="mb-2 flex items-center gap-2 font-semibold text-amber-900"><AlertCircle size={18} />Action needed</h2>
          <ul className="space-y-2">{d.actionNeeded.map((a, i) => (
            <li key={i}><button onClick={() => openTarget(a.target, go)} className="flex w-full items-center gap-3 rounded-xl bg-white px-3 py-3 text-left shadow-sm hover:ring-2 hover:ring-amber-200">
              <span className="min-w-0 flex-1"><span className="block text-sm font-medium text-ink-900">{a.title}</span>{a.detail && <span className="block truncate text-xs text-ink-500">{a.detail}</span>}</span>
              <ChevronRight size={18} className="shrink-0 text-ink-300" /></button></li>))}</ul>
        </section>
      )}
      {!!d?.premium.length && (
        <section className="rounded-2xl border border-ink-100 bg-white p-4 shadow-sm" data-testid="portal-premium-status">
          <div className="mb-2 flex items-center justify-between"><h2 className="font-semibold text-ink-900">Source a product</h2><button onClick={() => go('#/premium')} className="text-xs font-medium text-brand-700">View all</button></div>
          <ul className="divide-y divide-ink-50">{d.premium.slice(0, 4).map((p) => (
            <li key={p.id}><button onClick={() => go(`#/premium/${p.id}`)} className="flex w-full items-center gap-3 py-2.5 text-left">
              <span className="min-w-0 flex-1"><span className="font-mono text-xs font-semibold text-brand-700">{p.reference}</span><span className="block truncate text-sm text-ink-900">{p.product}</span><span className="text-xs text-ink-500">{p.statusLabel}</span></span>
              <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium ${PAY_TONE[p.paymentStatus] ?? ''}`}>{PAY_TEXT[p.paymentStatus] ?? p.paymentStatus}</span></button></li>))}</ul>
        </section>
      )}
      {!!d?.activity.length && (
        <section className="rounded-2xl border border-ink-100 bg-white p-4 shadow-sm" data-testid="portal-activity">
          <h2 className="mb-2 flex items-center gap-2 font-semibold text-ink-900"><Clock3 size={17} />Recent activity</h2>
          <ol className="space-y-2.5 border-l-2 border-brand-100 pl-4">{d.activity.slice(0, 8).map((e, i) => (
            <li key={i}><button onClick={() => openTarget(e.target, go)} className="w-full text-left"><span className="block text-sm text-ink-900">{e.text}{e.reference && <span className="ml-1 font-mono text-xs text-brand-700">{e.reference}</span>}</span><span className="text-xs text-ink-400">{ago(e.at)}</span></button></li>))}</ol>
        </section>
      )}
    </div>
  );
}

/** Manufacturer details shared by Source Easy on this request (only the fields staff chose). */
export function ManufacturerCard({ m }: { m: PortalManufacturer | null | undefined }) {
  if (!m?.details?.length) return null;
  return (
    <section className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4" data-testid="portal-manufacturer">
      <h2 className="mb-2 flex items-center gap-2 font-semibold text-emerald-900"><Factory size={18} />Manufacturer details</h2>
      <dl className="grid gap-2 sm:grid-cols-2">{m.details.map((x) => (
        <div key={x.field} className={x.field === 'note' || x.field === 'address' ? 'sm:col-span-2' : ''}><dt className="text-xs text-emerald-800/80">{x.label}</dt>
          <dd className="break-words text-sm font-medium text-ink-900">{x.field === 'website' ? <a href={x.value} target="_blank" rel="noopener noreferrer" className="text-brand-700 underline">{x.value}</a> : x.field === 'email' ? <a href={`mailto:${x.value}`} className="text-brand-700 underline">{x.value}</a> : x.field === 'phone' ? <a href={`tel:${x.value.replace(/[^\d+]/g, '')}`} className="text-brand-700 underline">{x.value}</a> : x.value}</dd></div>))}</dl>
      <p className="mt-2 text-xs text-emerald-800/80">Shared by Source Easy on {new Date(m.sharedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })}.</p>
    </section>
  );
}
