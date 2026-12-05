import { useCallback, useEffect, useState } from 'react';
import { Factory, History } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useApp } from '../lib/store';
import type { ManufacturerShare as Share } from '../lib/api';
import { fmtDate } from '../i18n';

/**
 * Lead panel card: "Share manufacturer details with customer". Super admin / Marketplace Team pick the supplier and the
 * exact fields, share, update or revoke (audit-logged). Other India roles only see whether it is on. China never sees it.
 */
export function ManufacturerShareCard({ leadId }: { leadId: string }) {
  const { api, session } = useApp();
  const { t } = useTranslation();
  const [d, setD] = useState<Share | null>(null), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const [sup, setSup] = useState(''), [fields, setFields] = useState<string[]>([]), [extra, setExtra] = useState<Record<string, string>>({});
  const china = !!session?.role?.startsWith('CHINA');
  const load = useCallback(async () => {
    if (!api.manufacturerShare || china) return;
    try {
      const x = await api.manufacturerShare(leadId); setD(x); setErr(null);
      const first = x.supplierId ?? x.candidates?.find((c) => c.accepted)?.id ?? x.candidates?.[0]?.id ?? '';
      setSup(first);
      setFields(x.fields?.length ? x.fields : ['name', 'contact', 'phone', 'city']);
      setExtra(Object.fromEntries((x.details ?? []).filter((f) => (x.extraFields ?? []).includes(f.field)).map((f) => [f.field, f.value])));
    } catch { setD(null); }
  }, [api, leadId, china]);
  useEffect(() => { void load(); }, [load]);
  if (!d) return null;
  if (!d.canToggle) return d.enabled ? <p className="mt-6 flex items-center gap-2 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" data-testid="mfr-status"><Factory size={16} />{t('mfr.statusOn')}</p> : null;
  const cand = d.candidates?.find((c) => c.id === sup);
  const toggle = (f: string) => setFields((x) => (x.includes(f) ? x.filter((y) => y !== f) : [...x, f]));
  const save = async (enabled: boolean) => {
    if (!api.setManufacturerShare) return; setBusy(true); setErr(null);
    try { setD(await api.setManufacturerShare(leadId, enabled ? { enabled, supplierId: sup, fields, extra } : { enabled: false })); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const L = d.labels ?? {};
  return (
    <section className="mt-6 rounded-xl border border-ink-200 p-4 dark:border-ink-700" data-testid="mfr-share">
      <div className="flex items-start justify-between gap-3">
        <div><h3 className="flex items-center gap-2 text-sm font-semibold text-ink-900 dark:text-white"><Factory size={16} />{t('mfr.title')}</h3>
          <p className="mt-0.5 text-xs text-ink-500">{d.enabled ? t('mfr.on') : t('mfr.off')}</p></div>
        <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium ${d.enabled ? 'bg-emerald-100 text-emerald-800' : 'bg-ink-100 text-ink-600'}`} data-testid="mfr-state">{d.enabled ? 'ON' : 'OFF'}</span>
      </div>
      {!d.customerCanSee && <p className="mt-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-200">{t('mfr.notShared')}</p>}
      {!d.candidates?.length ? <p className="mt-3 text-sm text-ink-500">{t('mfr.noSupplier')}</p> : (<>
        <label className="mt-3 block text-xs font-medium text-ink-600 dark:text-ink-300">{t('mfr.supplier')}
          <select className="input mt-1" value={sup} onChange={(e) => setSup(e.target.value)} data-testid="mfr-supplier">
            {d.candidates.map((c) => <option key={c.id} value={c.id}>{c.name}{c.accepted ? ` · ${t('mfr.accepted')}` : ''}</option>)}
          </select></label>
        <div className="mt-3 text-xs font-medium text-ink-600 dark:text-ink-300">{t('mfr.fields')}</div>
        <div className="mt-1 grid gap-1.5 sm:grid-cols-2">
          {(d.recordFields ?? []).map((f) => { const v = cand?.values?.[f]; return (
            <label key={f} className={`flex items-start gap-2 rounded-lg border px-2.5 py-2 text-sm ${v ? 'border-ink-200 dark:border-ink-700' : 'border-dashed border-ink-200 opacity-60 dark:border-ink-700'}`}>
              <input type="checkbox" className="mt-0.5" checked={fields.includes(f)} disabled={!v} onChange={() => toggle(f)} data-testid={`mfr-field-${f}`} />
              <span className="min-w-0"><span className="block text-xs text-ink-500">{L[f] ?? f}</span><span className="block truncate text-ink-900 dark:text-ink-100">{v || '—'}</span></span></label>); })}
        </div>
        <div className="mt-3 text-xs font-medium text-ink-600 dark:text-ink-300">{t('mfr.extra')}</div>
        <div className="mt-1 grid gap-2 sm:grid-cols-2">
          {(d.extraFields ?? []).map((f) => (
            <label key={f} className={`flex items-center gap-2 text-sm ${f === 'note' || f === 'address' ? 'sm:col-span-2' : ''}`}>
              <input type="checkbox" checked={fields.includes(f)} onChange={() => toggle(f)} data-testid={`mfr-field-${f}`} />
              <input className="input" placeholder={L[f] ?? f} value={extra[f] ?? ''} onChange={(e) => { setExtra({ ...extra, [f]: e.target.value }); if (e.target.value && !fields.includes(f)) setFields([...fields, f]); }} data-testid={`mfr-extra-${f}`} /></label>))}
        </div>
        {err && <p role="alert" className="mt-2 text-sm text-rose-600">{err}</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          <button className="btn-primary" disabled={busy || !sup} onClick={() => void save(true)} data-testid="mfr-save">{d.enabled ? t('mfr.update') : t('mfr.save')}</button>
          {d.enabled && <button className="btn-outline" disabled={busy} onClick={() => void save(false)} data-testid="mfr-revoke">{t('mfr.revoke')}</button>}
        </div>
      </>)}
      {!!d.audit?.length && <details className="mt-3 text-xs text-ink-500"><summary className="flex cursor-pointer items-center gap-1"><History size={13} />{t('mfr.audit')}</summary>
        <ul className="mt-1 space-y-0.5">{d.audit.map((a, i) => <li key={i}>{fmtDate(a.at)} · {a.action} · {a.by ?? '—'}{a.fields.length ? ` · ${a.fields.map((f) => L[f] ?? f).join(', ')}` : ''}</li>)}</ul></details>}
    </section>
  );
}
