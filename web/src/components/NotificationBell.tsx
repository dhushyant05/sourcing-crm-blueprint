import { Bell, CheckCheck, CornerDownLeft, Inbox, UserCheck, CheckCircle2, XCircle, Package, Ship, Timer, AlarmClock, Flame , MessageSquare } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { clsx } from 'clsx';
import { useTranslation } from 'react-i18next';
import { useApp } from '../lib/store';
import type { AppNotification } from '../lib/types';
import { fmtDate } from '../i18n';
import { Avatar } from './ui';
import { createPortal } from 'react-dom';
import { desktopNotify, playBell, setupAlerts } from '../lib/live';
import { openChatDock } from '../lib/chat-dock';

/** Text uses only the SE reference + product summary (never customer details), so it is safe for China recipients. */
export function notifText(t: (k: string, o?: any) => string, n: AppNotification) {
  const ref = n.leadRef ?? '—', office = n.office === 'CHINA' ? t('leads.officeChina') : t('leads.officeIndia');
  if (n.kind === 'CUSTOMER_REGISTRATION') return t('notif.customerRegistration', { name: n.product ?? '', defaultValue: 'New customer registration: {{name}}' });
  if (n.kind === 'MAIL') return t('notif.mail', { what: n.product ?? '', defaultValue: 'New email · {{what}}' });
  if (n.kind === 'QUEUE') return n.byName ? t('notif.QUEUE', { ref, office }) : t('notif.newEnquiry', { ref });
  const base = t(n.byName ? `notif.${n.kind}` : `notif.${n.kind}_nobody`, { by: n.byName, ref });
  const d = n.detail ? String(n.detail) : '';
  const [k, v] = d.split(':');
  const extra = k === 'production' ? t(`orders.prod.${v}`) : k === 'ship' ? t(`ship.st.${v}`) : k === 'payment' ? `${t('notif.payment')}: ${t(`orders.pay.${v}`)}` : '';
  if (d && ['SENT_BACK', 'INFO_PROVIDED', 'REVISE_REQUESTED', 'QUOTE_REVISED'].includes(n.kind)) return `${base} — “${d}”`;
  return extra ? `${base} — ${extra}` : base;
}

export function NotificationBell({ openLead }: { openLead: (id: string) => void }) {
  const { api, session, people } = useApp();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false), [data, setData] = useState<{ data: AppNotification[]; unread: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // In-app popups (with the bell): SLA warnings/breaches stay until dismissed, others fade after 10 s.
  const [toasts, setToasts] = useState<AppNotification[]>([]);
  const dropToast = (id: string) => setToasts((x) => x.filter((y) => y.id !== id));
  const toastRef = useRef((n: AppNotification) => {
    setToasts((x) => [n, ...x.filter((y) => y.id !== n.id)].slice(0, 4));
    if (n.kind === 'MAIL') dispatchEvent(new CustomEvent('se-mail'));
    if (n.kind !== 'SLA_WARN' && n.kind !== 'SLA_BREACH') setTimeout(() => setToasts((x) => x.filter((y) => y.id !== n.id)), 10_000);
  });
  const seen = useRef<Set<string> | null>(null);
  const alertRef = useRef<(n: AppNotification) => void>(() => {});
  // Poll fallback: anything unread we have not seen yet (stream was down) still rings once.
  const load = useCallback(() => { api.notifications().then((d) => {
    const first = !seen.current; seen.current ??= new Set();
    const fresh = d.data.filter((n) => !n.read && !seen.current!.has(n.id));
    d.data.forEach((n) => seen.current!.add(n.id));
    if (!first && fresh.length) alertRef.current(fresh[0]);
    setData(d);
  }).catch(() => {}); }, [api]);
  const openRef = useRef(openLead); openRef.current = openLead;
  const openTargetRef = useRef<(n: AppNotification) => void>((n) => { if (n.leadId) openRef.current(n.leadId); });
  const tRef = useRef(t); tRef.current = t;
  const china = session?.role?.startsWith('CHINA') ?? false;
  // Real-time: SSE stream, with a 15 s poll + reload on tab focus as the fallback.
  useEffect(() => {
    setupAlerts();
    load(); const i = setInterval(load, 15_000);
    const vis = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', vis); addEventListener('focus', vis);
    const ac = new AbortController(); let stop = false;
    const onEv = (ev: string, d: any) => {
      if (ev === 'hello') { setData((x) => (x ? { ...x, unread: d.unread } : x)); return; }
      if (ev === 'change') { window.dispatchEvent(new CustomEvent('se:data', { detail: d })); return; }
      if (ev !== 'notification') return;
      const n = d.notification as AppNotification;
      if (seen.current?.has(n.id)) return;
      (seen.current ??= new Set()).add(n.id);
      setData((x) => ({ unread: d.unread, data: [n, ...(x?.data ?? []).filter((y) => y.id !== n.id)].slice(0, 50) }));
      alert(n);
    };
    const alert = (n: AppNotification) => {
      (window as any).__seLive = ((window as any).__seLive ?? 0) + 1;
      playBell();
      toastRef.current(n);
      // Privacy: China users see only the SE reference + product; India sees the usual message.
      const ref = n.leadRef ?? 'Source Easy';
      const body = china ? [ref, n.product].filter(Boolean).join(' · ') : [notifText(tRef.current, n), n.product].filter(Boolean).join('\n');
      desktopNotify(china ? ref : 'Source Easy', body, n.id, () => openTargetRef.current(n));
    };
    alertRef.current = alert;
    (async () => {
      let delay = 2000;
      while (!stop && api.streamNotifications) {
        const t0 = Date.now();
        try { await api.streamNotifications(onEv, ac.signal); } catch { /* reconnect below */ }
        if (stop) break;
        if (Date.now() - t0 > 30_000) delay = 2000;
        load(); await new Promise((r) => setTimeout(r, delay)); delay = Math.min(delay * 2, 30_000);
      }
    })();
    return () => { stop = true; ac.abort(); clearInterval(i); document.removeEventListener('visibilitychange', vis); removeEventListener('focus', vis); };
  }, [load, api, china]);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener('mousedown', h); return () => removeEventListener('mousedown', h);
  }, [open]);
  /** Shipping-request notifications carry the request id (not a lead id): open it on the Shipping page. */
  const openTarget = (n: AppNotification) => {
    if (n.kind === 'SHIP_READY' && n.leadId) { sessionStorage.openChinaShippingRequest = n.leadId; location.hash = '/shipping'; dispatchEvent(new CustomEvent('open-china-shipping-request', { detail: n.leadId })); return; }
    if ((n.kind === 'SHIP_REQUEST' || n.kind === 'SHIP_REQUEST_UPDATE' || n.kind === 'SHIP_SLA_WARN' || n.kind === 'SHIP_SLA_BREACH') && n.leadId) { sessionStorage.openShippingRequest = n.leadId; location.hash = '/shipping'; dispatchEvent(new CustomEvent('open-shipping-request', { detail: n.leadId })); return; }
    if (n.kind === 'CUSTOMER_REGISTRATION') { location.hash = '/customers'; return; }
    if (n.kind === 'MAIL') { const [, mb, th] = String(n.detail ?? '').split(':'); location.hash = `/mail?mailbox=${encodeURIComponent(mb ?? '')}&thread=${encodeURIComponent(th ?? '')}`; return; }
    if (n.kind === 'CHAT_MESSAGE' && n.conversationId && !n.leadId) { openChatDock({ conversationId: n.conversationId }); return; }
    if (n.kind === 'CHAT_MESSAGE' && n.conversationId && n.leadId) { openChatDock({ leadId: n.leadId, conversationId: n.conversationId }); return; }
    if (n.leadId) openLead(n.leadId);
  };
  openTargetRef.current = openTarget;
  const click = async (n: AppNotification) => {
    setOpen(false);
    if (!n.read) { await api.markNotificationRead(n.id).catch(() => {}); load(); }
    openTarget(n);
  };
  const unread = data?.unread ?? 0;
  const Icon = (n: AppNotification) => (n.kind === 'RETURNED' || n.kind === 'SENT_BACK' ? CornerDownLeft : n.kind === 'QUEUE' ? Inbox : n.kind === 'QUOTE_ACCEPTED' || n.kind === 'LEAD_COMPLETED' ? CheckCircle2 : n.kind === 'QUOTE_REJECTED' || n.kind === 'LEAD_CLOSED' || n.kind === 'QUOTE_REVERTED' ? XCircle : n.kind === 'REVISE_REQUESTED' ? CornerDownLeft : n.kind === 'ORDER_SHIPPED' ? Ship : n.kind === 'SLA_WARN' ? Timer : n.kind === 'SLA_BREACH' ? AlarmClock : n.kind === 'PRIORITY' ? Flame : n.kind === 'CHAT_MESSAGE' ? MessageSquare : n.kind.startsWith('ORDER') ? Package : n.kind === 'SHIPMENT_UPDATE' ? Ship : UserCheck);
  return (
    <div className="relative" ref={box}>
      <button data-testid="notif-bell" className="btn-ghost relative p-2" aria-label={t('header.notifications')} onClick={() => { setOpen(!open); if (!open) load(); }}>
        <Bell size={18} />
        {unread > 0 && <span data-testid="notif-badge" className="absolute -right-0.5 -top-0.5 min-w-[18px] rounded-full bg-rose-500 px-1 text-center text-[10px] font-semibold leading-[18px] text-white">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div data-testid="notif-panel" className="absolute right-0 z-50 mt-2 w-[22rem] max-w-[92vw] overflow-hidden rounded-2xl border border-ink-200 bg-white shadow-lift dark:border-ink-800 dark:bg-ink-900">
          <div className="flex items-center border-b border-ink-100 px-4 py-3 dark:border-ink-800">
            <span className="text-sm font-semibold text-ink-900 dark:text-white">{t('notif.title')}</span>
            {unread > 0 && <span className="ml-2 text-xs text-ink-500">{t('notif.unread', { n: unread })}</span>}
            {unread > 0 && <button className="ml-auto inline-flex items-center gap-1 text-xs text-brand-600" onClick={async () => { await api.markNotificationRead().catch(() => {}); load(); }}><CheckCheck size={14} />{t('notif.markAll')}</button>}
          </div>
          <ul className="max-h-96 overflow-y-auto">
            {!data?.data.length && <li className="px-4 py-8 text-center text-sm text-ink-500">{t('notif.none')}</li>}
            {data?.data.map((n) => { const I = Icon(n); return (
              <li key={n.id}>
                <button data-testid="notif-item" onClick={() => void click(n)} className={clsx('flex w-full gap-3 px-4 py-3 text-left transition hover:bg-ink-50 dark:hover:bg-ink-800', !n.read && 'bg-brand-50/50 dark:bg-brand-500/5')}>
                  {n.byName && people[n.byName] ? <Avatar name={n.byName} src={people[n.byName]} className="mt-0.5" /> : <span className={clsx('mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full', n.kind === 'RETURNED' || n.kind === 'SENT_BACK' || n.kind === 'REVISE_REQUESTED' ? 'bg-amber-100 text-amber-700' : n.kind === 'QUEUE' ? 'bg-ink-100 text-ink-600' : 'bg-brand-100 text-brand-700')}><I size={15} /></span>}
                  <span className="min-w-0 flex-1">
                    <span className={clsx('block text-sm', n.read ? 'text-ink-600 dark:text-ink-300' : 'font-medium text-ink-900 dark:text-white')}>{notifText(t, n)}</span>
                    {n.product && <span className="block truncate text-xs text-ink-500">{n.product}</span>}
                    <span className="block text-[11px] text-ink-400">{fmtDate(n.createdAt, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                  </span>
                  {!n.read && <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-brand-500" />}
                </button>
              </li>
            ); })}
          </ul>
        </div>
      )}
      {toasts.length > 0 && createPortal(<div className="fixed bottom-4 right-4 z-[120] flex w-[22rem] max-w-[calc(100vw-2rem)] flex-col gap-2">
        {toasts.map((n) => { const I = Icon(n), sla = n.kind === 'SLA_WARN' || n.kind === 'SLA_BREACH'; return (
          <div key={n.id} role="alert" data-testid="notif-toast" className={clsx('flex gap-3 rounded-xl border p-3 shadow-lift', n.kind === 'SLA_BREACH' ? 'border-rose-300 bg-rose-50 dark:border-rose-500/40 dark:bg-rose-950' : n.kind === 'SLA_WARN' ? 'border-amber-300 bg-amber-50 dark:border-amber-500/40 dark:bg-amber-950' : 'border-ink-200 bg-white dark:border-ink-700 dark:bg-ink-900')}>
            <span className={clsx('mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full', sla ? (n.kind === 'SLA_BREACH' ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-700') : 'bg-brand-100 text-brand-700')}><I size={15} /></span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-ink-900 dark:text-white">{china ? (n.leadRef ?? 'Source Easy') : notifText(t, n)}</span>
              {n.product && <span className="block truncate text-xs text-ink-500">{n.product}</span>}
              <span className="mt-1.5 flex gap-3 text-xs">
                <button className="font-medium text-brand-700 dark:text-brand-300" onClick={() => { dropToast(n.id); void click(n); }}>{t('notif.toastOpen')}</button>
                <button className="text-ink-500" onClick={() => dropToast(n.id)}>{t('notif.toastClose')}</button>
              </span>
            </span>
          </div>); })}
      </div>, document.body)}
    </div>
  );
}
