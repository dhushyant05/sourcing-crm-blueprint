import { useEffect, useState } from 'react';
import { BadgeCheck, BellRing, Save, Trash2, Upload } from 'lucide-react';
import { staffReq } from '../catalog/api';

/** Super admin: Firebase (FCM) keys for staff-app push. Same encrypted pattern as the Cashfree card; off until configured. */
type PushView = { configured: boolean; source: 'settings' | 'env' | 'none'; projectId: string | null; serviceAccountEmail: string | null; clientConfigured: boolean;
  appId: string | null; updatedAt: string | null; updatedBy: string | null; unreadable: boolean; devices: number; packageName: string };
type Log = { action: string; by: string | null; at: string; detail: Record<string, unknown> | null };
const when = (s: string | null) => (s ? new Date(s).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) + ' IST' : '—');
const SRC = { settings: 'saved here', env: 'server environment file', none: 'not set' } as const;

export function FirebasePushCard() {
  const [g, setG] = useState<{ data: PushView; history: Log[] } | null>(null);
  const [sa, setSa] = useState(''), [gs, setGs] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null), [busy, setBusy] = useState(false);
  const load = () => staffReq<{ data: PushView; history: Log[] }>('GET', '/api/settings/push').then(setG).catch((e) => setMsg({ ok: false, text: e.message }));
  useEffect(() => { void load(); }, []);
  const run = async (fn: () => Promise<void>) => { setBusy(true); setMsg(null); try { await fn(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } finally { setBusy(false); } };
  const readFile = (f: File | undefined, set: (s: string) => void) => { if (f) void f.text().then(set); };
  const save = () => run(async () => {
    setG(await staffReq('PUT', '/api/settings/push', { ...(sa.trim() ? { serviceAccountJson: sa } : {}), ...(gs.trim() ? { googleServicesJson: gs } : {}) }));
    setSa(''); setGs(''); setMsg({ ok: true, text: 'Saved (encrypted). Staff phones switch to Firebase push the next time the app opens.' });
  });
  const test = (sendToMe: boolean) => run(async () => {
    const r = await staffReq<{ data: { ok: boolean; message: string; sent: number | null } }>('POST', '/api/settings/push/test', { ...(sa.trim() ? { serviceAccountJson: sa } : {}), sendToMe });
    setMsg({ ok: r.data.ok, text: r.data.message + (r.data.sent != null ? ` · test push sent to ${r.data.sent} of your device(s)` : '') }); void load();
  });
  const clear = () => { if (!confirm('Remove the saved Firebase keys? Staff phones fall back to the always-on background alert.')) return;
    void run(async () => { setG(await staffReq('DELETE', '/api/settings/push?confirm=1')); setMsg({ ok: true, text: 'Firebase keys removed.' }); }); };
  const v = g?.data, saved = v?.source === 'settings';
  return (
    <section className="card space-y-3 p-5 text-sm" data-testid="firebase-push-card">
      <div className="flex items-center justify-between gap-2"><p className="flex items-center gap-2 font-medium"><BellRing size={16} />Push notifications (Firebase)</p>
        {v && <span className={`rounded-full px-2 py-0.5 text-xs ${v.configured ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950' : 'bg-amber-50 text-amber-700 dark:bg-amber-950'}`}>{v.configured ? `Active · ${v.projectId}` : 'Off'}</span>}</div>
      <p className="text-xs text-ink-500">Lets the staff app get chat and lead alerts even when it is closed. Until this is set up, phones use an always-on background alert instead.
        In the Firebase console: add an Android app with package <code>{v?.packageName ?? 'com.sourceeasy.app'}</code>, download <b>google-services.json</b>, then Project settings → Service accounts → <b>Generate new private key</b>. Source: <b>{v ? SRC[v.source] : '…'}</b> · registered phones: <b>{v?.devices ?? 0}</b></p>
      {v?.unreadable && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-xs text-amber-800 dark:bg-amber-950">The saved keys can’t be decrypted (the server secret changed). Please upload them again.</p>}
      <label className="block"><span className="label">Service account key (JSON, secret)</span>
        <textarea className="input h-24 font-mono text-xs" autoComplete="off" spellCheck={false} value={sa} placeholder={saved ? `Saved: ${v?.serviceAccountEmail} — leave blank to keep` : '{ "type": "service_account", … }'} onChange={(e) => setSa(e.target.value)} data-testid="push-sa" />
        <span className="mt-1 flex items-center gap-2 text-xs"><Upload size={12} /><input type="file" accept=".json,application/json" onChange={(e) => readFile(e.target.files?.[0], setSa)} /></span></label>
      <label className="block"><span className="label">google-services.json (app config)</span>
        <textarea className="input h-20 font-mono text-xs" autoComplete="off" spellCheck={false} value={gs} placeholder={v?.clientConfigured ? `Saved: app ${v.appId} — leave blank to keep` : '{ "project_info": { … }, "client": [ … ] }'} onChange={(e) => setGs(e.target.value)} data-testid="push-gs" />
        <span className="mt-1 flex items-center gap-2 text-xs"><Upload size={12} /><input type="file" accept=".json,application/json" onChange={(e) => readFile(e.target.files?.[0], setGs)} /></span></label>
      {saved && <p className="text-xs text-ink-500">Last saved by {v?.updatedBy ?? '—'} · {when(v?.updatedAt ?? null)}</p>}
      {msg && <p role={msg.ok ? 'status' : 'alert'} className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-rose-600'}`} data-testid="push-msg">{msg.text}</p>}
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary" disabled={busy || (!sa.trim() && !gs.trim())} onClick={() => void save()}><Save size={16} />Save</button>
        <button className="btn-outline" disabled={busy || (!sa.trim() && !v?.configured && v?.source === 'none')} onClick={() => void test(false)}><BadgeCheck size={16} />Test connection</button>
        {v?.configured && <button className="btn-outline" disabled={busy} onClick={() => void test(true)}><BellRing size={16} />Send test push to my phone</button>}
        {saved && <button className="btn-ghost text-rose-600" disabled={busy} onClick={clear}><Trash2 size={16} />Remove keys</button>}
      </div>
      {!!g?.history.length && <details className="text-xs"><summary className="cursor-pointer text-ink-500">Change log</summary>
        <ul className="mt-2 space-y-1">{g.history.map((h, i) => <li key={i}><b>{h.action.toLowerCase()}</b>{h.detail?.ok != null ? ` · ${h.detail.ok ? 'ok' : 'failed'}` : ''} · {h.by ?? '—'} · {when(h.at)}</li>)}</ul></details>}
    </section>
  );
}
