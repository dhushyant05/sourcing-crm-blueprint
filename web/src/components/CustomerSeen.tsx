import { useEffect, useRef, useState } from 'react';
import { useApp } from '../lib/store';

export type SeenInfo = { online: boolean; lastSeenAt: string | null };

/**
 * Is the customer here right now? (Customer support desk only: India team, Marketplace Team, super admin; the server refuses China.)
 * Loads on mount, follows the live `cpresence` events, and re-reads every 30 s so "Last seen" stays fresh.
 */
export function useCustomerSeen(ids: Array<string | null | undefined>): Record<string, SeenInfo> {
  const { api } = useApp();
  const [seen, setSeen] = useState<Record<string, SeenInfo>>({});
  const key = [...new Set(ids.filter((x): x is string => !!x))].sort().join(',');
  const denied = useRef(false);
  useEffect(() => {
    if (!key || !api.customerPresence || denied.current) return;
    let live = true;
    const load = () => api.customerPresence!(key.split(',')).then((r) => { if (live) setSeen((s) => ({ ...s, ...r })); }).catch(() => { denied.current = true; });
    void load();
    const t = setInterval(() => { if (!denied.current && document.visibilityState !== 'hidden') void load(); }, 30_000);
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (d?.type !== 'cpresence' || !d.customerId) return;
      const id = String(d.customerId);
      if (!key.split(',').includes(id)) return;
      setSeen((s) => ({ ...s, [id]: { online: !!d.online, lastSeenAt: d.online ? s[id]?.lastSeenAt ?? null : new Date().toISOString() } }));
    };
    addEventListener('se:data', h);
    return () => { live = false; clearInterval(t); removeEventListener('se:data', h); };
  }, [api, key]);
  return seen;
}

export function agoText(iso: string | null, now = Date.now()): string {
  if (!iso) return '';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60); if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24); return `${d} d ago`;
}

/** Green dot + "Online", or grey dot + "Last seen 5 min ago" ("Offline" if never seen). */
export function SeenBadge({ info, dotOnly = false }: { info?: SeenInfo; dotOnly?: boolean }) {
  if (!info) return null;
  const label = info.online ? 'Online' : info.lastSeenAt ? `Last seen ${agoText(info.lastSeenAt)}` : 'Offline';
  return (
    <span data-testid="customer-seen" data-online={info.online ? '1' : '0'} title={label} className="inline-flex items-center gap-1 text-[11px] text-ink-500">
      <span className={`inline-block h-2 w-2 rounded-full ${info.online ? 'bg-emerald-500' : 'bg-ink-300'}`} />
      {!dotOnly && <span className={info.online ? 'font-medium text-emerald-700' : ''}>{label}</span>}
    </span>
  );
}
