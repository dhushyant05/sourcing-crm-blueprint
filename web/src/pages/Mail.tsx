import { clsx } from 'clsx';
import { Archive, ArrowLeft, Bold, ChevronDown, Forward, Image as ImageIcon, Inbox, Italic, Link2, List, Mail as MailIcon, MailOpen, Paperclip, Pencil, RefreshCw, Reply, ReplyAll, Search, Send, ShieldAlert, Star, Trash2, Underline, Undo2, X, FileText, Settings as SettingsIcon, AlertTriangle } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { staffReq, staffToken } from '../catalog/api';
import { useApp } from '../lib/store';

type Folder = 'INBOX' | 'STARRED' | 'SENT' | 'DRAFTS' | 'ARCHIVE' | 'SPAM' | 'TRASH';
interface Box { id: string; address: string; displayName: string; kind: 'PERSONAL' | 'SHARED'; audience: string; unread: number; connected: boolean; lastSyncAt: string | null; syncError: string | null }
interface Addr { email: string; name: string | null }
interface ThreadRow { threadId: string; subject: string; snippet: string; from: string; fromEmail: string; to: Addr[]; date: string; count: number; unread: boolean; starred: boolean; hasAttachments: boolean; status: string | null; spam: boolean; leadId: string | null; customerId: string | null }
interface Att { id: string; name: string; mime: string; size: number; url: string }
interface Msg { id: string; threadId: string; folder: string; messageId: string | null; from: Addr; to: Addr[]; cc: Addr[]; subject: string; text: string; html: string | null; remoteImages: boolean; date: string; seen: boolean; starred: boolean; spam: boolean; status: string | null; error: string | null; attachments: Att[]; leadId: string | null; customerId: string | null }
interface Thread { threadId: string; subject: string; mailbox: { id: string; address: string }; messages: Msg[]; link: { leadId: string | null; leadRef: string | null; customerId: string | null; customerName: string | null } | null }
interface Draft { mode: 'new' | 'reply' | 'replyAll' | 'forward'; to: string; cc: string; bcc: string; subject: string; html: string; replyToId?: string; draftId?: string; forward?: { messageId: string; atts: Att[] } }

const FOLDERS: { id: Folder; label: string; icon: typeof Inbox }[] = [
  { id: 'INBOX', label: 'Inbox', icon: Inbox }, { id: 'STARRED', label: 'Starred', icon: Star }, { id: 'SENT', label: 'Sent', icon: Send }, { id: 'DRAFTS', label: 'Drafts', icon: FileText },
  { id: 'ARCHIVE', label: 'Archive', icon: Archive }, { id: 'SPAM', label: 'Spam', icon: ShieldAlert }, { id: 'TRASH', label: 'Trash', icon: Trash2 },
];
const MAX_TOTAL = 20 * 1024 * 1024, MAX_FILE = 10 * 1024 * 1024;
const short = (s: string) => { const d = new Date(s), now = new Date(); return d.toDateString() === now.toDateString() ? d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' }); };
const full = (s: string) => new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) + ' IST';
const who = (a: Addr) => (a.name ? `${a.name} <${a.email}>` : a.email);
const kb = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const hashQ = () => new URLSearchParams(location.hash.split('?')[1] || '');

async function download(a: Att) {
  const r = await fetch(a.url, { headers: { authorization: `Bearer ${staffToken()}` } });
  if (!r.ok) throw new Error(`Download failed (${r.status})`);
  const u = URL.createObjectURL(await r.blob()); const el = document.createElement('a'); el.href = u; el.download = a.name; el.click(); setTimeout(() => URL.revokeObjectURL(u), 5000);
}

/** Received HTML is shown in a sandboxed frame (no scripts, no same-origin); remote images only after "Show images". */
function MailBody({ m }: { m: Msg }) {
  const [images, setImages] = useState(false);
  const ref = useRef<HTMLIFrameElement>(null);
  const doc = useMemo(() => {
    if (!m.html) return null;
    const body = images ? m.html.replace(/<img([^>]*?)data-src="([^"]+)"([^>]*)>/g, '<img$1src="$2"$3>') : m.html;
    const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src data: ${images ? 'https: http:' : ''}; font-src data:`;
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>body{font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1f2937;margin:0;padding:4px;word-wrap:break-word}img{max-width:100%;height:auto}img[data-blocked]{display:inline-block;width:24px;height:24px;background:#e5e7eb;border-radius:4px}blockquote{border-left:3px solid #e5e7eb;margin:0;padding-left:10px;color:#6b7280}</style></head><body>${body}</body></html>`;
  }, [m.html, images]);
  const fit = () => { const f = ref.current; if (f?.contentDocument) f.style.height = `${Math.min(4000, f.contentDocument.documentElement.scrollHeight + 8)}px`; };
  return (
    <div>
      {m.remoteImages && !images && <div className="mb-2 flex items-center gap-2 rounded-lg bg-ink-50 px-3 py-2 text-xs text-ink-600 dark:bg-ink-800 dark:text-ink-300" data-testid="images-blocked"><ImageIcon size={14} />Images from the internet are blocked to protect your privacy.<button className="font-medium text-brand-700 hover:underline" onClick={() => setImages(true)}>Show images</button></div>}
      {doc ? <iframe ref={ref} title="message" sandbox="allow-popups allow-popups-to-escape-sandbox allow-same-origin" srcDoc={doc} onLoad={fit} className="w-full rounded border-0 bg-white" style={{ height: 200 }} data-testid="mail-html" />
        : <pre className="whitespace-pre-wrap break-words font-sans text-sm text-ink-800 dark:text-ink-100">{m.text}</pre>}
    </div>
  );
}

function Editor({ html, onChange }: { html: string; onChange: (h: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (ref.current && ref.current.innerHTML !== html) ref.current.innerHTML = html; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const cmd = (c: string, v?: string) => { document.execCommand(c, false, v); ref.current?.focus(); onChange(ref.current?.innerHTML ?? ''); };
  const tool = (icon: ReactNode, title: string, fn: () => void) => <button type="button" title={title} aria-label={title} className="btn-ghost p-1.5" onMouseDown={(e) => { e.preventDefault(); fn(); }}>{icon}</button>;
  return (
    <div className="rounded-lg border border-ink-200 dark:border-ink-700">
      <div className="flex gap-0.5 border-b border-ink-100 px-1 py-0.5 dark:border-ink-800">
        {tool(<Bold size={15} />, 'Bold', () => cmd('bold'))}{tool(<Italic size={15} />, 'Italic', () => cmd('italic'))}{tool(<Underline size={15} />, 'Underline', () => cmd('underline'))}
        {tool(<List size={15} />, 'Bulleted list', () => cmd('insertUnorderedList'))}
        {tool(<Link2 size={15} />, 'Link', () => { const u = prompt('Link address (https://…)'); if (u && /^(https?:|mailto:)/i.test(u)) cmd('createLink', u); })}
      </div>
      <div ref={ref} contentEditable suppressContentEditableWarning className="min-h-[180px] max-h-[45vh] overflow-y-auto px-3 py-2 text-sm outline-none [&_a]:text-brand-700 [&_a]:underline [&_ul]:list-disc [&_ul]:pl-5" data-testid="mail-editor"
        onInput={() => onChange(ref.current?.innerHTML ?? '')} />
    </div>
  );
}

function Composer({ box, initial, onClose, onSent }: { box: Box; initial: Draft; onClose: () => void; onSent: (msg: string) => void }) {
  const [d, setD] = useState<Draft>(initial);
  const [files, setFiles] = useState<File[]>([]), [keep, setKeep] = useState<string[]>(initial.forward?.atts.map((a) => a.id) ?? []);
  const [showCc, setShowCc] = useState(!!(initial.cc || initial.bcc)), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null), [saved, setSaved] = useState<string | null>(null);
  const total = files.reduce((s, f) => s + f.size, 0) + (initial.forward?.atts.filter((a) => keep.includes(a.id)).reduce((s, a) => s + a.size, 0) ?? 0);
  const add = (list: FileList | null) => {
    if (!list) return; const next = [...files];
    for (const f of Array.from(list)) { if (f.size > MAX_FILE) { setErr(`${f.name} is larger than 10 MB`); continue; } next.push(f); }
    setFiles(next.slice(0, 10));
  };
  const saveDraft = async () => {
    setBusy(true); setErr(null);
    try { const r = await staffReq<{ data: { id: string } }>('PUT', '/api/mail/drafts', { id: d.draftId, mailbox: box.id, to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject, html: d.html, replyToId: d.replyToId }); setD({ ...d, draftId: r.data.id }); setSaved('Draft saved'); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const send = async () => {
    if (!d.to.trim()) { setErr('Add at least one recipient'); return; }
    if (total > MAX_TOTAL) { setErr('Attachments are limited to 20 MB per message'); return; }
    setBusy(true); setErr(null);
    try {
      const fd = new FormData();
      for (const [k, v] of Object.entries({ mailbox: box.id, to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject, html: d.html, replyToId: d.replyToId ?? '', draftId: d.draftId ?? '' })) fd.append(k, v);
      if (d.forward) fd.append('forwardFrom', JSON.stringify({ messageId: d.forward.messageId, attIds: keep }));
      files.forEach((f) => fd.append('files', f, f.name));
      await staffReq('POST', '/api/mail/send', fd);
      onSent(`Sent from ${box.address}`);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  const title = d.mode === 'new' ? 'New message' : d.mode === 'forward' ? 'Forward' : 'Reply';
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink-900/30 p-0 sm:items-center sm:p-4" role="dialog" aria-label={title} data-testid="mail-composer">
      <div className="flex max-h-[100dvh] w-full max-w-3xl flex-col rounded-t-2xl bg-white shadow-lift dark:bg-ink-900 sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-ink-100 px-4 py-3 dark:border-ink-800">
          <h2 className="font-semibold text-ink-900 dark:text-white">{title}</h2>
          <button className="btn-ghost p-1.5" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        <div className="space-y-2 overflow-y-auto px-4 py-3 text-sm">
          <div className="flex items-center gap-2"><span className="w-14 text-ink-500">From</span><span className="font-medium">{box.displayName} &lt;{box.address}&gt;</span></div>
          <label className="flex items-center gap-2"><span className="w-14 text-ink-500">To</span><input className="input flex-1" value={d.to} onChange={(e) => setD({ ...d, to: e.target.value })} placeholder="name@example.com, …" data-testid="mail-to" autoFocus={d.mode === 'new' || d.mode === 'forward'} />
            {!showCc && <button type="button" className="btn-ghost px-2 text-xs" onClick={() => setShowCc(true)}>Cc/Bcc</button>}</label>
          {showCc && <><label className="flex items-center gap-2"><span className="w-14 text-ink-500">Cc</span><input className="input flex-1" value={d.cc} onChange={(e) => setD({ ...d, cc: e.target.value })} /></label>
            <label className="flex items-center gap-2"><span className="w-14 text-ink-500">Bcc</span><input className="input flex-1" value={d.bcc} onChange={(e) => setD({ ...d, bcc: e.target.value })} /></label></>}
          <label className="flex items-center gap-2"><span className="w-14 text-ink-500">Subject</span><input className="input flex-1" value={d.subject} onChange={(e) => setD({ ...d, subject: e.target.value })} data-testid="mail-subject" /></label>
          <Editor html={d.html} onChange={(html) => setD((x) => ({ ...x, html }))} />
          {(files.length > 0 || !!initial.forward?.atts.length) && <ul className="flex flex-wrap gap-2">
            {initial.forward?.atts.map((a) => <li key={a.id} className="flex items-center gap-1 rounded-full bg-ink-100 px-2.5 py-1 text-xs dark:bg-ink-800"><input type="checkbox" checked={keep.includes(a.id)} onChange={(e) => setKeep(e.target.checked ? [...keep, a.id] : keep.filter((x) => x !== a.id))} />{a.name} · {kb(a.size)}</li>)}
            {files.map((f, i) => <li key={i} className="flex items-center gap-1 rounded-full bg-ink-100 px-2.5 py-1 text-xs dark:bg-ink-800"><Paperclip size={12} />{f.name} · {kb(f.size)}<button aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}><X size={12} /></button></li>)}
          </ul>}
          <p className="text-xs text-ink-400">Photos, PDF, Word and Excel files · up to 10 MB each, 20 MB per message.</p>
          {err && <p role="alert" className="text-sm text-rose-600">{err}</p>}{saved && !err && <p className="text-xs text-emerald-700">{saved}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-ink-100 px-4 py-3 dark:border-ink-800">
          <button className="btn-primary" disabled={busy} onClick={() => void send()} data-testid="mail-send"><Send size={16} />{busy ? 'Sending…' : 'Send'}</button>
          <label className="btn-outline cursor-pointer"><Paperclip size={16} />Attach<input type="file" multiple className="hidden" accept="image/*,.pdf,.doc,.docx,.xls,.xlsx" onChange={(e) => { add(e.target.files); e.target.value = ''; }} /></label>
          <button className="btn-ghost" disabled={busy} onClick={() => void saveDraft()}>Save draft</button>
          <span className="ml-auto text-xs text-ink-400">Nothing is sent until you click Send.</span>
        </div>
      </div>
    </div>
  );
}

function SignatureDialog({ onClose }: { onClose: () => void }) {
  const [html, setHtml] = useState<string | null>(null), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  useEffect(() => { void staffReq<{ data: { html: string } }>('GET', '/api/mail/signature').then((r) => setHtml(r.data.html)).catch(() => setHtml('')); }, []);
  const save = async () => { setBusy(true); try { await staffReq('PUT', '/api/mail/signature', { html: html ?? '' }); onClose(); } catch (e) { setErr((e as Error).message); setBusy(false); } };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink-900/30 p-4" role="dialog" aria-label="Signature" data-testid="mail-signature">
      <div className="w-full max-w-xl rounded-2xl bg-white p-5 shadow-lift dark:bg-ink-900">
        <h2 className="font-semibold text-ink-900 dark:text-white">Your email signature</h2>
        <p className="mt-1 text-xs text-ink-500">Added to new messages and replies from any mailbox.</p>
        <div className="mt-3">{html === null ? <p className="text-sm text-ink-500">Loading…</p> : <Editor html={html} onChange={setHtml} />}</div>
        {err && <p role="alert" className="mt-2 text-sm text-rose-600">{err}</p>}
        <div className="mt-4 flex gap-2"><button className="btn-primary" disabled={busy || html === null} onClick={() => void save()}>Save</button><button className="btn-ghost" onClick={onClose}>Cancel</button></div>
      </div>
    </div>
  );
}

function Setup({ superAdmin, enabled }: { superAdmin: boolean; enabled: boolean }) {
  return (
    <div className="card mx-auto mt-8 max-w-xl p-8 text-center" data-testid="mail-setup">
      <MailIcon size={36} className="mx-auto text-brand-600" />
      <h2 className="mt-3 text-lg font-semibold text-ink-900 dark:text-white">Source Easy email is not set up yet</h2>
      {superAdmin ? <>
        <p className="mt-2 text-sm text-ink-500">{enabled ? 'Add a mailbox login (Zoho Mail or Google) and your mailboxes to start.' : 'Switch on “Mail server (own email)” in Settings → Integrations, then add mailbox logins (Zoho Mail India or Google) and mailboxes in Settings → Mailboxes.'}</p>
        <a className="btn-primary mt-4 inline-flex" href="#/settings?section=mailboxes"><SettingsIcon size={16} />Open mail settings</a>
      </> : <p className="mt-2 text-sm text-ink-500">Your super admin needs to connect the company mailboxes. Once your mailbox is added, it appears here.</p>}
    </div>
  );
}

export function MailPage({ openLead }: { openLead: (id: string) => void }) {
  const { session } = useApp();
  const [boxes, setBoxes] = useState<Box[] | null>(null), [enabled, setEnabled] = useState(true);
  const [boxId, setBoxId] = useState<string | null>(() => hashQ().get('mailbox')), [folder, setFolder] = useState<Folder>('INBOX');
  const [q, setQ] = useState(''), [query, setQuery] = useState('');
  const [rows, setRows] = useState<ThreadRow[] | null>(null), [more, setMore] = useState(false);
  const [counts, setCounts] = useState<Record<string, { total: number; unread: number }>>({});
  const [threadId, setThreadId] = useState<string | null>(() => hashQ().get('thread')), [thread, setThread] = useState<Thread | null>(null);
  const [sigOpen, setSigOpen] = useState(false);
  const [compose, setCompose] = useState<Draft | null>(null), [toast, setToast] = useState<string | null>(null), [err, setErr] = useState<string | null>(null), [syncing, setSyncing] = useState(false);
  const box = boxes?.find((b) => b.id === boxId) ?? null;

  const loadBoxes = useCallback(async () => {
    try { const r = await staffReq<{ data: Box[]; enabled: boolean }>('GET', '/api/mail/mailboxes'); setBoxes(r.data); setEnabled(r.enabled); setBoxId((cur) => (cur && r.data.some((b) => b.id === cur) ? cur : r.data[0]?.id ?? null)); }
    catch (e) { setErr((e as Error).message); setBoxes([]); }
  }, []);
  const loadList = useCallback(async (append = false) => {
    if (!boxId) return;
    try {
      const r = await staffReq<{ data: ThreadRow[]; more: boolean }>('GET', `/api/mail/threads?mailbox=${boxId}&folder=${folder}&q=${encodeURIComponent(query)}&offset=${append ? rows?.length ?? 0 : 0}`);
      setRows((cur) => (append && cur ? [...cur, ...r.data] : r.data)); setMore(r.more);
      const c = await staffReq<{ data: Record<string, { total: number; unread: number }> }>('GET', `/api/mail/mailboxes/${boxId}/folders`); setCounts(c.data);
    } catch (e) { setErr((e as Error).message); }
  }, [boxId, folder, query, rows?.length]);
  const loadThread = useCallback(async (id: string) => {
    if (!boxId) return;
    try {
      const r = await staffReq<{ data: Thread }>('GET', `/api/mail/threads/${encodeURIComponent(id)}?mailbox=${boxId}`); setThread(r.data);
      if (r.data.messages.some((m) => !m.seen)) { await staffReq('POST', `/api/mail/threads/${encodeURIComponent(id)}/action?mailbox=${boxId}`, { action: 'read' }); setRows((x) => x?.map((t) => (t.threadId === id ? { ...t, unread: false } : t)) ?? x); void loadBoxes(); dispatchEvent(new Event('se-mail-read')); }
    } catch (e) { setErr((e as Error).message); setThread(null); }
  }, [boxId, loadBoxes]);

  useEffect(() => { void loadBoxes(); }, [loadBoxes]);
  useEffect(() => { setRows(null); void loadList(); }, [boxId, folder, query]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (threadId) void loadThread(threadId); else setThread(null); }, [threadId, loadThread]);
  useEffect(() => {
    const refresh = () => { void loadBoxes(); void loadList(); };
    const i = setInterval(refresh, 30_000); addEventListener('se-mail', refresh);
    const h = () => { const qq = hashQ(); if (qq.get('mailbox')) setBoxId(qq.get('mailbox')); if (qq.get('thread')) { setFolder('INBOX'); setThreadId(qq.get('thread')); } };
    addEventListener('hashchange', h);
    return () => { clearInterval(i); removeEventListener('se-mail', refresh); removeEventListener('hashchange', h); };
  }, [loadBoxes, loadList]);
  useEffect(() => { if (toast) { const t = setTimeout(() => setToast(null), 4000); return () => clearTimeout(t); } }, [toast]);

  const act = async (action: string, extra: Record<string, unknown> = {}, id = threadId) => {
    if (!id || !boxId) return;
    try { await staffReq('POST', `/api/mail/threads/${encodeURIComponent(id)}/action?mailbox=${boxId}`, { action, ...extra });
      if (action === 'move' || action === 'delete') { setThreadId(null); setToast(action === 'delete' ? 'Deleted' : `Moved to ${String(extra.folder).toLowerCase()}`); }
      dispatchEvent(new Event('se-mail-read')); void loadList(); if (threadId === id && action !== 'move' && action !== 'delete') void loadThread(id); void loadBoxes();
    } catch (e) { setErr((e as Error).message); }
  };
  const syncNow = async () => { if (!boxId) return; setSyncing(true); try { await staffReq('POST', '/api/mail/sync', { mailbox: boxId }); await loadList(); await loadBoxes(); } catch (e) { setErr((e as Error).message); } finally { setSyncing(false); } };
  const signature = async () => { try { const r = await staffReq<{ data: { html: string } }>('GET', '/api/mail/signature'); return r.data.html ? `<br><br>--<br>${r.data.html}` : ''; } catch { return ''; } };
  const openCompose = async (mode: Draft['mode'], m?: Msg) => {
    const sig = await signature();
    if (!m) { setCompose({ mode: 'new', to: '', cc: '', bcc: '', subject: '', html: `<p><br></p>${sig}` }); return; }
    const quote = `<br><br><div>On ${full(m.date)}, ${esc(who(m.from))} wrote:</div><blockquote>${m.html ?? esc(m.text).replace(/\n/g, '<br>')}</blockquote>`;
    const re = (s: string) => (/^re:/i.test(s) ? s : `Re: ${s}`);
    const mine = box?.address;
    const replyTo = m.folder === 'SENT' ? m.to.map((a) => a.email).join(', ') : m.from.email;
    if (mode === 'forward') { setCompose({ mode, to: '', cc: '', bcc: '', subject: /^fwd?:/i.test(m.subject) ? m.subject : `Fwd: ${m.subject}`, html: `<p><br></p>${sig}<br><div>---------- Forwarded message ----------<br>From: ${esc(who(m.from))}<br>Date: ${full(m.date)}<br>Subject: ${esc(m.subject)}</div><br>${m.html ?? esc(m.text).replace(/\n/g, '<br>')}`, forward: { messageId: m.id, atts: m.attachments } }); return; }
    const cc = mode === 'replyAll' ? [...m.to, ...m.cc].map((a) => a.email).filter((e) => e !== mine && e !== m.from.email).join(', ') : '';
    setCompose({ mode, to: replyTo, cc, bcc: '', subject: re(m.subject), html: `<p><br></p>${sig}${quote}`, replyToId: m.id });
  };
  const openDraft = (t: ThreadRow) => { void staffReq<{ data: Thread }>('GET', `/api/mail/threads/${encodeURIComponent(t.threadId)}?mailbox=${boxId}`).then((r) => { const m = r.data.messages.find((x) => x.folder === 'DRAFTS'); if (m) setCompose({ mode: 'new', to: m.to.map((a) => a.email).join(', '), cc: m.cc.map((a) => a.email).join(', '), bcc: '', subject: m.subject, html: m.html ?? '', draftId: m.id }); }); };

  if (!boxes) return <div className="p-8 text-sm text-ink-500">Loading mail…</div>;
  if (!enabled || !boxes.length || !boxes.some((b) => b.connected)) return <Setup superAdmin={session?.role === 'SUPER_ADMIN'} enabled={enabled} />;

  const list = (
    <section className={clsx('flex min-h-0 flex-col border-ink-100 dark:border-ink-800 lg:border-r', threadId && 'hidden lg:flex')} data-testid="mail-list">
      <div className="flex items-center gap-2 border-b border-ink-100 p-3 dark:border-ink-800">
        <form className="relative flex-1" onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); }}>
          <Search size={15} className="pointer-events-none absolute left-2.5 top-2.5 text-ink-400" />
          <input className="input pl-8" placeholder={`Search ${FOLDERS.find((f) => f.id === folder)?.label.toLowerCase()}`} value={q} onChange={(e) => setQ(e.target.value)} data-testid="mail-search" />
        </form>
        <button className="btn-ghost p-2" title="Check for new mail" aria-label="Check for new mail" onClick={() => void syncNow()}><RefreshCw size={16} className={clsx(syncing && 'animate-spin')} /></button>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {rows === null && <li className="p-4 text-sm text-ink-500">Loading…</li>}
        {rows?.length === 0 && <li className="p-6 text-center text-sm text-ink-500">{query ? 'No messages match your search.' : 'Nothing here.'}</li>}
        {rows?.map((t) => (
          <li key={t.threadId}>
            <button className={clsx('flex w-full gap-3 border-b border-ink-50 px-3 py-2.5 text-left hover:bg-ink-50 dark:border-ink-800 dark:hover:bg-ink-800/60', threadId === t.threadId && 'bg-brand-50 dark:bg-brand-500/10')}
              onClick={() => (folder === 'DRAFTS' ? openDraft(t) : setThreadId(t.threadId))} data-testid="mail-row">
              <span className={clsx('mt-1.5 h-2 w-2 shrink-0 rounded-full', t.unread ? 'bg-brand-600' : 'bg-transparent')} />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2"><span className={clsx('truncate text-sm', t.unread ? 'font-semibold text-ink-900 dark:text-white' : 'text-ink-700 dark:text-ink-200')}>{folder === 'SENT' || folder === 'DRAFTS' ? `To: ${t.to.map((a) => a.name || a.email).join(', ') || '—'}` : t.from}</span>
                  {t.count > 1 && <span className="text-xs text-ink-400">{t.count}</span>}<span className="ml-auto shrink-0 text-xs text-ink-400">{short(t.date)}</span></span>
                <span className={clsx('block truncate text-sm', t.unread ? 'font-medium text-ink-900 dark:text-white' : 'text-ink-700 dark:text-ink-300')}>{t.subject}</span>
                <span className="flex items-center gap-1.5"><span className="truncate text-xs text-ink-500">{t.snippet}</span>
                  {t.hasAttachments && <Paperclip size={12} className="shrink-0 text-ink-400" />}{t.starred && <Star size={12} className="shrink-0 fill-amber-400 text-amber-400" />}
                  {t.status === 'FAILED' && <span className="shrink-0 rounded bg-rose-50 px-1 text-[10px] text-rose-700">Failed</span>}{t.status === 'BOUNCED' && <span className="shrink-0 rounded bg-rose-50 px-1 text-[10px] text-rose-700">Bounced</span>}
                  {t.spam && folder !== 'SPAM' && <span className="shrink-0 rounded bg-amber-50 px-1 text-[10px] text-amber-700">Possible spam</span>}
                  {t.customerId && <span className="shrink-0 rounded bg-emerald-50 px-1 text-[10px] text-emerald-700">Customer</span>}</span>
              </span>
            </button>
          </li>
        ))}
        {more && <li className="p-3 text-center"><button className="btn-ghost text-sm" onClick={() => void loadList(true)}>Load more</button></li>}
      </ul>
    </section>
  );

  const view = thread && (
    <section className={clsx('flex min-h-0 flex-col', !threadId && 'hidden lg:flex')} data-testid="mail-thread">
      <div className="flex flex-wrap items-center gap-1 border-b border-ink-100 px-3 py-2 dark:border-ink-800">
        <button className="btn-ghost p-2 lg:hidden" onClick={() => setThreadId(null)} aria-label="Back"><ArrowLeft size={18} /></button>
        {folder !== 'ARCHIVE' && <button className="btn-ghost px-2 text-sm" onClick={() => void act('move', { folder: 'ARCHIVE' })}><Archive size={16} />Archive</button>}
        {folder !== 'INBOX' && folder !== 'SENT' && <button className="btn-ghost px-2 text-sm" onClick={() => void act('move', { folder: 'INBOX' })}><Undo2 size={16} />Move to Inbox</button>}
        {folder !== 'SPAM' && folder !== 'SENT' && <button className="btn-ghost px-2 text-sm" onClick={() => void act('move', { folder: 'SPAM' })}><ShieldAlert size={16} />Spam</button>}
        {folder === 'TRASH' || folder === 'SPAM' ? <button className="btn-ghost px-2 text-sm text-rose-600" onClick={() => { if (confirm('Delete forever? This also removes it from the mail server.')) void act('delete', { scope: folder }); }}><Trash2 size={16} />Delete forever</button>
          : <button className="btn-ghost px-2 text-sm" onClick={() => void act('move', { folder: 'TRASH' })}><Trash2 size={16} />Trash</button>}
        <button className="btn-ghost px-2 text-sm" onClick={() => void act('unread')}><MailOpen size={16} />Mark unread</button>
        <button className="btn-ghost px-2 text-sm" onClick={() => void act(thread.messages.some((m) => m.starred) ? 'unstar' : 'star')}><Star size={16} className={clsx(thread.messages.some((m) => m.starred) && 'fill-amber-400 text-amber-400')} />Star</button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <h1 className="text-lg font-semibold text-ink-900 dark:text-white" data-testid="mail-thread-subject">{thread.subject}</h1>
        {thread.link && (thread.link.leadId || thread.link.customerId) && <div className="mt-2 flex flex-wrap gap-2 text-xs" data-testid="mail-link">
          {thread.link.customerName && <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">Customer · {thread.link.customerName}</span>}
          {thread.link.leadId && <button className="rounded-full bg-brand-50 px-2.5 py-1 text-brand-800 hover:underline dark:bg-brand-500/10 dark:text-brand-200" onClick={() => openLead(thread.link!.leadId!)}>Lead {thread.link.leadRef ?? ''} →</button>}
        </div>}
        <div className="mt-4 space-y-4">
          {thread.messages.map((m, i) => <MessageCard key={m.id} m={m} open={i === thread.messages.length - 1 || !m.seen} onReply={(mode) => void openCompose(mode, m)} />)}
        </div>
      </div>
    </section>
  );

  return (
    <div className="card flex h-[calc(100dvh-10.5rem)] min-h-0 flex-col overflow-hidden p-0 md:h-[calc(100dvh-7rem)] lg:h-[calc(100dvh-8rem)] lg:flex-row" data-testid="mail-page">
      <aside className={clsx('shrink-0 border-ink-100 bg-ink-50/50 p-3 dark:border-ink-800 dark:bg-ink-900/40 lg:w-60 lg:border-r', threadId && 'hidden lg:block')}>
        <button className="btn-primary w-full" onClick={() => void openCompose('new')} data-testid="mail-compose"><Pencil size={16} />New message</button>
        <div className="mt-3 space-y-0.5" data-testid="mail-boxes">
          {boxes.map((b) => (
            <button key={b.id} onClick={() => { setBoxId(b.id); setThreadId(null); setFolder('INBOX'); }} className={clsx('flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm', b.id === boxId ? 'bg-white font-medium shadow-sm dark:bg-ink-800' : 'hover:bg-white/70 dark:hover:bg-ink-800/60')}>
              <MailIcon size={15} className="shrink-0 text-ink-400" /><span className="min-w-0 flex-1"><span className="block truncate">{b.displayName}</span><span className="block truncate text-[11px] text-ink-400">{b.address}</span></span>
              {!b.connected && <span title="Not connected yet"><AlertTriangle size={13} className="text-amber-500" /></span>}
              {b.unread > 0 && <span className="rounded-full bg-brand-600 px-1.5 text-[11px] font-semibold text-white">{b.unread}</span>}
            </button>
          ))}
        </div>
        <nav className="mt-3 flex gap-1 overflow-x-auto border-t border-ink-100 pt-3 dark:border-ink-800 lg:block lg:space-y-0.5" data-testid="mail-folders">
          {FOLDERS.map(({ id, label, icon: I }) => (
            <button key={id} onClick={() => { setFolder(id); setThreadId(null); }} className={clsx('flex shrink-0 items-center gap-2 rounded-lg px-2 py-1.5 text-sm lg:w-full', folder === id ? 'bg-brand-50 font-medium text-brand-700 dark:bg-brand-500/10 dark:text-brand-200' : 'text-ink-600 hover:bg-white/70 dark:text-ink-300')}>
              <I size={15} /><span className="flex-1 text-left">{label}</span>
              {id === 'INBOX' && (counts.INBOX?.unread ?? 0) > 0 && <span className="text-xs font-semibold">{counts.INBOX!.unread}</span>}
              {id === 'DRAFTS' && (counts.DRAFTS?.total ?? 0) > 0 && <span className="text-xs text-ink-400">{counts.DRAFTS!.total}</span>}
            </button>
          ))}
        </nav>
        {box?.syncError && <p className="mt-3 rounded-lg bg-amber-50 p-2 text-xs text-amber-800 dark:bg-amber-950">{box.syncError}. Ask the super admin to check the login in Settings → Mailboxes.</p>}
        {box?.lastSyncAt && <p className="mt-3 text-[11px] text-ink-400">Checked {short(box.lastSyncAt)}</p>}
        <button className="btn-ghost mt-2 hidden w-full justify-start px-2 text-xs lg:flex" onClick={() => setSigOpen(true)} data-testid="mail-signature-open"><Pencil size={13} />Signature</button>
      </aside>
      <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(300px,380px)_1fr]">
        {list}
        {view ?? <section className="hidden items-center justify-center text-sm text-ink-400 lg:flex">Select a conversation to read it.</section>}
      </div>
      {compose && box && <Composer box={box} initial={compose} onClose={() => setCompose(null)} onSent={(m) => { setCompose(null); setToast(m); void loadList(); void loadBoxes(); if (threadId) void loadThread(threadId); }} />}
      {sigOpen && <SignatureDialog onClose={() => setSigOpen(false)} />}
      {(toast || err) && <div role={err ? 'alert' : 'status'} className={clsx('fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-full px-4 py-2 text-sm text-white shadow-lift md:bottom-6', err ? 'bg-rose-600' : 'bg-ink-900')} onClick={() => setErr(null)}>{err ?? toast}</div>}
    </div>
  );
}

function MessageCard({ m, open: initialOpen, onReply }: { m: Msg; open: boolean; onReply: (mode: 'reply' | 'replyAll' | 'forward') => void }) {
  const [open, setOpen] = useState(initialOpen), [err, setErr] = useState<string | null>(null);
  return (
    <article className="rounded-xl border border-ink-100 bg-white dark:border-ink-800 dark:bg-ink-900" data-testid="mail-message">
      <button className="flex w-full items-start gap-3 p-3 text-left" onClick={() => setOpen(!open)}>
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-100 text-sm font-semibold text-brand-700">{(m.from.name || m.from.email || '?').slice(0, 1).toUpperCase()}</span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2"><span className="truncate text-sm font-semibold text-ink-900 dark:text-white">{m.from.name || m.from.email}</span><span className="hidden truncate text-xs text-ink-400 sm:inline">&lt;{m.from.email}&gt;</span><span className="ml-auto shrink-0 text-xs text-ink-400">{full(m.date)}</span></span>
          {open ? <span className="block truncate text-xs text-ink-500">To {m.to.map(who).join(', ')}{m.cc.length ? ` · Cc ${m.cc.map(who).join(', ')}` : ''}</span> : <span className="block truncate text-xs text-ink-500">{m.text.slice(0, 140)}</span>}
        </span>
        <ChevronDown size={16} className={clsx('mt-1 shrink-0 text-ink-400 transition', open && 'rotate-180')} />
      </button>
      {open && <div className="border-t border-ink-50 px-3 pb-3 pt-2 dark:border-ink-800">
        {m.status === 'FAILED' && <p className="mb-2 rounded-lg bg-rose-50 p-2 text-xs text-rose-700">Not sent: {m.error}</p>}
        {m.status === 'BOUNCED' && <p className="mb-2 rounded-lg bg-rose-50 p-2 text-xs text-rose-700">The recipient’s server rejected this message: {m.error}</p>}
        {m.spam && <p className="mb-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-800">This message looks like spam. Be careful with links and attachments.</p>}
        <MailBody m={m} />
        {m.attachments.length > 0 && <ul className="mt-3 flex flex-wrap gap-2">{m.attachments.map((a) => <li key={a.id}><button className="flex items-center gap-1.5 rounded-lg border border-ink-200 px-2.5 py-1.5 text-xs hover:bg-ink-50 dark:border-ink-700" onClick={() => void download(a).catch((e) => setErr((e as Error).message))}><Paperclip size={13} />{a.name}<span className="text-ink-400">{kb(a.size)}</span></button></li>)}</ul>}
        {err && <p className="mt-2 text-xs text-rose-600">{err}</p>}
        {m.folder !== 'DRAFTS' && <div className="mt-3 flex flex-wrap gap-2">
          <button className="btn-outline px-3 py-1.5 text-sm" onClick={() => onReply('reply')} data-testid="mail-reply"><Reply size={15} />Reply</button>
          {m.to.length + m.cc.length > 1 && <button className="btn-outline px-3 py-1.5 text-sm" onClick={() => onReply('replyAll')}><ReplyAll size={15} />Reply all</button>}
          <button className="btn-outline px-3 py-1.5 text-sm" onClick={() => onReply('forward')}><Forward size={15} />Forward</button>
        </div>}
      </div>}
    </article>
  );
}
