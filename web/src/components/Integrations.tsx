import { BadgeCheck, Copy, CreditCard, KeyRound, Mail, MessageSquare, Save, Sparkles, Trash2, Inbox, AtSign } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { staffReq } from '../catalog/api';
import { AiIndexCard } from './AiIndex';
import { useApp } from '../lib/store';
import { FirebasePushCard } from './FirebasePushCard';

interface Field { name: string; label: string; kind: 'text' | 'url' | 'number' | 'select' | 'email' | 'host'; secret?: boolean; options?: string[]; default?: string | number; placeholder?: string; help?: string;
  showIf?: { field: string; in: string[] }; value: string | null; saved?: boolean; masked?: string | null }
interface Hist { action: string; by: string | null; at: string; detail: Record<string, unknown> }
export interface IntegrationView { provider: string; title: string; description: string; requiresTest: boolean; enabled: boolean; source: 'settings' | 'env' | 'none'; envConfigured: boolean; unreadable: boolean;
  active: boolean; tested: { ok: boolean; at: string | null; current: boolean }; updatedAt: string | null; updatedBy: string | null; fields: Field[]; readonly?: { webhookUrl?: string; manageUrl?: string; presets?: string }; history: Hist[] }
interface TestResult { ok: boolean; message: string; details?: { chat?: { ok: boolean; model: string; message: string }; embeddings?: { ok: boolean; model: string; message: string; dims?: number } } }

const when = (s: string | null | undefined) => (s ? new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) + ' IST' : '');
const ICON: Record<string, ReactNode> = { mail_server: <AtSign size={16} />, ai_search: <Sparkles size={16} />, email: <Mail size={16} />, support_email: <Inbox size={16} />, sms: <MessageSquare size={16} /> };
const TEST_LABEL: Record<string, { label: string; placeholder: string; type: string } | null> = {
  mail_server: null, ai_search: null, email: { label: 'Send test email to', placeholder: 'you@example.com', type: 'email' },
  support_email: { label: 'Send test email to', placeholder: 'you@example.com', type: 'email' }, sms: { label: 'Send test SMS to', placeholder: '98765 43210', type: 'tel' },
};

function Pill({ v }: { v: IntegrationView }) {
  let cls = 'bg-ink-100 text-ink-600 dark:bg-ink-800 dark:text-ink-300', text = 'Not configured';
  if (v.unreadable) { cls = 'bg-amber-50 text-amber-700 dark:bg-amber-950'; text = 'Re-enter keys'; }
  else if (v.active) { cls = 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950'; text = 'Active'; }
  else if (v.source === 'settings' && v.enabled && v.requiresTest) { cls = 'bg-amber-50 text-amber-700 dark:bg-amber-950'; text = 'Saved · run a test to switch on'; }
  else if (v.source === 'settings') { text = 'Saved · off'; }
  else if (v.source === 'env') { cls = 'bg-sky-50 text-sky-700 dark:bg-sky-950'; text = 'Using server settings'; }
  return <span className={`rounded-full px-2 py-0.5 text-xs ${cls}`} data-testid={`integration-state-${v.provider}`}>{text}</span>;
}

function IntegrationCard({ v, onChange, children }: { v: IntegrationView; onChange: (v: IntegrationView) => void; children?: ReactNode }) {
  const init = useCallback(() => Object.fromEntries(v.fields.filter((f) => !f.secret).map((f) => [f.name, f.value || ''])) as Record<string, string>, [v]);
  const [vals, setVals] = useState<Record<string, string>>(init), [secrets, setSecrets] = useState<Record<string, string>>({}), [enabled, setEnabled] = useState(v.enabled);
  const [to, setTo] = useState(''), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null), [busy, setBusy] = useState(false), [test, setTest] = useState<TestResult | null>(null), [copied, setCopied] = useState(false);
  useEffect(() => { setVals(init()); setSecrets({}); setEnabled(v.enabled); }, [v, init]);
  const saved = v.source === 'settings';
  const cur = (n: string) => vals[n] || '';
  const visible = (f: Field) => !f.showIf || (f.showIf.in.includes(vals[f.showIf.field] || String(v.fields.find((x) => x.name === f.showIf!.field)?.default ?? '')));
  const dirty = enabled !== v.enabled || Object.values(secrets).some(Boolean) || v.fields.some((f) => !f.secret && (vals[f.name] || '') !== (f.value || ''));
  const run = async (fn: () => Promise<void>) => { setBusy(true); setMsg(null); try { await fn(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } finally { setBusy(false); } };
  const send = (extra: Record<string, unknown> = {}) => staffReq<{ data: IntegrationView }>('PUT', `/api/integrations/${v.provider}`, {
    enabled, values: Object.fromEntries(v.fields.filter((f) => !f.secret && visible(f)).map((f) => [f.name, (vals[f.name] || '').trim()])),
    secrets: Object.fromEntries(Object.entries(secrets).filter(([, s]) => s.trim())), ...extra });
  const save = () => run(async () => { const r = await send(); onChange(r.data); setTest(null);
    setMsg({ ok: true, text: v.requiresTest ? 'Saved (encrypted). Now send a test to switch it on.' : 'Saved (encrypted). Applied now, no restart needed.' }); });
  const runTest = () => run(async () => { const r = await staffReq<{ data: TestResult & { view: IntegrationView } }>('POST', `/api/integrations/${v.provider}/test`, { to: to.trim() }); setTest(r.data); onChange(r.data.view);
    setMsg({ ok: r.data.ok, text: r.data.message }); });
  const clearOne = (f: Field) => { if (!confirm(`Remove the saved ${f.label}?`)) return; void run(async () => { const r = await send({ clear: [f.name] }); onChange(r.data); setMsg({ ok: true, text: `${f.label} removed.` }); }); };
  const clearAll = () => { if (!confirm(`Remove all saved ${v.title} settings and keys? The server's own settings (if any) take over.`)) return;
    void run(async () => { const r = await staffReq<{ data: IntegrationView }>('DELETE', `/api/integrations/${v.provider}?confirm=1`); onChange(r.data); setMsg({ ok: true, text: 'Saved settings removed.' }); }); };
  const tl = TEST_LABEL[v.provider];
  const copy = async () => { try { await navigator.clipboard.writeText(v.readonly?.webhookUrl ?? ''); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked */ } };
  return (
    <section className="card space-y-3 p-5 text-sm" data-testid={`integration-${v.provider}`}>
      <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-semibold text-ink-900 dark:text-white">{ICON[v.provider]}{v.title}</h3><Pill v={v} /></div>
      <p className="text-xs text-ink-500">{v.description}</p>
      {v.unreadable && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-xs text-amber-800 dark:bg-amber-950">The saved keys can’t be decrypted (the server secret changed). Please enter them again.</p>}
      <label className="flex items-center gap-2"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} data-testid={`integration-enabled-${v.provider}`} /><span>Enable {v.title}</span></label>
      <div className="grid gap-3 sm:grid-cols-2">
        {v.fields.filter(visible).map((f) => (
          <label key={f.name} className={`block ${f.help && f.help.length > 70 ? 'sm:col-span-2' : ''}`}>
            <span className="label">{f.label}</span>
            {f.secret ? (
              <>
                <input className="input" type="password" autoComplete="new-password" spellCheck={false} value={secrets[f.name] ?? ''} placeholder={f.saved ? 'Blank = keep saved' : f.placeholder ?? ''} onChange={(e) => setSecrets({ ...secrets, [f.name]: e.target.value })} data-testid={`integration-secret-${v.provider}-${f.name}`} />
                {f.saved && <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-500">Saved {f.masked} · {v.updatedBy ?? '—'} · {when(v.updatedAt)}<button type="button" className="btn-ghost px-1 py-0 text-xs text-rose-600" disabled={busy} onClick={() => clearOne(f)}>Remove</button></span>}
              </>
            ) : f.kind === 'select' ? (
              <select className="input" value={cur(f.name) || String(f.default ?? '')} onChange={(e) => setVals({ ...vals, [f.name]: e.target.value })}>{f.options!.map((o) => <option key={o} value={o}>{o}</option>)}</select>
            ) : (
              <input className="input" type={f.kind === 'number' ? 'number' : 'text'} autoComplete="off" spellCheck={false} value={cur(f.name)} placeholder={f.default != null && f.default !== '' ? `${f.default} (default)` : f.placeholder ?? ''} onChange={(e) => setVals({ ...vals, [f.name]: e.target.value })} />
            )}
            {f.help && <span className="mt-1 block text-xs text-ink-400">{f.help}</span>}
          </label>
        ))}
      </div>
      {v.readonly?.webhookUrl && (
        <div><span className="label">Inbound webhook URL (paste in your email provider)</span>
          <div className="flex items-center gap-2"><code className="block flex-1 break-all rounded bg-ink-50 p-2 text-xs dark:bg-ink-900" data-testid="integration-webhook-url">{v.readonly.webhookUrl}</code>
            <button type="button" className="btn-outline px-2" onClick={() => void copy()}><Copy size={14} />{copied ? 'Copied' : 'Copy'}</button></div></div>
      )}
      {v.readonly?.manageUrl && (
        <p className="text-sm text-ink-600 dark:text-ink-300" data-testid="integration-mail-manage">Add mailbox logins (Zoho Mail India or Google app passwords) and mailboxes in <a className="font-medium text-brand-700 hover:underline" href="#/settings?section=mailboxes" onClick={() => setTimeout(() => document.getElementById('mail-admin')?.scrollIntoView({ behavior: 'smooth' }), 50)}>Mailboxes</a> below.
          {v.readonly.presets && <span className="mt-1 block text-xs text-ink-500">{v.readonly.presets}</span>}</p>
      )}
      {tl && (
        <label className="block"><span className="label">{tl.label}</span>
          <input className="input" type={tl.type} autoComplete="off" value={to} placeholder={tl.placeholder} onChange={(e) => setTo(e.target.value)} data-testid={`integration-to-${v.provider}`} /></label>
      )}
      {msg && <p role={msg.ok ? 'status' : 'alert'} className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-rose-600'}`} data-testid={`integration-msg-${v.provider}`}>{msg.text}</p>}
      {test?.details && (
        <ul className="space-y-0.5 text-xs text-ink-500">
          <li>Chat <code>{test.details.chat?.model}</code>: {test.details.chat?.ok ? 'OK' : test.details.chat?.message}</li>
          <li>Embeddings <code>{test.details.embeddings?.model}</code>: {test.details.embeddings?.ok ? `OK${test.details.embeddings.dims ? ` (${test.details.embeddings.dims} dims)` : ''}` : test.details.embeddings?.message}</li>
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary" disabled={busy || !dirty} onClick={() => void save()}><Save size={16} />Save</button>
        <button type="button" className="btn-outline" disabled={busy || dirty || !saved || (!!tl && !to.trim())} title={dirty ? 'Save first — the test uses the saved settings' : undefined} onClick={() => void runTest()} data-testid={`integration-test-${v.provider}`}>
          <BadgeCheck size={16} />{v.provider === 'ai_search' ? 'Test connection' : v.provider === 'sms' ? 'Send test SMS' : 'Send test email'}</button>
        {saved && <button type="button" className="btn-ghost text-rose-600" disabled={busy} onClick={clearAll}><Trash2 size={16} />Remove saved settings</button>}
      </div>
      {dirty && saved && <p className="text-xs text-ink-400">Unsaved changes — save, then test.</p>}
      {v.requiresTest && saved && <p className="text-xs text-ink-500">Last test: {v.tested.at ? `${v.tested.ok ? 'passed' : 'failed'} · ${when(v.tested.at)}${v.tested.ok && !v.tested.current ? ' (settings changed since — test again)' : ''}` : 'not run yet'}</p>}
      {children}
      {!!v.history.length && <details className="text-xs"><summary className="cursor-pointer text-ink-500">Change log</summary>
        <ul className="mt-2 space-y-1">{v.history.map((h, i) => <li key={i}><b>{h.action.toLowerCase()}</b>{h.detail?.ok != null ? ` · ${h.detail.ok ? 'ok' : 'failed'}` : ''}{Array.isArray(h.detail?.changed) && (h.detail.changed as string[]).length ? ` · ${(h.detail.changed as string[]).join(', ')}` : ''} · {h.by ?? '—'} · {when(h.at)}</li>)}</ul></details>}
    </section>
  );
}

/** Super admin: every outside service the platform talks to, configured in-app (encrypted, no restart). */
export function IntegrationsSection() {
  const { api } = useApp();
  const [list, setList] = useState<IntegrationView[] | null>(null), [err, setErr] = useState<string | null>(null);
  useEffect(() => { staffReq<{ data: IntegrationView[] }>('GET', '/api/integrations').then((r) => setList(r.data)).catch((e) => setErr((e as Error).message)); }, []);
  const upd = (v: IntegrationView) => setList((l) => (l ? l.map((x) => (x.provider === v.provider ? v : x)) : l));
  return (
    <section className="mt-6" data-testid="integrations">
      <h2 className="flex items-center gap-2 text-lg font-semibold text-ink-900 dark:text-white"><KeyRound size={18} className="text-ink-400" />Integrations</h2>
      <p className="mt-1 text-sm text-ink-500">Only the super admin sees this. Keys are encrypted on the server, never shown again, and take effect immediately. Anything saved here overrides the server’s .env settings.</p>
      {err && <p className="mt-3 text-sm text-rose-600">{err}</p>}
      <div className="mt-4 grid items-start gap-4 xl:grid-cols-2">
        {/* Mail server, Email sending and Support email are unused in Settings now: sending and receiving go through Settings → Mailboxes. The API still accepts them. */}
        {list?.filter((v) => !['mail_server', 'email', 'support_email'].includes(v.provider)).map((v) => <IntegrationCard key={v.provider} v={v} onChange={upd}>{v.provider === 'ai_search' && api.aiIndex ? <div className="-mx-5 -mb-5 border-t border-ink-100 dark:border-ink-800"><AiIndexCard embedded key={`${v.updatedAt}-${v.active}`} /></div> : null}</IntegrationCard>)}
        <section className="card flex items-start gap-3 p-5 text-sm" data-testid="integration-razorpay">
          <CreditCard size={18} className="mt-0.5 text-ink-400" />
          <div><h3 className="font-semibold text-ink-900 dark:text-white">Payment gateway (Razorpay)</h3>
            <p className="mt-1 text-xs text-ink-500">Key ID, Key Secret and webhook secret for Source a product payments are entered under Premium sourcing → Fees &amp; payment → Payment gateway, with the same encryption. Cashfree keys are still kept there if you ever switch back.</p>
            <a className="btn-outline mt-3 inline-flex" href="#/premium">Open Premium sourcing → Fees &amp; payment</a></div>
        </section>
        {api.storage && <FirebasePushCard />}
      </div>
    </section>
  );
}
