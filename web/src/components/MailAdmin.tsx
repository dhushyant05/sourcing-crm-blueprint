import { CheckCircle2, KeyRound, Mail, Plus, Trash2, XCircle } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { staffReq } from '../catalog/api';

interface Preset { id: string; label: string; imap: string; smtp: string; help: string }
interface Account { id: string; login: string; provider: string; providerLabel: string; servers: { imapHost: string; imapPort: number; smtpHost: string; smtpPort: number; smtpSecurity: string }; enabled: boolean; passwordSaved: boolean; lastOkAt: string | null; lastError: string | null }
interface Mailbox { id: string; address: string; displayName: string; kind: 'PERSONAL' | 'SHARED'; ownerUserId: string | null; ownerName: string | null; audience: 'INDIA' | 'CHINA'; roles: string[]; memberIds: string[]; accountId: string | null; catchAll: boolean; enabled: boolean }
interface Admin { presets: Preset[]; accounts: Account[]; mailboxes: Mailbox[]; staff: { id: string; name: string; email: string; role: string }[]; roleOptions: { INDIA: string[]; CHINA: string[] }; enabled: boolean; domain: string; fromName: string; pollSeconds: number; initialDays: number; notifyMailbox: string | null; defaultSender: string | null; audit: { action: string; by: string; at: string; detail: unknown }[] }
type MbForm = Partial<Mailbox> & { address: string };

const when = (s: string | null) => (s ? new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) + ' IST' : '—');
const roleName = (r: string) => r.toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/** Super admin: mailbox logins (Zoho Mail India / Google app passwords) and the mailboxes people see. */
export function MailAdmin() {
  const [d, setD] = useState<Admin | null>(null), [err, setErr] = useState<string | null>(null), [msg, setMsg] = useState<string | null>(null);
  const [acc, setAcc] = useState<{ id?: string; login: string; provider: string; password: string; inbox?: boolean } | null>(null);
  const [mb, setMb] = useState<MbForm | null>(null), [busy, setBusy] = useState(false);
  const [opt, setOpt] = useState<{ domain: string; fromName: string; pollSeconds: string; initialDays: string } | null>(null);
  const load = useCallback(async () => { try { const data = (await staffReq<{ data: Admin }>('GET', '/api/mail/admin')).data; setD(data); setOpt({ domain: data.domain ?? '', fromName: data.fromName ?? 'Source Easy', pollSeconds: String(data.pollSeconds ?? 60), initialDays: String(data.initialDays ?? 30) }); } catch (e) { setErr((e as Error).message); } }, []);
  useEffect(() => { void load(); if (new URLSearchParams(location.hash.split('?')[1] || '').get('section') === 'mailboxes') setTimeout(() => document.getElementById('mail-admin')?.scrollIntoView({ behavior: 'smooth' }), 300); }, [load]);
  const run = async (fn: () => Promise<unknown>, ok?: string) => { setBusy(true); setErr(null); setMsg(null); try { await fn(); if (ok) setMsg(ok); await load(); return true; } catch (e) { setErr((e as Error).message); return false; } finally { setBusy(false); } };
  if (!d) return <section id="mail-admin" className="card mt-6 p-6 text-sm text-ink-500">{err ?? 'Loading mailboxes…'}</section>;
  const preset = d.presets.find((p) => p.id === acc?.provider);
  const domainLogin = d.domain ? d.accounts.find((a) => a.login.endsWith(`@${d.domain}`)) : undefined;

  return (
    <section id="mail-admin" className="card mt-6 p-6" data-testid="mail-admin">
      <h2 className="flex items-center gap-2 font-semibold text-ink-900 dark:text-white"><Mail size={18} className="text-brand-600" />Mailboxes (own email)</h2>
      <p className="mt-1 text-sm text-ink-500">Connect your company mailboxes: an existing Gmail address, or @{d.domain || 'your domain'} addresses at Zoho Mail (India) or Google Workspace. Each login uses an app password, which is stored encrypted and never shown again. Personal mailboxes are private to their owner.</p>
      <div className="mt-4 rounded-lg border border-ink-100 p-4 dark:border-ink-800" data-testid="mail-switch">
        <label className="flex items-center gap-2 text-sm font-medium text-ink-800 dark:text-ink-100">
          <input type="checkbox" checked={d.enabled} disabled={busy} data-testid="mail-enabled" onChange={(e) => void run(() => staffReq('PUT', '/api/integrations/mail_server', { enabled: e.target.checked }), e.target.checked ? 'Mail is on. New mail will appear within a minute.' : 'Mail is off. The inbox will not check for new mail, and login emails will not be sent.')} />
          Mail is on
        </label>
        {!d.enabled && <p className="mt-2 text-xs text-amber-800 dark:text-amber-200" data-testid="mail-off-banner">Mail is switched off, so the inbox stays empty and login emails are not sent — even if a login Test says “signed in”.</p>}
      </div>

      <form className="mt-4 grid gap-3 rounded-lg border border-ink-100 p-4 dark:border-ink-800 sm:grid-cols-2" data-testid="mail-options" onSubmit={(e) => { e.preventDefault(); if (!opt) return; void run(() => staffReq('PUT', '/api/integrations/mail_server', { values: { domain: opt.domain, fromName: opt.fromName, pollSeconds: opt.pollSeconds, initialDays: opt.initialDays } }), 'Mail settings saved'); }}>
        <label className="label">Email domain<input className="input mt-1" value={opt?.domain ?? ''} onChange={(e) => setOpt({ ...(opt ?? { domain: '', fromName: 'Source Easy', pollSeconds: '60', initialDays: '30' }), domain: e.target.value })} placeholder="sourceeasy.in" /></label>
        <label className="label">Sender name for login and notification emails<input className="input mt-1" value={opt?.fromName ?? ''} onChange={(e) => setOpt({ ...(opt ?? { domain: '', fromName: '', pollSeconds: '60', initialDays: '30' }), fromName: e.target.value })} placeholder="Source Easy" /></label>
        <label className="label">Check for new mail every (seconds)<input className="input mt-1" type="number" min={20} max={3600} value={opt?.pollSeconds ?? ''} onChange={(e) => setOpt({ ...(opt ?? { domain: '', fromName: 'Source Easy', pollSeconds: '', initialDays: '30' }), pollSeconds: e.target.value })} /></label>
        <label className="label">On first connect, import the last (days)<input className="input mt-1" type="number" min={1} max={365} value={opt?.initialDays ?? ''} onChange={(e) => setOpt({ ...(opt ?? { domain: '', fromName: 'Source Easy', pollSeconds: '60', initialDays: '' }), initialDays: e.target.value })} /></label>
        <div className="sm:col-span-2"><button className="btn-outline" disabled={busy} type="submit">Save mail settings</button></div>
      </form>

      <h3 className="mt-5 text-sm font-semibold text-ink-800 dark:text-ink-100">Mailbox logins</h3>
      <ul className="mt-2 divide-y divide-ink-100 rounded-lg border border-ink-100 dark:divide-ink-800 dark:border-ink-800" data-testid="mail-accounts">
        {d.accounts.length === 0 && <li className="p-3 text-sm text-ink-500">No logins yet.</li>}
        {d.accounts.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
            <span className="min-w-0 flex-1"><span className="font-medium">{a.login}</span> <span className="text-ink-400">· {a.providerLabel}</span>
              <span className="block text-xs text-ink-500">IMAP {a.servers.imapHost}:{a.servers.imapPort} · SMTP {a.servers.smtpHost}:{a.servers.smtpPort} {a.servers.smtpSecurity.toUpperCase()} · {a.passwordSaved ? 'App password saved' : 'No password'}</span>
              <span className="block text-xs">{a.lastError ? <span className="text-rose-600">Last check failed: {a.lastError}</span> : <span className="text-ink-400">Last good check {when(a.lastOkAt)}</span>}</span></span>
            <button className="btn-outline px-3 py-1.5 text-xs" disabled={busy} onClick={() => void run(async () => { const r = await staffReq<{ data: { ok: boolean; imap: string; smtp: string } }>('POST', `/api/mail/admin/accounts/${a.id}/test`); if (!r.data.ok) throw new Error(`IMAP: ${r.data.imap} · SMTP: ${r.data.smtp}`); }, `${a.login}: IMAP and SMTP sign-in OK (nothing was sent)`)}>Test</button>
            <button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => setAcc({ id: a.id, login: a.login, provider: a.provider, password: '' })}><KeyRound size={13} />Change</button>
            <button className="btn-ghost p-1.5 text-rose-600" aria-label={`Remove ${a.login}`} onClick={() => { if (confirm(`Remove the saved login for ${a.login}? Mail at the host is not touched.`)) void run(() => staffReq('DELETE', `/api/mail/admin/accounts/${a.id}?confirm=1`), 'Login removed'); }}><Trash2 size={14} /></button>
          </li>
        ))}
      </ul>
      {!acc && <button className="btn-outline mt-2" onClick={() => setAcc({ login: '', provider: d.accounts.length ? 'zoho_in' : 'google', password: '', inbox: d.mailboxes.length === 0 })} data-testid="mail-add-account"><Plus size={15} />Add login</button>}
      {acc && <form className="mt-3 grid gap-3 rounded-lg bg-ink-50 p-4 dark:bg-ink-800/50 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void run(async () => {
          const r = await staffReq<{ data: { id: string; login: string } }>(acc.id ? 'PUT' : 'POST', `/api/mail/admin/accounts${acc.id ? `/${acc.id}` : ''}`, { login: acc.login, provider: acc.provider, ...(acc.password ? { password: acc.password } : {}) });
          // Quick start (e.g. one Gmail address): a shared India inbox for this address that catches all mail and sends system email.
          if (!acc.id && acc.inbox && !d.mailboxes.some((b) => b.address === r.data.login)) {
            await staffReq('POST', '/api/mail/admin/mailboxes', { address: r.data.login, displayName: 'Source Easy', kind: 'SHARED', audience: 'INDIA', catchAll: !d.mailboxes.some((b) => b.catchAll), accountId: r.data.id });
            await staffReq('PUT', '/api/integrations/mail_server', { enabled: true, values: { notifyMailbox: d.notifyMailbox || r.data.login } });
          }
        }, 'Login saved').then((ok) => ok && setAcc(null)); }} data-testid="mail-account-form">
        <label className="label">Provider<select className="input mt-1" value={acc.provider} onChange={(e) => setAcc({ ...acc, provider: e.target.value })}>{d.presets.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
        <label className="label">Email address (login)<input className="input mt-1" type="email" value={acc.login} onChange={(e) => setAcc({ ...acc, login: e.target.value })} placeholder={`support@${d.domain || 'sourceeasy.in'}`} required /></label>
        <label className="label sm:col-span-2">App password<input className="input mt-1" type="password" autoComplete="new-password" value={acc.password} onChange={(e) => setAcc({ ...acc, password: e.target.value })} placeholder={acc.id ? 'Leave blank to keep the saved one' : ''} /></label>
        {!acc.id && <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={!!acc.inbox} onChange={(e) => setAcc({ ...acc, inbox: e.target.checked })} data-testid="mail-account-inbox" />Also add it as a shared India inbox{d.notifyMailbox ? '' : ' and use it to send login details and customer emails'}</label>}
        {preset && <p className="text-xs text-ink-500 sm:col-span-2">IMAP {preset.imap} · SMTP {preset.smtp}. {preset.help}</p>}
        <div className="flex gap-2 sm:col-span-2"><button className="btn-primary" disabled={busy}>Save login</button><button type="button" className="btn-ghost" onClick={() => setAcc(null)}>Cancel</button></div>
      </form>}

      <div className="mt-6 rounded-lg border border-ink-100 p-4 dark:border-ink-800" data-testid="mail-default-sender">
        <label className="label">Send login details and customer emails from
          <select className="input mt-1 max-w-md" value={d.notifyMailbox ?? ''} disabled={busy}
            onChange={(e) => void run(() => staffReq('PUT', '/api/integrations/mail_server', { values: { notifyMailbox: e.target.value } }), 'Default sender saved')}>
            <option value="">Automatic{d.defaultSender && !d.notifyMailbox ? ` (now ${d.defaultSender})` : ''}</option>
            {d.mailboxes.filter((b) => b.enabled && b.accountId).map((b) => <option key={b.id} value={b.address}>{b.displayName} &lt;{b.address}&gt;</option>)}
          </select></label>
        <p className="mt-1 text-xs text-ink-500">{d.defaultSender ? <>System emails go out as “{d.fromName || 'Source Easy'}” &lt;{d.defaultSender}&gt;, and replies come back to the same address.</> : 'No mailbox can send yet. Add a login and a mailbox first.'} Moving to Zoho later? Add the Zoho login and mailbox, then pick it here.</p>
      </div>

      <h3 className="mt-6 text-sm font-semibold text-ink-800 dark:text-ink-100">Mailboxes</h3>
      <ul className="mt-2 divide-y divide-ink-100 rounded-lg border border-ink-100 dark:divide-ink-800 dark:border-ink-800" data-testid="mail-mailboxes">
        {d.mailboxes.length === 0 && <li className="p-3 text-sm text-ink-500">No mailboxes yet.</li>}
        {d.mailboxes.map((b) => (
          <li key={b.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
            <span className="min-w-0 flex-1"><span className="font-medium">{b.displayName}</span> <span className="text-ink-500">&lt;{b.address}&gt;</span>
              {b.catchAll && <span className="ml-2 rounded bg-brand-50 px-1.5 text-[11px] text-brand-700">Catch-all</span>}{!b.enabled && <span className="ml-2 rounded bg-ink-100 px-1.5 text-[11px]">Off</span>}
              <span className="block text-xs text-ink-500">{b.kind === 'PERSONAL' ? `Personal · ${b.ownerName ?? '—'} (private)` : `Shared · ${b.audience === 'CHINA' ? 'China office' : 'India office'} · ${b.roles.map(roleName).join(', ') || 'members only'}`} · {d.accounts.find((a) => a.id === b.accountId)?.login ?? 'no login linked'}</span></span>
            <button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => setMb({ ...b })}>Edit</button>
            <button className="btn-ghost p-1.5 text-rose-600" aria-label={`Remove ${b.address}`} onClick={() => { if (confirm(`Remove ${b.address} from Source Easy? The mail stays at the mail host.`)) void run(() => staffReq('DELETE', `/api/mail/admin/mailboxes/${b.id}?confirm=1`), 'Mailbox removed'); }}><Trash2 size={14} /></button>
          </li>
        ))}
      </ul>
      {!mb && <div className="mt-2 flex flex-wrap gap-2">
        <button className="btn-outline" onClick={() => setMb({ address: '', displayName: '', kind: 'PERSONAL', audience: 'INDIA', roles: [], memberIds: [], accountId: d.accounts[0]?.id ?? null, catchAll: false, enabled: true })} data-testid="mail-add-mailbox"><Plus size={15} />Add mailbox</button>
        {domainLogin && <button className="btn-ghost" disabled={busy} onClick={() => void run(async () => { const r = await staffReq<{ data: { created: string[] } }>('POST', '/api/mail/admin/mailboxes/standard', { accountId: domainLogin.id }); if (!r.data.created.length) throw new Error('support@, sourcing@ and sales@ already exist'); }, 'Added support@, sourcing@ and sales@')}>Add support@, sourcing@, sales@</button>}
      </div>}
      {mb && <form className="mt-3 grid gap-3 rounded-lg bg-ink-50 p-4 dark:bg-ink-800/50 sm:grid-cols-2" data-testid="mail-mailbox-form" onSubmit={(e) => { e.preventDefault();
        const body = { address: mb.address, displayName: mb.displayName, kind: mb.kind, ownerUserId: mb.kind === 'PERSONAL' ? mb.ownerUserId : null, audience: mb.audience, roles: mb.kind === 'SHARED' ? mb.roles : [], memberIds: mb.kind === 'SHARED' ? mb.memberIds : [], accountId: mb.accountId || null, catchAll: !!mb.catchAll, enabled: mb.enabled !== false };
        void run(() => staffReq(mb.id ? 'PUT' : 'POST', `/api/mail/admin/mailboxes${mb.id ? `/${mb.id}` : ''}`, body), 'Mailbox saved').then((ok) => ok && setMb(null)); }}>
        <label className="label">Address<input className="input mt-1" type="email" required value={mb.address} onChange={(e) => setMb({ ...mb, address: e.target.value })} placeholder={`priya@${d.domain || 'sourceeasy.in'}`} /></label>
        <label className="label">Display name<input className="input mt-1" value={mb.displayName ?? ''} onChange={(e) => setMb({ ...mb, displayName: e.target.value })} placeholder="Priya · Source Easy" /></label>
        <label className="label">Type<select className="input mt-1" value={mb.kind} onChange={(e) => setMb({ ...mb, kind: e.target.value as Mailbox['kind'] })}><option value="PERSONAL">Personal (one person, private)</option><option value="SHARED">Shared (team inbox)</option></select></label>
        <label className="label">Login it uses<select className="input mt-1" value={mb.accountId ?? ''} onChange={(e) => setMb({ ...mb, accountId: e.target.value || null })}><option value="">— none yet —</option>{d.accounts.map((a) => <option key={a.id} value={a.id}>{a.login}</option>)}</select>
          <span className="mt-1 block text-xs font-normal text-ink-400">An alias can share its owner’s login.</span></label>
        {mb.kind === 'PERSONAL' ? <label className="label sm:col-span-2">Owner<select className="input mt-1" value={mb.ownerUserId ?? ''} onChange={(e) => setMb({ ...mb, ownerUserId: e.target.value || null })} required><option value="">Choose a person</option>{d.staff.map((s) => <option key={s.id} value={s.id}>{s.name} · {roleName(s.role)}</option>)}</select></label> : <>
          <label className="label">Office<select className="input mt-1" value={mb.audience} onChange={(e) => setMb({ ...mb, audience: e.target.value as Mailbox['audience'], roles: [] })}><option value="INDIA">India office</option><option value="CHINA">China office</option></select>
            {mb.audience === 'CHINA' && <span className="mt-1 block text-xs font-normal text-amber-700">Customer mail is never delivered here; it goes to the India catch-all.</span>}</label>
          <fieldset className="label"><legend>Roles that can use it</legend><div className="mt-1 flex flex-wrap gap-2">{d.roleOptions[mb.audience ?? 'INDIA'].map((r) => <label key={r} className="flex items-center gap-1 text-xs font-normal"><input type="checkbox" checked={mb.roles?.includes(r) ?? false} onChange={(e) => setMb({ ...mb, roles: e.target.checked ? [...(mb.roles ?? []), r] : (mb.roles ?? []).filter((x) => x !== r) })} />{roleName(r)}</label>)}</div></fieldset>
          <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={!!mb.catchAll} onChange={(e) => setMb({ ...mb, catchAll: e.target.checked })} />Catch-all: mail to unknown @{d.domain} addresses lands here</label>
        </>}
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={mb.enabled !== false} onChange={(e) => setMb({ ...mb, enabled: e.target.checked })} />Enabled</label>
        <div className="flex gap-2 sm:col-span-2"><button className="btn-primary" disabled={busy}>Save mailbox</button><button type="button" className="btn-ghost" onClick={() => setMb(null)}>Cancel</button></div>
      </form>}

      {(msg || err) && <p role={err ? 'alert' : 'status'} className={`mt-3 flex items-center gap-1.5 text-sm ${err ? 'text-rose-600' : 'text-emerald-700'}`}>{err ? <XCircle size={15} /> : <CheckCircle2 size={15} />}{err ?? msg}</p>}
      {d.audit.length > 0 && <details className="mt-5 text-sm"><summary className="cursor-pointer text-ink-500">Recent changes</summary>
        <ul className="mt-2 space-y-1 text-xs text-ink-500">{d.audit.slice(0, 15).map((a, i) => <li key={i}>{when(a.at)} · {a.by} · {roleName(a.action)}</li>)}</ul></details>}
    </section>
  );
}
