/**
 * Mail sync (IMAP → local cache), write-back of flag / folder changes, and sending (SMTP, then a copy in Sent).
 * One worker loop on the API process polls every enabled mail login (default every 60 s). Nothing runs while the
 * "Mail server" integration is switched off, and nothing is ever sent unless a user clicks Send (or an approver clicks
 * "Send by email" / a customer notification is due).
 */
import { randomUUID } from 'node:crypto';
import { simpleParser, type ParsedMail, type AddressObject } from 'mailparser';
import type { Db } from './db.js';
import type { User } from './users.js';
import type { UploadStore } from './uploads.js';
import { MailStore, MailError, canUseMailbox, type Account, type Mailbox, type MailSettings } from './mail.js';
import { presetOf, mapFolders, realImap, realSmtp, buildRaw, SYNC_FOLDERS, type ImapFactory, type MailSmtpFactory, type ImapLike, type LocalFolder, type Preset } from './mail-providers.js';
import { sanitizeEmailHtml, htmlToText, snippetOf, normSubject, angle, angleIds, parseAddressList, textToHtml, escapeHtml } from './mail-sanitize.js';

export const MAX_MESSAGE_BYTES = 25 * 1024 * 1024;
export const MAX_SEND_ATTACH_BYTES = 20 * 1024 * 1024;
export const INITIAL_MAX_PER_FOLDER = 300;
export const FLAG_WINDOW = 300;
/** Header on system mail that carries a password: the local copy never stores its body. */
export const SENSITIVE_HEADER = 'X-SE-Sensitive';
const REDACTED = '[Login details email: the content is not stored in Source Easy. See the Sent folder at the mail host.]';

export interface MailDeps {
  db: Db; store: MailStore; uploads: UploadStore;
  settings: () => MailSettings;
  users: () => User[];
  notify: (userIds: string[], n: { leadId: string | null; product: string; detail: string; byName: string | null }) => Promise<void>;
  live: (d: Record<string, unknown>) => void;
  imap?: ImapFactory; smtp?: MailSmtpFactory;
  log?: { warn: (o: unknown, m?: string) => void; info?: (o: unknown, m?: string) => void };
  now?: () => number;
  /** Test hook: how long to wait before checking whether the host saved a sent copy itself. */
  sentCheckDelayMs?: number;
}

const addrs = (a: AddressObject | AddressObject[] | undefined) => (Array.isArray(a) ? a : a ? [a] : []).flatMap((x) => x.value ?? [])
  .map((v) => ({ email: String(v.address ?? '').toLowerCase(), name: v.name ? String(v.name).slice(0, 120) : null })).filter((v) => v.email.includes('@'));
const hdr = (p: ParsedMail, n: string) => { const v: any = p.headers.get(n.toLowerCase()); return v == null ? '' : typeof v === 'string' ? v : v.text ?? v.value ?? String(v); };
const redactErr = (e: unknown, secrets: string[] = []) => { let m = e instanceof Error ? e.message : String(e); for (const s of secrets) if (s && s.length >= 4) m = m.split(s).join('***'); return m.replace(/[\r\n]+/g, ' ').slice(0, 200); };
const fileKey = (id: string) => `ml_${id.replace(/-/g, '')}`.slice(0, 64);

export function spamScore(p: ParsedMail): number | null {
  const flag = hdr(p, 'x-spam-flag').trim().toLowerCase();
  const score = Number.parseFloat(hdr(p, 'x-spam-score'));
  const status = /score=(-?[\d.]+)/i.exec(hdr(p, 'x-spam-status'));
  if (Number.isFinite(score)) return score;
  if (status) return Number.parseFloat(status[1]!);
  if (flag === 'yes' || /^yes/i.test(hdr(p, 'x-spam-status'))) return 10;
  return null;
}

export class MailService {
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private imap: ImapFactory; private smtp: MailSmtpFactory;
  constructor(private d: MailDeps) { this.imap = d.imap ?? realImap; this.smtp = d.smtp ?? realSmtp; }
  get store() { return this.d.store; }
  private now() { return this.d.now ? this.d.now() : Date.now(); }

  // ------------------------------------------------------------ worker
  start() {
    const loop = async () => {
      const s = this.d.settings();
      try { if (s.enabled) await this.tick(); } catch (e) { this.d.log?.warn({ err: redactErr(e) }, 'mail tick failed'); }
      this.timer = setTimeout(loop, Math.max(20, s.pollSeconds || 60) * 1000); this.timer.unref?.();
    };
    this.timer = setTimeout(loop, 5000); this.timer.unref?.();
  }
  stop() { if (this.timer) clearTimeout(this.timer); this.timer = null; }
  /** One pass over every enabled login that backs at least one mailbox. */
  async tick(only?: string[]): Promise<{ accounts: number; fetched: number }> {
    if (this.running || !this.d.settings().enabled) return { accounts: 0, fetched: 0 };
    this.running = true; let fetched = 0, n = 0;
    try {
      const boxes = await this.store.mailboxes();
      for (const a of await this.store.accounts()) {
        if (!a.enabled || !a.hasPassword || (only && !only.includes(a.id)) || !boxes.some((b) => b.accountId === a.id && b.enabled)) continue;
        n++; fetched += await this.syncAccount(a.id).catch(() => 0);
      }
    } finally { this.running = false; }
    return { accounts: n, fetched };
  }

  private async open(accountId: string) {
    const c = await this.store.credentials(accountId); if (!c) throw new MailError('No saved password for this mail login', 409, 'no_password');
    const cli = this.imap({ host: c.servers.imapHost, port: c.servers.imapPort, secure: c.servers.imapSecure, user: c.account.login, pass: c.pass });
    return { c, cli };
  }

  async syncAccount(accountId: string): Promise<number> {
    let cli: ImapLike | null = null; let secret = '';
    try {
      const o = await this.open(accountId); cli = o.cli; secret = o.c.pass;
      await cli.connect();
      const preset = presetOf(o.c.account.provider);
      const paths = mapFolders(await cli.list(), o.c.servers.id === 'custom' ? { ...preset, ...o.c.servers } as Preset : preset);
      await this.writeBack(cli, o.c.account, paths);
      const state = { ...o.c.account.syncState }; let fetched = 0;
      for (const f of SYNC_FOLDERS) {
        if (preset.skipSync.includes(f) || !paths[f]) continue;
        fetched += await this.syncFolder(cli, o.c.account, f, paths[f]!, state);
      }
      await this.store.setSyncState(accountId, { state, ok: true, error: null });
      return fetched;
    } catch (e) {
      await this.store.setSyncState(accountId, { error: redactErr(e, [secret]) }).catch(() => undefined);
      this.d.log?.warn({ accountId, err: redactErr(e, [secret]) }, 'mail sync failed');
      throw e;
    } finally { await cli?.logout().catch(() => undefined); }
  }

  private async syncFolder(cli: ImapLike, a: Account, folder: LocalFolder, path: string, state: Account['syncState']): Promise<number> {
    const mb = await cli.mailboxOpen(path);
    const validity = String(mb.uidValidity);
    const st = state[folder];
    const initial = !st || st.uidValidity !== validity;
    // Flags / removals for what we already have (a message read, starred, moved or deleted in webmail or a phone app).
    if (!initial) await this.syncFlags(cli, a, path, validity);
    let uids: number[];
    if (initial) {
      const since = new Date(this.now() - this.d.settings().initialDays * 86400_000);
      uids = ((await cli.search({ since }, { uid: true })) || []).sort((x, y) => x - y).slice(-INITIAL_MAX_PER_FOLDER);
    } else {
      uids = ((await cli.search({ uid: `${st!.lastUid + 1}:*` }, { uid: true })) || []).filter((u) => u > st!.lastUid).sort((x, y) => x - y);
    }
    let last = initial ? 0 : st!.lastUid, n = 0;
    for (let i = 0; i < uids.length; i += 20) {
      const batch = uids.slice(i, i + 20);
      for await (const m of cli.fetch(batch, { uid: true, flags: true, source: { maxLength: MAX_MESSAGE_BYTES }, internalDate: true, size: true }, { uid: true })) {
        try { if (await this.ingest(a, folder, path, validity, m.uid, m.flags ?? new Set(), m.source ?? Buffer.alloc(0), { initial, internalDate: m.internalDate, size: m.size })) n++; }
        catch (e) { this.d.log?.warn({ accountId: a.id, folder, uid: m.uid, err: redactErr(e) }, 'mail ingest failed'); }
        last = Math.max(last, m.uid);
      }
    }
    if (!uids.length && initial) last = Math.max(0, Number(mb.uidNext ?? 1) - 1);
    state[folder] = { uidValidity: validity, lastUid: Math.max(last, uids.at(-1) ?? 0) };
    return n;
  }

  private async syncFlags(cli: ImapLike, a: Account, path: string, validity: string) {
    const rows = await this.d.db.all('SELECT id, imap_uid, seen, starred FROM mail_messages WHERE account_id = ? AND imap_folder = ? AND uid_validity = ? AND imap_uid IS NOT NULL ORDER BY imap_uid DESC LIMIT ?', a.id, path, validity, FLAG_WINDOW);
    if (!rows.length) return;
    const pending = new Set((await this.d.db.all('SELECT message_id FROM mail_ops WHERE account_id = ?', a.id)).map((r: any) => r.message_id));
    const byUid = new Map(rows.map((r: any) => [Number(r.imap_uid), r]));
    const seenUids = new Set<number>();
    for await (const m of cli.fetch(rows.map((r: any) => Number(r.imap_uid)), { uid: true, flags: true }, { uid: true })) {
      seenUids.add(m.uid); const r: any = byUid.get(m.uid); if (!r || pending.has(r.id)) continue;
      const seen = !!m.flags?.has('\\Seen'), starred = !!m.flags?.has('\\Flagged');
      if (seen !== !!r.seen || starred !== !!r.starred) await this.d.db.run('UPDATE mail_messages SET seen = ?, starred = ?, updated_at = now() WHERE id = ?', seen, starred, r.id);
    }
    // Gone from this folder at the host (moved or deleted elsewhere): drop the cached copy; a move shows up in its new folder.
    for (const [uid, r] of byUid) if (!seenUids.has(uid) && !pending.has((r as any).id)) await this.dropLocal((r as any).id);
  }
  private async dropLocal(id: string) { await this.d.db.run('DELETE FROM mail_messages WHERE id = ?', id); try { this.d.uploads.removeAll(fileKey(id)); } catch { /* none */ } }

  /** Pending local changes (read, star, move, delete) written to the host. */
  private async writeBack(cli: ImapLike, a: Account, paths: Partial<Record<LocalFolder, string>>) {
    const ops = await this.d.db.all('SELECT o.id, o.op, o.tries, o.message_id, m.imap_folder, m.imap_uid, m.uid_validity FROM mail_ops o LEFT JOIN mail_messages m ON m.id = o.message_id WHERE o.account_id = ? ORDER BY o.id LIMIT 200', a.id);
    let open: string | null = null;
    for (const o of ops as any[]) {
      const done = () => this.d.db.run('DELETE FROM mail_ops WHERE id = ?', o.id);
      if (!o.imap_uid || !o.imap_folder) { if (o.tries >= 20 || !o.imap_folder && o.tries >= 3) await done(); else await this.d.db.run('UPDATE mail_ops SET tries = tries + 1 WHERE id = ?', o.id); continue; }
      try {
        if (open !== o.imap_folder) { const mb = await cli.mailboxOpen(o.imap_folder); open = o.imap_folder; if (String(mb.uidValidity) !== String(o.uid_validity)) { await done(); continue; } }
        const uid = [Number(o.imap_uid)];
        if (o.op === 'seen') await cli.messageFlagsAdd(uid, ['\\Seen'], { uid: true });
        else if (o.op === 'unseen') await cli.messageFlagsRemove(uid, ['\\Seen'], { uid: true });
        else if (o.op === 'star') await cli.messageFlagsAdd(uid, ['\\Flagged'], { uid: true });
        else if (o.op === 'unstar') await cli.messageFlagsRemove(uid, ['\\Flagged'], { uid: true });
        else if (o.op === 'delete') { await cli.messageDelete(uid, { uid: true }); await this.dropLocal(o.message_id); }
        else if (o.op.startsWith('move:')) {
          const to = o.op.slice(5) as LocalFolder; let dest = paths[to];
          if (!dest && to === 'ARCHIVE') { await cli.mailboxCreate('Archive').catch(() => undefined); dest = paths.ARCHIVE = 'Archive'; open = null; }
          if (dest && dest !== o.imap_folder) {
            await cli.messageMove(uid, dest, { uid: true });
            // New UID in the destination: the next pass of that folder re-attaches it by Message-ID.
            await this.d.db.run('UPDATE mail_messages SET imap_folder = ?, imap_uid = NULL, uid_validity = NULL WHERE id = ?', dest, o.message_id);
          }
        }
        await done();
      } catch (e) {
        await this.d.db.run('UPDATE mail_ops SET tries = tries + 1, last_error = ? WHERE id = ?', redactErr(e), o.id);
        if (o.tries >= 10) await done();
      }
    }
  }

  // ------------------------------------------------------------ ingest
  private async route(a: Account, folder: LocalFolder, p: ParsedMail, from: string, rcpts: string[]): Promise<Mailbox | null> {
    const all = (await this.store.mailboxes()).filter((m) => m.enabled);
    const mine = all.filter((m) => m.accountId === a.id);
    let pick: Mailbox | null = null;
    if (folder === 'SENT') pick = mine.find((m) => m.address === from) ?? mine.find((m) => m.address === a.login) ?? mine[0] ?? null;
    else pick = mine.find((m) => rcpts.includes(m.address)) ?? mine.find((m) => m.catchAll) ?? mine.find((m) => m.address === a.login) ?? mine[0] ?? null;
    // Privacy: customer mail never lands in a China mailbox.
    if (pick && pick.kind === 'SHARED' && pick.audience === 'CHINA' && folder !== 'SENT' && (await this.isCustomer(from))) {
      pick = all.find((m) => m.catchAll && m.audience === 'INDIA') ?? null;
      this.d.log?.info?.({ accountId: a.id }, 'customer mail re-routed away from a China mailbox');
    }
    return pick;
  }
  async isCustomer(email: string) {
    if (!email) return false;
    return !!(await this.d.db.get(`SELECT 1 x FROM customers WHERE email_key = ? OR lower(COALESCE(email,'')) = ? UNION ALL SELECT 1 FROM customer_users WHERE lower(COALESCE(email,'')) = ?
      UNION ALL SELECT 1 FROM leads WHERE lower(COALESCE(contact_email,'')) = ? LIMIT 1`, email, email, email, email));
  }
  /** Customer / lead / supplier for an address (latest lead). */
  async linkFor(email: string): Promise<{ customerId: string | null; leadId: string | null; supplierId: string | null; assignedTo: string | null }> {
    if (!email) return { customerId: null, leadId: null, supplierId: null, assignedTo: null };
    const c = await this.d.db.get(`SELECT id FROM customers WHERE email_key = ? OR lower(COALESCE(email,'')) = ? UNION ALL SELECT customer_id FROM customer_users WHERE lower(COALESCE(email,'')) = ? LIMIT 1`, email, email, email);
    const l = await this.d.db.get(`SELECT id, customer_id, assigned_to FROM leads WHERE lower(COALESCE(contact_email,'')) = ? ${c ? 'OR customer_id = ?' : ''} ORDER BY created_at DESC LIMIT 1`, ...(c ? [email, c.id] : [email]));
    const s = c || l ? null : await this.d.db.get(`SELECT id FROM suppliers WHERE position(? in lower(COALESCE(contact,''))) > 0 LIMIT 1`, email).catch(() => null);
    return { customerId: c?.id ?? l?.customer_id ?? null, leadId: l?.id ?? null, supplierId: s?.id ?? null, assignedTo: l?.assigned_to ?? null };
  }
  private async threadFor(mailboxId: string, messageId: string, refs: string[], subject: string, people: string[]): Promise<string> {
    const ids = [...new Set(refs)].slice(-30);
    if (ids.length) { const r = await this.d.db.get('SELECT thread_id FROM mail_messages WHERE mailbox_id = ? AND message_id = ANY(?) ORDER BY sent_at DESC LIMIT 1', mailboxId, ids); if (r) return r.thread_id; }
    // A reply that arrived before its parent (or our own sent copy that references this one).
    const child = await this.d.db.get('SELECT thread_id FROM mail_messages WHERE mailbox_id = ? AND (in_reply_to = ? OR ? = ANY(refs)) LIMIT 1', mailboxId, messageId, messageId);
    if (child) return child.thread_id;
    const ns = normSubject(subject);
    if (ns && people.length && ids.length) {
      const rows = await this.d.db.all(`SELECT thread_id, subject, from_email, to_list FROM mail_messages WHERE mailbox_id = ? AND sent_at > now() - interval '30 days' ORDER BY sent_at DESC LIMIT 50`, mailboxId);
      const hit = rows.find((r: any) => normSubject(r.subject) === ns && (people.includes(r.from_email) || (r.to_list ?? []).some((t: any) => people.includes(t.email))));
      if (hit) return hit.thread_id;
    }
    return randomUUID();
  }

  /** Stores one message from the host. Returns true when a new row was created. Exposed for tests. */
  async ingest(a: Account, folder: LocalFolder, path: string, validity: string, uid: number, flags: Set<string>, raw: Buffer,
    o: { initial?: boolean; internalDate?: Date | string; size?: number } = {}): Promise<boolean> {
    const dup = await this.d.db.get('SELECT id FROM mail_messages WHERE account_id = ? AND imap_folder = ? AND uid_validity = ? AND imap_uid = ?', a.id, path, validity, uid);
    if (dup) return false;
    const p: ParsedMail = await simpleParser(raw, { maxHtmlLengthToParse: 2_000_000 });
    const from = addrs(p.from)[0] ?? { email: '', name: null };
    const to = addrs(p.to), cc = addrs(p.cc), bcc = addrs(p.bcc);
    const extra = ['delivered-to', 'x-original-to', 'envelope-to', 'x-forwarded-to'].flatMap((h) => parseAddressList(hdr(p, h)).map((x) => x.email));
    const rcpts = [...new Set([...to, ...cc, ...bcc].map((x) => x.email).concat(extra))];
    const messageId = angle(p.messageId) ?? `<imap.${a.id}.${validity}.${uid}@source-easy.local>`;
    const inReplyTo = angle(p.inReplyTo);
    const refs = [...angleIds(Array.isArray(p.references) ? p.references.join(' ') : p.references ?? ''), ...(inReplyTo ? [inReplyTo] : [])];
    const seen = flags.has('\\Seen'), starred = flags.has('\\Flagged');
    const mb = await this.route(a, folder, p, from.email, rcpts);
    if (!mb) return false;
    // Same message already known in this mailbox+folder (our own sent copy, or a message we moved): attach the host UID.
    const known = await this.d.db.get('SELECT id FROM mail_messages WHERE mailbox_id = ? AND message_id = ? AND folder = ? AND (imap_uid IS NULL OR uid_validity IS DISTINCT FROM ?) LIMIT 1', mb.id, messageId, folder, validity);
    if (known) {
      await this.d.db.run('UPDATE mail_messages SET account_id = ?, imap_folder = ?, imap_uid = ?, uid_validity = ?, seen = ?, starred = ?, updated_at = now() WHERE id = ?', a.id, path, uid, validity, seen || folder === 'SENT', starred, known.id);
      return false;
    }
    const sensitive = !!hdr(p, SENSITIVE_HEADER.toLowerCase());
    const id = randomUUID();
    let html: string | null = null, remote = false;
    if (!sensitive && typeof p.html === 'string' && p.html) { const s = sanitizeEmailHtml(p.html); html = s.html; remote = s.remoteImages; }
    const text = sensitive ? REDACTED : (p.text || (p.html ? htmlToText(String(p.html)) : '')).slice(0, 200_000);
    // Attachments (inline images were turned into data: URLs inside the HTML by the parser).
    const atts: any[] = [];
    if (!sensitive) {
      let total = 0; const files: { name: string; mime: string; data: Buffer; cid?: string; inline: boolean }[] = [];
      for (const x of p.attachments ?? []) {
        const data = x.content as Buffer; if (!data?.length || total + data.length > MAX_MESSAGE_BYTES) continue;
        total += data.length;
        const inline = x.contentDisposition === 'inline' && !!x.cid && !!p.html && String(p.html).includes('data:');
        files.push({ name: String(x.filename || 'attachment').slice(0, 120), mime: String(x.contentType || 'application/octet-stream').slice(0, 100), data, cid: x.cid, inline });
      }
      if (files.length) {
        const saved = this.d.uploads.save(fileKey(id), files.map((f) => ({ name: f.name, mime: f.mime, data: f.data })));
        const fresh = saved.slice(-files.length);
        fresh.forEach((s, i) => atts.push({ id: s.id, name: s.name, mime: s.mime, size: s.size, inline: files[i]!.inline }));
      }
    }
    const counterpart = folder === 'SENT' ? (to[0]?.email ?? '') : from.email;
    const link = await this.linkFor(counterpart);
    const people = [from.email, ...to.map((t) => t.email)].filter(Boolean);
    const threadId = await this.threadFor(mb.id, messageId, refs, p.subject ?? '', people);
    const score = spamScore(p);
    const date = p.date && !Number.isNaN(+p.date) ? p.date : o.internalDate ? new Date(o.internalDate) : new Date(this.now());
    await this.d.db.run(`INSERT INTO mail_messages (id, mailbox_id, account_id, folder, imap_folder, imap_uid, uid_validity, message_id, in_reply_to, refs, thread_id,
        from_email, from_name, to_list, cc_list, bcc_list, subject, snippet, text_body, html_body, remote_images, attachments, sent_at, seen, starred, spam_score, status,
        lead_id, customer_id, supplier_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?::jsonb,?::jsonb,?::jsonb,?,?,?,?,?,?::jsonb,?,?,?,?,?,?,?,?)`,
      id, mb.id, a.id, folder, path, uid, validity, messageId, inReplyTo, refs, threadId, from.email || null, from.name, JSON.stringify(to), JSON.stringify(cc), JSON.stringify(bcc),
      String(p.subject ?? '').replace(/[\r\n]+/g, ' ').slice(0, 300), sensitive ? 'Login details email' : snippetOf(text), text, html, remote, JSON.stringify(atts), date.toISOString(),
      seen || folder === 'SENT', starred, score, folder === 'SENT' ? 'SENT' : null, link.leadId, link.customerId, link.supplierId);
    // A bounce (delivery status report) marks the original sent message.
    if (folder === 'INBOX' && /multipart\/report/i.test(hdr(p, 'content-type')) ) await this.markBounce(mb.id, raw.toString('latin1'));
    this.d.live({ type: 'mail', mailboxId: mb.id, at: this.now() });
    if (folder === 'INBOX' && !seen && !o.initial && (score == null || score < 5)) await this.alert(mb, { id, threadId, fromLabel: from.name || from.email, subject: p.subject ?? '', link });
    return true;
  }
  private async markBounce(mailboxId: string, raw: string) {
    const ids = raw.match(/<se\.[^<>\s]+>/g) ?? [];
    for (const mid of new Set(ids)) {
      const diag = /Diagnostic-Code:\s*([^\r\n]+)/i.exec(raw)?.[1]?.slice(0, 200) ?? 'The receiving server returned the message';
      await this.d.db.run("UPDATE mail_messages SET status = 'BOUNCED', error = ?, updated_at = now() WHERE message_id = ? AND folder = 'SENT'", diag, mid);
    }
  }
  /** Who hears about new mail: personal → the owner; shared → the lead's assigned staff + Marketplace Team + super admin (when linked), else everyone with access. */
  private async alert(mb: Mailbox, m: { id: string; threadId: string; fromLabel: string; subject: string; link: { leadId: string | null; assignedTo: string | null } }) {
    const users = this.d.users();
    let ids = this.store.usersOf(mb, users);
    if (mb.kind === 'SHARED' && m.link.leadId) {
      const pick = new Set(users.filter((u) => u.role === 'SUPER_ADMIN' || u.role === 'MARKETPLACE_TEAM').map((u) => u.id));
      if (m.link.assignedTo) pick.add(m.link.assignedTo);
      const narrowed = ids.filter((i) => pick.has(i));
      if (narrowed.length) ids = narrowed;
    }
    if (!ids.length) return;
    await this.d.notify(ids, { leadId: mb.audience === 'INDIA' || mb.kind === 'PERSONAL' ? m.link.leadId : null, product: `${m.fromLabel}: ${m.subject || '(no subject)'}`.slice(0, 120), detail: `mail:${mb.id}:${m.threadId}`, byName: m.fromLabel.slice(0, 80) });
  }

  // ------------------------------------------------------------ test a login
  async testAccount(accountId: string): Promise<{ ok: boolean; imap: string; smtp: string; folders?: Partial<Record<LocalFolder, string>> }> {
    const c = await this.store.credentials(accountId); if (!c) return { ok: false, imap: 'No saved password', smtp: 'No saved password' };
    let imap = 'OK', smtp = 'OK', ok = true, folders: Partial<Record<LocalFolder, string>> | undefined;
    const cli = this.imap({ host: c.servers.imapHost, port: c.servers.imapPort, secure: c.servers.imapSecure, user: c.account.login, pass: c.pass });
    try { await cli.connect(); folders = mapFolders(await cli.list(), presetOf(c.account.provider)); imap = `Signed in to ${c.servers.imapHost}`; }
    catch (e) { ok = false; imap = `Failed: ${redactErr(e, [c.pass])}`; } finally { await cli.logout().catch(() => undefined); }
    const tx = this.smtp({ host: c.servers.smtpHost, port: c.servers.smtpPort, secure: c.servers.smtpSecure, requireTLS: c.servers.smtpStartTls, user: c.account.login, pass: c.pass });
    try { await tx.verify?.(); smtp = `Signed in to ${c.servers.smtpHost} (nothing was sent)`; } catch (e) { ok = false; smtp = `Failed: ${redactErr(e, [c.pass])}`; } finally { tx.close?.(); }
    await this.store.setSyncState(accountId, { ok, error: ok ? null : `${imap} / ${smtp}`.slice(0, 300) });
    return { ok, imap, smtp, folders };
  }

  // ------------------------------------------------------------ send
  /** SMTP send from a mailbox, then make sure a copy is in the host's Sent folder (APPEND unless the host saves it itself). */
  async deliver(mb: Mailbox, mail: { to: { email: string; name: string | null }[]; cc?: { email: string; name: string | null }[]; bcc?: { email: string; name: string | null }[];
    subject: string; html: string; text: string; messageId: string; inReplyTo?: string | null; references?: string[]; attachments?: { filename: string; content: Buffer; contentType: string }[]; sensitive?: boolean; fromName: string }) {
    if (!mb.accountId) throw new MailError('This mailbox has no mail login yet. Ask the super admin to connect it in Settings → Mailboxes.', 409, 'no_account');
    const c = await this.store.credentials(mb.accountId); if (!c || !c.account.enabled) throw new MailError('The mail login for this mailbox is not set up or switched off', 409, 'no_account');
    const fmt = (x: { email: string; name: string | null }) => (x.name ? `"${x.name.replace(/["\\\r\n]/g, '')}" <${x.email}>` : x.email);
    const m: Record<string, unknown> = {
      from: `"${mail.fromName.replace(/["\\\r\n]/g, '')}" <${mb.address}>`, to: mail.to.map(fmt).join(', '), cc: (mail.cc ?? []).map(fmt).join(', ') || undefined, bcc: (mail.bcc ?? []).map(fmt).join(', ') || undefined,
      replyTo: mb.address, // replies come back to the same mailbox (also when sending through a plain @gmail.com login)
      subject: mail.subject.replace(/[\r\n]+/g, ' '), html: mail.html, text: mail.text, messageId: mail.messageId, date: new Date(this.now()),
      inReplyTo: mail.inReplyTo || undefined, references: mail.references?.length ? mail.references.join(' ') : undefined,
      attachments: mail.attachments ?? [], headers: mail.sensitive ? { [SENSITIVE_HEADER]: '1' } : {},
    };
    const tx = this.smtp({ host: c.servers.smtpHost, port: c.servers.smtpPort, secure: c.servers.smtpSecure, requireTLS: c.servers.smtpStartTls, user: c.account.login, pass: c.pass });
    try { await tx.sendMail(m); } catch (e) { throw new MailError(`Sending failed: ${redactErr(e, [c.pass])}`, 502, 'send_failed'); } finally { tx.close?.(); }
    // Copy in Sent (best effort, after the send succeeded). Gmail saves SMTP mail itself; never duplicate.
    const preset = presetOf(c.account.provider);
    if (!preset.autoSavesSent) {
      void (async () => {
        await new Promise((r) => setTimeout(r, this.d.sentCheckDelayMs ?? 4000));
        const cli = this.imap({ host: c.servers.imapHost, port: c.servers.imapPort, secure: c.servers.imapSecure, user: c.account.login, pass: c.pass });
        try {
          await cli.connect();
          const sent = mapFolders(await cli.list(), preset).SENT ?? 'Sent';
          await cli.mailboxOpen(sent);
          const have = await cli.search({ header: { 'message-id': mail.messageId } }, { uid: true });
          if (!have || !have.length) await cli.append(sent, await buildRaw(m), ['\\Seen']);
        } catch (e) { this.d.log?.warn({ mailboxId: mb.id, err: redactErr(e, [c.pass]) }, 'could not save a copy in Sent'); }
        finally { await cli.logout().catch(() => undefined); }
      })();
    }
  }

  /** A user's message (new, reply, reply-all, forward). The local Sent row is created first so a failure is visible. */
  async send(u: User, mb: Mailbox, b: { to: string; cc?: string; bcc?: string; subject: string; html: string; replyToId?: string | null; draftId?: string | null;
    files?: { name: string; mime: string; data: Buffer }[]; forwardFrom?: { messageId: string; attIds: string[] } | null }) {
    if (!canUseMailbox(u, mb)) throw new MailError('Not found', 404, 'not_found');
    const to = parseAddressList(b.to), cc = parseAddressList(b.cc ?? ''), bcc = parseAddressList(b.bcc ?? '');
    if (!to.length) throw new MailError('Add at least one recipient', 400, 'to');
    if (to.length + cc.length + bcc.length > 50) throw new MailError('Up to 50 recipients', 400, 'to');
    const subject = String(b.subject ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 300) || '(no subject)';
    const { sanitizeComposerHtml } = await import('./mail-sanitize.js');
    const html = sanitizeComposerHtml(String(b.html ?? '').slice(0, 500_000));
    const text = htmlToText(html);
    let parent: any = null;
    if (b.replyToId) { parent = await this.store.message(b.replyToId); if (!parent || parent.mailbox_id !== mb.id) throw new MailError('Not found', 404, 'not_found'); }
    const files = [...(b.files ?? [])];
    if (b.forwardFrom) {
      const src = await this.store.message(b.forwardFrom.messageId);
      if (!src || src.mailbox_id !== mb.id) throw new MailError('Not found', 404, 'not_found');
      for (const aid of b.forwardFrom.attIds) { const f = this.d.uploads.read(fileKey(src.id), aid); if (f) files.push({ name: f.meta.name, mime: f.meta.mime, data: f.data }); }
    }
    if (files.reduce((s, f) => s + f.data.length, 0) > MAX_SEND_ATTACH_BYTES) throw new MailError('Attachments are limited to 20 MB per message', 413, 'size');
    const id = randomUUID(), messageId = `<se.${id.replace(/-/g, '')}@${mb.address.split('@')[1]}>`;
    const refs = parent ? [...(parent.refs ?? []), parent.message_id].filter(Boolean).slice(-20) : [];
    const threadId = parent ? parent.thread_id : randomUUID();
    const link = await this.linkFor(to[0]!.email);
    const atts = files.length ? this.d.uploads.save(fileKey(id), files).map((s) => ({ id: s.id, name: s.name, mime: s.mime, size: s.size, inline: false })) : [];
    await this.d.db.run(`INSERT INTO mail_messages (id, mailbox_id, account_id, folder, message_id, in_reply_to, refs, thread_id, from_email, from_name, to_list, cc_list, bcc_list, subject, snippet, text_body, html_body,
        attachments, sent_at, seen, status, lead_id, customer_id, supplier_id, created_by) VALUES (?,?,?,'SENT',?,?,?,?,?,?,?::jsonb,?::jsonb,?::jsonb,?,?,?,?,?::jsonb,?,true,'SENDING',?,?,?,?)`,
      id, mb.id, mb.accountId, messageId, parent?.message_id ?? null, refs, threadId, mb.address, u.name, JSON.stringify(to), JSON.stringify(cc), JSON.stringify(bcc), subject, snippetOf(text), text, html,
      JSON.stringify(atts), new Date(this.now()).toISOString(), link.leadId, link.customerId, link.supplierId, u.id);
    if (b.draftId) await this.d.db.run("DELETE FROM mail_messages WHERE id = ? AND mailbox_id = ? AND folder = 'DRAFTS' AND created_by = ?", b.draftId, mb.id, u.id);
    try {
      await this.deliver(mb, { to, cc, bcc, subject, html, text, messageId, inReplyTo: parent?.message_id ?? null, references: refs, fromName: u.name,
        attachments: files.map((f) => ({ filename: f.name, content: f.data, contentType: f.mime })) });
      await this.d.db.run("UPDATE mail_messages SET status = 'SENT', error = NULL, updated_at = now() WHERE id = ?", id);
    } catch (e) {
      await this.d.db.run("UPDATE mail_messages SET status = 'FAILED', error = ?, updated_at = now() WHERE id = ?", (e as Error).message.slice(0, 300), id);
      this.d.live({ type: 'mail', mailboxId: mb.id, at: this.now() });
      throw e;
    }
    this.d.live({ type: 'mail', mailboxId: mb.id, at: this.now() });
    return { id, threadId, status: 'SENT' };
  }

  /** System mail (login details, customer notifications) from the configured mailbox. `sensitive` = never stored locally. */
  async sendSystem(m: { to: string; subject: string; text: string; html?: string; sensitive?: boolean }) {
    const s = this.d.settings(); if (!s.enabled) throw new MailError('Mail is switched off', 409, 'disabled');
    const mb = await this.systemMailbox(); if (!mb) throw new MailError('No sending mailbox is set', 409, 'no_mailbox');
    const to = parseAddressList(m.to); if (!to.length) throw new MailError('No recipient', 400, 'to');
    const id = randomUUID(), messageId = `<se.sys.${id.replace(/-/g, '')}@${mb.address.split('@')[1]}>`;
    await this.deliver(mb, { to, subject: m.subject, text: m.text, html: m.html ?? textToHtml(m.text), messageId, fromName: s.fromName || 'Source Easy', sensitive: !!m.sensitive });
    if (!m.sensitive) {
      // Non-sensitive notifications keep a local Sent copy so staff can see what went out.
      await this.d.db.run(`INSERT INTO mail_messages (id, mailbox_id, account_id, folder, message_id, thread_id, from_email, from_name, to_list, subject, snippet, text_body, html_body, sent_at, seen, status)
        VALUES (?,?,?,'SENT',?,?,?,?,?::jsonb,?,?,?,?,?,true,'SENT')`, id, mb.id, mb.accountId, messageId, randomUUID(), mb.address, s.fromName || 'Source Easy', JSON.stringify(to), m.subject.slice(0, 300), snippetOf(m.text), m.text, m.html ?? textToHtml(m.text), new Date(this.now()).toISOString());
    }
  }
  async systemMailbox(): Promise<Mailbox | null> {
    const s = this.d.settings(); const all = (await this.store.mailboxes()).filter((m) => m.enabled && m.accountId);
    // An explicit choice wins (switching from Gmail to Zoho later is just this setting). Otherwise support@<domain>, then the
    // India catch-all, then the first India shared mailbox — so a single Gmail mailbox works with no extra setup.
    if (s.notifyMailbox) return all.find((m) => m.address === s.notifyMailbox!.toLowerCase()) ?? null;
    const shared = all.filter((m) => m.kind === 'SHARED' && m.audience === 'INDIA');
    return all.find((m) => m.address === `support@${s.domain}`.toLowerCase()) ?? shared.find((m) => m.catchAll) ?? shared[0] ?? null;
  }
  async systemReady(): Promise<boolean> {
    if (!this.d.settings().enabled) return false;
    const mb = await this.systemMailbox(); if (!mb?.accountId) return false;
    const a = await this.store.account(mb.accountId); return !!a && a.enabled && a.hasPassword;
  }
}

export const loginEmailHtml = (v: { name: string; loginUrl: string; login: string; phone: string; password: string }) => `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1f2937;line-height:1.5;max-width:560px">
<p style="font-size:18px;font-weight:bold;color:#0f766e;margin:0 0 12px">Welcome to Source Easy</p>
<p>Dear ${escapeHtml(v.name)},</p>
<p>Thank you for registering with Source Easy. Your account is verified and ready to use.</p>
<table style="border-collapse:collapse;margin:12px 0;background:#f3f4f6;width:100%">
<tr><td style="padding:8px 12px;color:#6b7280">Sign in at</td><td style="padding:8px 12px"><a href="${escapeHtml(v.loginUrl)}">${escapeHtml(v.loginUrl)}</a></td></tr>
<tr><td style="padding:8px 12px;color:#6b7280">Login</td><td style="padding:8px 12px">${escapeHtml(v.login)} (or your mobile number ${escapeHtml(v.phone)})</td></tr>
<tr><td style="padding:8px 12px;color:#6b7280">Temporary password</td><td style="padding:8px 12px;font-family:monospace;font-size:16px"><strong>${escapeHtml(v.password)}</strong></td></tr>
</table>
<p>You will be asked to choose your own password the first time you sign in. You can also use the Source Easy customer app.</p>
<p>Regards,<br>Source Easy</p></div>`;
