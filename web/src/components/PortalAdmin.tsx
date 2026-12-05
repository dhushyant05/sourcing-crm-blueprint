import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, KeyRound, Mail, Phone, ShieldCheck, ShieldOff, StickyNote, UserPlus } from 'lucide-react';
import { useApp } from '../lib/store';
import type { IssuedLogin, PortalLeadShare, PortalLogin, PortalLoginRequest } from '../lib/types';

/** India admin / super admin with portal.logins.manage. */
export function usePortalAdmin() {
  const { session, perms, api } = useApp();
  return !!api.portalRequests && (session?.role === 'SUPER_ADMIN' || session?.role === 'INDIA_ADMIN') && perms.can('portal.logins.manage');
}
const when = (s: string | null) => (s ? new Date(s).toLocaleString(undefined, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');

/** Shown once after issuing / resetting: the team passes it on by hand (phone / WhatsApp). Never stored or shown again. */
function TempPassword({ phone, pw, onClose }: { phone: string; pw: string; onClose: () => void }) {
  const { t } = useTranslation(); const [copied, setCopied] = useState(false);
  return (
    <div role="status" data-testid="portal-temp-password" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-500/40 dark:bg-amber-500/10">
      <p className="font-medium">{t('portal.tempTitle', { phone })}</p>
      <div className="mt-2 flex items-center gap-2"><code className="select-all rounded bg-white px-2 py-1 font-mono text-base dark:bg-ink-900">{pw}</code>
        <button className="btn-ghost !py-1 text-xs" onClick={() => { void navigator.clipboard?.writeText(pw); setCopied(true); }}><Copy size={13} />{copied ? t('portal.copied') : t('portal.copy')}</button></div>
      <p className="mt-2 text-xs text-ink-600 dark:text-ink-300">{t('portal.tempHint')}</p>
      <button className="btn-ghost mt-2 !py-1 text-xs" onClick={onClose}>{t('portal.done')}</button>
    </div>
  );
}

/** Super admin / Marketplace Team decide; India roles that can already see customers may view the queue read-only. China never. */
export function useRegistrationsView() {
  const { session, perms, api } = useApp();
  const r = session?.role;
  return !!api.portalRequests && (r === 'SUPER_ADMIN' || r === 'MARKETPLACE_TEAM' || ((r === 'INDIA_ADMIN' || r === 'INDIA_STAFF') && perms.can('customers.view')));
}

/** One-time reveal after approve / reset: password + ready-to-send email text. Never shown again (only the hash is stored). */
function IssuedDialog({ x, requestId, onClose }: { x: IssuedLogin; requestId: string; onClose: () => void }) {
  const { api } = useApp(); const { t } = useTranslation();
  const [copied, setCopied] = useState<string | null>(null), [sent, setSent] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const copy = (k: string, v: string) => { void navigator.clipboard?.writeText(v); setCopied(k); };
  const mail = x.email ? `${x.email.subject}\n\n${x.email.text}` : '';
  const send = async () => { setBusy(true); try { await api.emailPortalLogin!(requestId, x.tempPassword); setSent(t('reg.sent', 'Email sent.')); } catch (e) { setSent((e as Error).message); } finally { setBusy(false); } };
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink-950/50 p-4" role="dialog" aria-modal="true" data-testid="reg-issued">
      <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-lift dark:bg-ink-900">
        <h3 className="flex items-center gap-2 text-lg font-semibold"><KeyRound size={18} />{t('reg.issuedTitle', 'Temporary password for {{name}}', { name: x.login.name })}</h3>
        <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{t('reg.once', 'Shown only once. Copy it now and send it to the customer\'s registered email. They must set their own password at first sign-in.')}</p>
        <div className="mt-3 flex items-center gap-2"><code data-testid="reg-temp-password" className="select-all rounded-lg bg-ink-50 px-3 py-2 font-mono text-lg tracking-wider dark:bg-ink-800">{x.tempPassword}</code>
          <button className="btn-outline !py-1.5 text-xs" onClick={() => copy('pw', x.tempPassword)}><Copy size={13} />{copied === 'pw' ? t('portal.copied') : t('portal.copy')}</button></div>
        {x.email && <div className="mt-4">
          <div className="flex items-center justify-between"><span className="text-xs font-medium text-ink-600 dark:text-ink-300">{t('reg.emailText', 'Email to send')} · {x.email.to}</span>
            <button className="btn-ghost !py-1 text-xs" data-testid="reg-copy-email" onClick={() => copy('mail', mail)}><Copy size={13} />{copied === 'mail' ? t('portal.copied') : t('reg.copyEmail', 'Copy email text')}</button></div>
          <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg border border-ink-100 bg-ink-50/60 p-3 text-xs dark:border-ink-800 dark:bg-ink-800/40">{mail}</pre>
          <div className="mt-2 flex flex-wrap gap-2">
            <a className="btn-outline !py-1 text-xs" href={`mailto:${encodeURIComponent(x.email.to)}?subject=${encodeURIComponent(x.email.subject)}&body=${encodeURIComponent(x.email.text)}`}><Mail size={13} />{t('reg.openMail', 'Open in mail app')}</a>
            {x.canEmail && <button className="btn-primary !py-1 text-xs" disabled={busy || !!sent} data-testid="reg-send-email" onClick={() => void send()}><Mail size={13} />{t('reg.sendEmail', 'Send by email')}</button>}
          </div>
          {sent && <p className="mt-1 text-xs text-ink-600">{sent}</p>}
        </div>}
        <div className="mt-4 text-right"><button className="btn-primary" onClick={onClose}>{t('portal.done')}</button></div>
      </div>
    </div>
  );
}

const TABS = ['PENDING', 'APPROVED', 'REJECTED'] as const;
/** "Customer registrations" queue: self-registrations from the website / app and enquiry login requests. */
export function LoginRequests({ onChanged }: { onChanged?: () => void }) {
  const { api } = useApp(); const { t } = useTranslation();
  const [tab, setTab] = useState<(typeof TABS)[number]>('PENDING');
  const [list, setList] = useState<PortalLoginRequest[] | null>(null), [err, setErr] = useState<string | null>(null);
  const [issued, setIssued] = useState<{ x: IssuedLogin; id: string } | null>(null), [rejecting, setRejecting] = useState<string | null>(null), [reason, setReason] = useState('');
  const [noting, setNoting] = useState<string | null>(null), [note, setNote] = useState('');
  const load = useCallback(() => api.portalRequests!(tab).then(setList).catch((e) => setErr((e as Error).message)), [api, tab]);
  useEffect(() => { setList(null); void load(); }, [load]);
  const [approving, setApproving] = useState<string | null>(null), [choice, setChoice] = useState<'existing' | 'new'>('new'), [share, setShare] = useState(false), [mismatch, setMismatch] = useState(false), [aNote, setANote] = useState('');
  const open = (r: PortalLoginRequest) => { setApproving(r.id); setChoice(r.customer && r.match?.phoneMatches && r.source !== 'REGISTER' ? 'existing' : 'new'); setShare(false); setMismatch(false); setANote(r.note ?? ''); setErr(null); };
  const approve = async (r: PortalLoginRequest, confirmMismatch = false) => {
    setErr(null);
    try {
      const x = await api.approvePortalRequest!(r.id, { ...(choice === 'existing' && r.customer ? { customerId: r.customer.id } : { createNew: true }), shareEnquiry: share, confirmMismatch, note: aNote.trim() || undefined });
      setIssued({ x, id: r.id }); setApproving(null); await load(); onChanged?.();
    } catch (e) { if ((e as { body?: { code?: string } }).body?.code === 'phone_mismatch') setMismatch(true); setErr((e as Error).message); }
  };
  const reject = async (id: string) => { setErr(null); try { await api.rejectPortalRequest!(id, reason); setRejecting(null); setReason(''); await load(); } catch (e) { setErr((e as Error).message); } };
  const saveNote = async (id: string) => { setErr(null); try { await api.notePortalRequest!(id, note); setNoting(null); await load(); } catch (e) { setErr((e as Error).message); } };
  const reset = async (r: PortalLoginRequest) => { if (!confirm(t('reg.resetConfirm', 'Create a new temporary password for {{name}}? The old password stops working.', { name: r.name }))) return; setErr(null); try { setIssued({ x: await api.resetPortalRequest!(r.id), id: r.id }); await load(); } catch (e) { setErr((e as Error).message); } };
  return (
    <div data-testid="portal-requests" className="card mb-4 p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-semibold"><UserPlus size={16} />{t('reg.title', 'Customer registrations')}</h3>
        <div className="flex gap-1" role="tablist">{TABS.map((k) => <button key={k} role="tab" aria-selected={tab === k} data-testid={`reg-tab-${k}`} className={tab === k ? 'btn-primary !py-1 text-xs' : 'btn-ghost !py-1 text-xs'} onClick={() => setTab(k)}>
          {t(`reg.tab.${k}`, k === 'PENDING' ? 'Pending' : k === 'APPROVED' ? 'Approved' : 'Rejected')}{tab === k && list ? ` (${list.length})` : ''}</button>)}</div>
      </div>
      {tab === 'PENDING' && <p className="mb-2 text-xs text-ink-500">{t('reg.hint', 'Call the number to verify the person, then approve. You get a one-time temporary password and an email text to send to them.')}</p>}
      {issued && <IssuedDialog x={issued.x} requestId={issued.id} onClose={() => setIssued(null)} />}
      {list && !list.length && <p className="py-3 text-sm text-ink-500">{t('reg.none', 'Nothing here.')}</p>}
      <ul className="divide-y divide-ink-100 text-sm dark:divide-ink-800">
        {(list ?? []).map((r) => (
          <li key={r.id} className="flex flex-wrap items-start justify-between gap-2 py-3" data-testid={`portal-request-${r.id}`}>
            <div className="min-w-0 space-y-0.5">
              <div className="font-medium">{r.name}{r.company ? ` · ${r.company}` : ''} <span className="ml-1 rounded-full bg-ink-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-ink-600 dark:bg-ink-800 dark:text-ink-300">{r.source === 'REGISTER' ? t('reg.registered', 'Registered') : t('reg.enquiry', 'Enquiry')}</span></div>
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
                <a href={`tel:${r.phone.replace(/\s/g, '')}`} className="inline-flex items-center gap-1 font-medium text-brand-700 hover:underline" data-testid="reg-call"><Phone size={12} />{r.phone}</a>
                {r.email && <a href={`mailto:${r.email}`} className="inline-flex items-center gap-1 text-brand-700 hover:underline"><Mail size={12} />{r.email}</a>}
                {r.city && <span className="text-ink-500">{r.city}</span>}{r.gst && <span className="text-ink-500">GST {r.gst}</span>}
              </div>
              <div className="text-xs text-ink-500">{when(r.createdAt)}{r.leadRef ? ` · ${r.leadRef} · ${r.product ?? ''}` : ''}{r.status === 'PENDING' && r.customer ? ` · ${t('portal.linkedTo', { name: r.customer.name })}` : ''}{r.status === 'PENDING' && r.hasLogin ? ` · ${t('portal.hasLogin')}` : ''}
                {r.status !== 'PENDING' && r.decidedByName ? ` · ${r.status === 'APPROVED' ? t('reg.approvedBy', 'approved by {{n}}', { n: r.decidedByName }) : t('reg.rejectedBy', 'rejected by {{n}}', { n: r.decidedByName })} ${when(r.decidedAt)}` : ''}</div>
              {r.status === 'REJECTED' && r.reason && <div className="text-xs text-rose-600">{t('reg.reason', 'Reason')}: {r.reason}</div>}
              {r.status === 'APPROVED' && r.login && <div className="text-xs text-ink-500">{r.login.mustChangePassword ? t('portal.tempPending') : `${t('portal.lastLogin')}: ${when(r.login.lastLoginAt)}`}</div>}
              {r.note && <div className="text-xs text-ink-600 dark:text-ink-300" data-testid="reg-note">📝 {r.note}{r.noteByName ? ` — ${r.noteByName}` : ''}</div>}
            </div>
            {r.canDecide && approving !== r.id && rejecting !== r.id && noting !== r.id && <div className="flex flex-wrap gap-2">
              {r.status === 'PENDING' && <button data-testid="portal-approve" className="btn-primary !py-1 text-xs" disabled={r.hasLogin} onClick={() => open(r)}><KeyRound size={13} />{t('reg.approve', 'Approve')}</button>}
              {r.status === 'PENDING' && <button className="btn-ghost !py-1 text-xs" data-testid="reg-reject" onClick={() => { setRejecting(r.id); setReason(''); }}>{t('portal.reject')}</button>}
              {r.status === 'APPROVED' && r.login && <button className="btn-ghost !py-1 text-xs" data-testid="reg-reset" onClick={() => void reset(r)}><KeyRound size={13} />{t('portal.reset')}</button>}
              <button className="btn-ghost !py-1 text-xs" data-testid="reg-note-btn" onClick={() => { setNoting(r.id); setNote(r.note ?? ''); }}><StickyNote size={13} />{t('reg.note', 'Note')}</button>
            </div>}
            {rejecting === r.id && <div className="flex w-full flex-wrap gap-2"><input className="input !py-1 text-xs" placeholder={t('portal.reason')} value={reason} onChange={(e) => setReason(e.target.value)} data-testid="reg-reject-reason" />
              <button className="btn-ghost !py-1 text-xs text-rose-600" disabled={!reason.trim()} onClick={() => void reject(r.id)}>{t('portal.reject')}</button><button className="btn-ghost !py-1 text-xs" onClick={() => setRejecting(null)}>{t('common.cancel')}</button></div>}
            {noting === r.id && <div className="flex w-full flex-wrap gap-2"><input className="input !py-1 text-xs sm:w-80" placeholder={t('reg.notePh', 'e.g. called, verified')} value={note} onChange={(e) => setNote(e.target.value)} />
              <button className="btn-primary !py-1 text-xs" onClick={() => void saveNote(r.id)}>{t('common.save', 'Save')}</button><button className="btn-ghost !py-1 text-xs" onClick={() => setNoting(null)}>{t('common.cancel')}</button></div>}
            {approving === r.id && <div className="w-full space-y-2 rounded-lg bg-ink-50 p-3 text-xs dark:bg-ink-800/50" data-testid="portal-approve-form">
              <p className="font-medium text-ink-700 dark:text-ink-200">{t('portal.verifyHint')}</p>
              {r.customer && <label className="flex items-start gap-2"><input type="radio" checked={choice === 'existing'} onChange={() => setChoice('existing')} />
                <span>{t('portal.useExisting', { name: r.customer.name, phone: r.customer.phone ?? '—' })}{r.match && !r.match.phoneMatches && <b className="ml-1 text-rose-600">{t('portal.phoneDiffers')}</b>}
                  {r.match && r.match.otherLeads > 0 && <span className="ml-1 text-ink-500">{t('portal.otherLeads', { n: r.match.otherLeads })}</span>}</span></label>}
              <label className="flex items-center gap-2"><input type="radio" checked={choice === 'new'} onChange={() => setChoice('new')} />{t('portal.createNew')}</label>
              {r.leadRef && <label className="flex items-center gap-2"><input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} data-testid="portal-share-enquiry" />{t('portal.shareEnquiry', { ref: r.leadRef })}</label>}
              <input className="input !py-1 text-xs" placeholder={t('reg.notePh', 'e.g. called, verified')} value={aNote} onChange={(e) => setANote(e.target.value)} data-testid="reg-approve-note" />
              <div className="flex flex-wrap gap-2">
                {mismatch ? <button className="btn-primary !py-1 text-xs" onClick={() => void approve(r, true)}>{t('portal.confirmMismatch')}</button>
                  : <button className="btn-primary !py-1 text-xs" data-testid="portal-approve-confirm" onClick={() => void approve(r)}>{t('reg.approveIssue', 'Approve & create password')}</button>}
                <button className="btn-ghost !py-1 text-xs" onClick={() => setApproving(null)}>{t('common.cancel')}</button></div>
            </div>}
          </li>
        ))}
      </ul>
      {err && <p className="mt-2 text-sm text-rose-600">{err}</p>}
    </div>
  );
}

/** Portal login of one directory customer: status, issue, reset, enable / disable, audit. */
export function PortalLoginCard({ customerId, phone }: { customerId: string; phone: string | null }) {
  const { api } = useApp(); const { t } = useTranslation(); const admin = usePortalAdmin();
  const [st, setSt] = useState<{ login: PortalLogin | null; audit: { at: string; action: string; by: string | null }[] } | null>(null);
  const [issued, setIssued] = useState<{ phone: string; pw: string } | null>(null), [err, setErr] = useState<string | null>(null);
  const [leads, setLeads] = useState<PortalLeadShare[]>([]);
  const load = useCallback(() => Promise.all([api.portalLogin?.(customerId).then(setSt).catch(() => setSt(null)), api.portalLeads?.(customerId).then(setLeads).catch(() => setLeads([]))]), [api, customerId]);
  useEffect(() => { void load(); }, [load]);
  const toggle = async (id: string, on: boolean) => { setErr(null); try { await api.setPortalShare!(id, on); await load(); } catch (e) { setErr((e as Error).message); } };
  if (!api.portalLogin || !st) return null;
  const run = async (f: () => Promise<{ login: PortalLogin; tempPassword?: string }>) => {
    setErr(null); try { const x = await f(); if (x.tempPassword) setIssued({ phone: x.login.phone, pw: x.tempPassword }); await load(); } catch (e) { setErr((e as Error).message); }
  };
  const l = st.login;
  return (
    <div data-testid="portal-login-card" className="rounded-xl border border-ink-100 p-3 dark:border-ink-800">
      <h3 className="mb-1 font-semibold">{t('portal.loginTitle')}</h3>
      {issued && <TempPassword phone={issued.phone} pw={issued.pw} onClose={() => setIssued(null)} />}
      {l ? <div className="text-sm"><div>{l.phone} · <span className={l.active ? 'text-accent-700' : 'text-rose-600'}>{l.active ? t('portal.active') : t('portal.disabled')}</span>{l.mustChangePassword ? ` · ${t('portal.tempPending')}` : ''}</div>
        <div className="text-xs text-ink-500">{t('portal.lastLogin')}: {when(l.lastLoginAt)}</div></div>
        : <div className="text-sm text-ink-500">{t('portal.noLogin')}</div>}
      {admin && <div className="mt-2 flex flex-wrap gap-2">
        {!l && <button data-testid="portal-issue" className="btn-primary !py-1 text-xs" disabled={!phone} title={phone ? undefined : t('portal.needPhone')} onClick={() => void run(() => api.issuePortalLogin!(customerId))}><KeyRound size={13} />{t('portal.issue')}</button>}
        {l && <button className="btn-ghost !py-1 text-xs" onClick={() => void run(() => api.resetPortalLogin!(customerId))}><KeyRound size={13} />{t('portal.reset')}</button>}
        {l && <button className="btn-ghost !py-1 text-xs" onClick={() => void run(() => api.setPortalLoginActive!(customerId, !l.active))}>{l.active ? <><ShieldOff size={13} />{t('portal.disable')}</> : <><ShieldCheck size={13} />{t('portal.enable')}</>}</button>}
      </div>}
      {leads.length > 0 && <div className="mt-3" data-testid="portal-shares"><div className="text-xs font-medium text-ink-600 dark:text-ink-300">{t('portal.sharesTitle')}</div>
        <p className="text-[11px] text-ink-500">{t('portal.sharesHint')}</p>
        <ul className="mt-1 space-y-1 text-xs">{leads.map((x) => <li key={x.id} className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate"><span className="font-mono">{x.leadRef}</span> · {x.product}{x.sourceChannel === 'PORTAL' ? ` · ${t('portal.fromPortal')}` : ''}</span>
          {admin ? <label className="flex shrink-0 items-center gap-1"><input type="checkbox" checked={x.shared} onChange={(e) => void toggle(x.id, e.target.checked)} data-testid={`portal-share-${x.id}`} />{t('portal.visible')}</label>
            : <span className="shrink-0">{x.shared ? t('portal.visible') : t('portal.internal')}</span>}</li>)}</ul></div>}
      {admin && st.audit.length > 0 && <details className="mt-2 text-xs text-ink-500"><summary className="cursor-pointer">{t('portal.audit')}</summary>
        <ul className="mt-1 space-y-0.5">{st.audit.slice(0, 20).map((a, i) => <li key={i}>{when(a.at)} · {t(`portal.act.${a.action}`, { defaultValue: a.action })}{a.by ? ` · ${a.by}` : ''}</li>)}</ul></details>}
      {err && <p className="mt-2 text-sm text-rose-600">{err}</p>}
    </div>
  );
}
