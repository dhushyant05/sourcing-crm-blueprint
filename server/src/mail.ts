/**
 * In-app mailbox ("own email"): accounts (IMAP/SMTP logins), mailboxes (personal / shared views) and the message cache.
 *
 * Privacy rules
 *  - A PERSONAL mailbox is private to its owner. Nobody else reads it, the super admin included; the super admin can only
 *    re-assign or switch it off (audited).
 *  - A SHARED mailbox has an audience. INDIA mailboxes (support@, sourcing@, sales@ …) carry customer mail and are never
 *    visible to China roles. CHINA mailboxes are never visible to India office roles (Marketplace Team / super admin may be
 *    granted). Mail from a known customer that lands in a CHINA mailbox is re-routed to the INDIA catch-all.
 *  - Customer / supplier links on messages follow the same split (China never gets customer ids, India staff never get suppliers).
 * App passwords are AES-256-GCM sealed (key from the server secret via HKDF with its own label) and never returned.
 */
import { hkdfSync, randomUUID } from 'node:crypto';
import type { Db } from './db.js';
import type { User } from './users.js';
import type { Role } from './roles.js';
import { ROLES, fullView } from './roles.js';
import { seal, unseal } from './payment-settings.js';
import { MAIL_PROVIDERS, presetOf, serversFor, type LocalFolder, type MailProvider, FOLDERS } from './mail-providers.js';
import { isEmail } from './mail-sanitize.js';

export class MailError extends Error { constructor(msg: string, public status = 400, public appCode = 'invalid') { super(msg); } }
const INFO = 'source-easy/mail-accounts/v1';
export const mailKey = (root: string) => Buffer.from(hkdfSync('sha256', Buffer.from(root, 'utf8'), Buffer.from('source-easy-settings'), Buffer.from(INFO), 32));

export interface MailSettings { enabled: boolean; domain: string; pollSeconds: number; initialDays: number; notifyMailbox: string | null; fromName: string }
export const DEFAULT_SETTINGS: MailSettings = { enabled: false, domain: 'sourceeasy.in', pollSeconds: 60, initialDays: 30, notifyMailbox: null, fromName: 'Source Easy' };

export interface Account { id: string; login: string; provider: MailProvider; servers: Record<string, unknown>; enabled: boolean; hasPassword: boolean; syncState: Record<string, { uidValidity: string; lastUid: number }>; lastSyncAt: string | null; lastOkAt: string | null; lastError: string | null }
export interface Mailbox { id: string; address: string; displayName: string; kind: 'PERSONAL' | 'SHARED'; ownerUserId: string | null; audience: 'INDIA' | 'CHINA'; roles: Role[]; memberIds: string[]; accountId: string | null; catchAll: boolean; enabled: boolean; sort: number }

const isChina = (r: string) => r.startsWith('CHINA');
const isIndiaOffice = (r: string) => r === 'INDIA_STAFF' || r === 'INDIA_ADMIN';
export const INDIA_DEFAULT_ROLES: Role[] = ['INDIA_STAFF', 'INDIA_ADMIN', 'MARKETPLACE_TEAM', 'SUPER_ADMIN'];
export const CHINA_DEFAULT_ROLES: Role[] = ['CHINA_STAFF', 'CHINA_ADMIN', 'SUPER_ADMIN'];
/** Roles a shared mailbox of this audience may ever include. */
export const allowedRoles = (aud: 'INDIA' | 'CHINA'): Role[] => (aud === 'INDIA'
  ? ['INDIA_STAFF', 'INDIA_ADMIN', 'MARKETPLACE_TEAM', 'SUPER_ADMIN'] : ['CHINA_STAFF', 'CHINA_ADMIN', 'MARKETPLACE_TEAM', 'SUPER_ADMIN']);

/** Who may open a mailbox. Pure: unit-tested for the privacy rules. */
export function canUseMailbox(u: { id: string; role: string } | null | undefined, m: Mailbox | null | undefined): boolean {
  if (!u || !m || !m.enabled || u.role === 'SUPPLIER') return false;
  if (m.kind === 'PERSONAL') return m.ownerUserId === u.id;
  if (m.audience === 'INDIA' && isChina(u.role)) return false;
  if (m.audience === 'CHINA' && isIndiaOffice(u.role)) return false;
  if (!allowedRoles(m.audience).includes(u.role as Role)) return false;
  return u.role === 'SUPER_ADMIN' || m.roles.includes(u.role as Role) || m.memberIds.includes(u.id);
}

const acc = (r: any): Account => ({ id: r.id, login: r.login, provider: (MAIL_PROVIDERS.includes(r.provider) ? r.provider : 'zoho_in') as MailProvider, servers: r.servers ?? {}, enabled: !!r.enabled,
  hasPassword: !!r.secret_enc, syncState: r.sync_state ?? {}, lastSyncAt: r.last_sync_at ?? null, lastOkAt: r.last_ok_at ?? null, lastError: r.last_error ?? null });
const box = (r: any): Mailbox => ({ id: r.id, address: r.address, displayName: r.display_name, kind: r.kind, ownerUserId: r.owner_user_id ?? null, audience: r.audience,
  roles: (r.roles ?? []).filter((x: string) => (ROLES as readonly string[]).includes(x)), memberIds: r.member_ids ?? [], accountId: r.account_id ?? null, catchAll: !!r.catch_all, enabled: !!r.enabled, sort: r.sort ?? 100 });

const clip = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const CTRL = /[\u0000-\u001f\u007f]/;
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export class MailStore {
  private key: Buffer;
  constructor(readonly db: Db, rootSecret: string) {
    if (!rootSecret || rootSecret.length < 32) throw new Error('A server secret of at least 32 characters is required to encrypt mailbox passwords');
    this.key = mailKey(rootSecret);
  }
  async audit(actor: string | null, action: string, ids: { mailboxId?: string | null; accountId?: string | null }, detail: Record<string, unknown> = {}) {
    await this.db.run('INSERT INTO mail_audit (actor_id, action, mailbox_id, account_id, detail) VALUES (?,?,?,?,?::jsonb)', actor, action, ids.mailboxId ?? null, ids.accountId ?? null, JSON.stringify(detail));
  }

  // ------------------------------------------------------------ accounts
  async accounts(): Promise<Account[]> { return (await this.db.all('SELECT * FROM mail_accounts ORDER BY login')).map(acc); }
  async account(id: string): Promise<Account | null> { const r = await this.db.get('SELECT * FROM mail_accounts WHERE id = ?', id); return r ? acc(r) : null; }
  /** Decrypted login for the sync worker / sender. Never leaves the server. */
  async credentials(id: string): Promise<{ account: Account; pass: string; servers: ReturnType<typeof serversFor> } | null> {
    const r = await this.db.get('SELECT * FROM mail_accounts WHERE id = ?', id); if (!r || !r.secret_enc) return null;
    let pass: string; try { pass = unseal(this.key, r.secret_enc); } catch { return null; }
    const a = acc(r); return { account: a, pass, servers: serversFor(a.provider, a.servers) };
  }
  async saveAccount(by: string, b: Record<string, unknown>, id?: string): Promise<Account> {
    const cur = id ? await this.account(id) : null; if (id && !cur) throw new MailError('Unknown account', 404, 'not_found');
    const login = b.login !== undefined ? clip(b.login, 160).toLowerCase() : cur?.login ?? '';
    if (!isEmail(login)) throw new MailError('Login must be the full email address', 400, 'login');
    const provider = (b.provider !== undefined ? String(b.provider) : cur?.provider ?? 'zoho_in') as MailProvider;
    if (!MAIL_PROVIDERS.includes(provider)) throw new MailError('Choose Zoho Mail (India) or Google', 400, 'provider');
    let servers: Record<string, unknown> = cur?.servers ?? {};
    if (provider === 'custom' && b.servers && typeof b.servers === 'object') {
      const s = b.servers as Record<string, unknown>, out: Record<string, unknown> = {};
      for (const k of ['imapHost', 'smtpHost']) { const v = clip(s[k], 253); if (v && !HOST_RE.test(v)) throw new MailError(`${k} must be a host name`, 400, k); if (v) out[k] = v; }
      for (const k of ['imapPort', 'smtpPort']) { if (s[k] === undefined || s[k] === '') continue; const n = Number(s[k]); if (!Number.isInteger(n) || n < 1 || n > 65535) throw new MailError(`${k} must be a port number`, 400, k); out[k] = n; }
      if (s.smtpSecurity !== undefined) { if (!['ssl', 'starttls'].includes(String(s.smtpSecurity))) throw new MailError('SMTP security: ssl or starttls', 400, 'smtpSecurity'); out.smtpSecurity = String(s.smtpSecurity); }
      servers = out;
    }
    if (provider !== 'custom') servers = {};
    const enabled = typeof b.enabled === 'boolean' ? b.enabled : cur?.enabled ?? true;
    const pw = typeof b.password === 'string' ? b.password.replace(/\s+/g, provider === 'google' ? '' : ' ').trim() : '';
    if (pw && (pw.length < 6 || pw.length > 300 || CTRL.test(pw))) throw new MailError('The app password looks incomplete', 400, 'password');
    if (!cur && !pw) throw new MailError('Enter the app password for this mailbox', 400, 'password');
    const dup = await this.db.get('SELECT id FROM mail_accounts WHERE login = ? AND id <> ?', login, cur?.id ?? '');
    if (dup) throw new MailError('That login is already added', 409, 'duplicate');
    const nid = cur?.id ?? randomUUID();
    if (cur) {
      // A changed login or host resets the sync position (a different mailbox).
      const reset = login !== cur.login || provider !== cur.provider || JSON.stringify(servers) !== JSON.stringify(cur.servers);
      await this.db.run(`UPDATE mail_accounts SET login = ?, provider = ?, servers = ?::jsonb, enabled = ?, ${pw ? 'secret_enc = ?, secret_set_at = now(),' : ''} ${reset ? "sync_state = '{}'::jsonb, last_error = NULL," : ''} updated_at = now() WHERE id = ?`,
        ...[login, provider, JSON.stringify(servers), enabled, ...(pw ? [seal(this.key, pw)] : []), nid]);
    } else {
      await this.db.run('INSERT INTO mail_accounts (id, login, provider, servers, enabled, secret_enc, secret_set_at, created_by) VALUES (?,?,?,?::jsonb,?,?,now(),?)',
        nid, login, provider, JSON.stringify(servers), enabled, seal(this.key, pw), by);
    }
    await this.audit(by, cur ? 'ACCOUNT_UPDATED' : 'ACCOUNT_CREATED', { accountId: nid }, { login, provider, enabled, passwordChanged: !!pw });
    return (await this.account(nid))!;
  }
  async deleteAccount(by: string, id: string) {
    const a = await this.account(id); if (!a) throw new MailError('Unknown account', 404, 'not_found');
    await this.db.run('UPDATE mailboxes SET account_id = NULL WHERE account_id = ?', id);
    await this.db.run('DELETE FROM mail_ops WHERE account_id = ?', id);
    await this.db.run('DELETE FROM mail_accounts WHERE id = ?', id);
    await this.audit(by, 'ACCOUNT_REMOVED', { accountId: id }, { login: a.login });
  }
  async setSyncState(id: string, patch: { state?: Account['syncState']; ok?: boolean; error?: string | null }) {
    await this.db.run(`UPDATE mail_accounts SET ${patch.state ? 'sync_state = ?::jsonb,' : ''} last_sync_at = now(), ${patch.ok ? 'last_ok_at = now(),' : ''} last_error = ? WHERE id = ?`,
      ...[...(patch.state ? [JSON.stringify(patch.state)] : []), patch.error ? String(patch.error).slice(0, 300) : null, id]);
  }
  /** Admin view: never includes the password. */
  accountView(a: Account) {
    const p = serversFor(a.provider, a.servers);
    return { id: a.id, login: a.login, provider: a.provider, providerLabel: a.provider === 'custom' ? 'Custom server' : presetOf(a.provider).label, servers: { imapHost: p.imapHost, imapPort: p.imapPort, smtpHost: p.smtpHost, smtpPort: p.smtpPort, smtpSecurity: p.smtpSecure ? 'ssl' : 'starttls' },
      enabled: a.enabled, passwordSaved: a.hasPassword, lastSyncAt: a.lastSyncAt, lastOkAt: a.lastOkAt, lastError: a.lastError };
  }

  // ------------------------------------------------------------ mailboxes
  async mailboxes(): Promise<Mailbox[]> { return (await this.db.all('SELECT * FROM mailboxes ORDER BY sort, address')).map(box); }
  async mailbox(id: string): Promise<Mailbox | null> { const r = await this.db.get('SELECT * FROM mailboxes WHERE id = ?', id); return r ? box(r) : null; }
  async byAddress(address: string): Promise<Mailbox | null> { const r = await this.db.get('SELECT * FROM mailboxes WHERE address = ?', address.toLowerCase()); return r ? box(r) : null; }
  async saveMailbox(by: string, b: Record<string, unknown>, users: (id: string) => User | undefined, domain: string, id?: string): Promise<Mailbox> {
    const cur = id ? await this.mailbox(id) : null; if (id && !cur) throw new MailError('Unknown mailbox', 404, 'not_found');
    let address = b.address !== undefined ? clip(b.address, 160).toLowerCase() : cur?.address ?? '';
    if (address && !address.includes('@')) address = `${address}@${domain}`;
    if (!isEmail(address)) throw new MailError('Enter the mailbox address, for example support@' + domain, 400, 'address');
    const kind = (b.kind !== undefined ? String(b.kind) : cur?.kind ?? 'SHARED') as Mailbox['kind'];
    if (!['PERSONAL', 'SHARED'].includes(kind)) throw new MailError('Kind must be PERSONAL or SHARED', 400, 'kind');
    const displayName = clip(b.displayName ?? cur?.displayName ?? '', 80).replace(/[<>"\r\n]/g, '') || address.split('@')[0]!;
    let ownerUserId = b.ownerUserId !== undefined ? (b.ownerUserId ? String(b.ownerUserId) : null) : cur?.ownerUserId ?? null;
    if (kind === 'PERSONAL') {
      const o = ownerUserId ? users(ownerUserId) : undefined;
      if (!o || !o.active || o.role === 'SUPPLIER') throw new MailError('Choose the staff member who owns this mailbox', 400, 'owner');
    } else ownerUserId = null;
    const audience = (b.audience !== undefined ? String(b.audience) : cur?.audience ?? 'INDIA') as Mailbox['audience'];
    if (!['INDIA', 'CHINA'].includes(audience)) throw new MailError('Audience must be INDIA or CHINA', 400, 'audience');
    const okRoles = allowedRoles(audience);
    const roles = kind === 'SHARED' ? (Array.isArray(b.roles) ? b.roles.map(String) : cur?.roles ?? (audience === 'INDIA' ? INDIA_DEFAULT_ROLES : CHINA_DEFAULT_ROLES)) : [];
    const badRole = roles.find((r) => !okRoles.includes(r as Role));
    if (badRole) throw new MailError(audience === 'INDIA' ? `${badRole} cannot be given an India mailbox (customer mail never goes to China)` : `${badRole} cannot be given a China mailbox`, 400, 'roles');
    const memberIds = kind === 'SHARED' ? [...new Set(Array.isArray(b.memberIds) ? b.memberIds.map(String) : cur?.memberIds ?? [])] : [];
    for (const m of memberIds) { const u = users(m); if (!u || !okRoles.includes(u.role as Role)) throw new MailError(`${u?.name ?? 'That user'} cannot be a member of this mailbox`, 400, 'members'); }
    const accountId = b.accountId !== undefined ? (b.accountId ? String(b.accountId) : null) : cur?.accountId ?? null;
    if (accountId && !(await this.account(accountId))) throw new MailError('Unknown mail login', 400, 'account');
    const catchAll = kind === 'SHARED' && audience === 'INDIA' && (typeof b.catchAll === 'boolean' ? b.catchAll : cur?.catchAll ?? false);
    const enabled = typeof b.enabled === 'boolean' ? b.enabled : cur?.enabled ?? true;
    const sort = Number.isInteger(Number(b.sort)) ? Number(b.sort) : cur?.sort ?? (kind === 'SHARED' ? 10 : 100);
    if ((await this.db.get('SELECT 1 x FROM mailboxes WHERE address = ? AND id <> ?', address, cur?.id ?? ''))) throw new MailError('That address already has a mailbox', 409, 'duplicate');
    if (kind === 'PERSONAL' && enabled && (await this.db.get("SELECT 1 x FROM mailboxes WHERE kind = 'PERSONAL' AND enabled AND owner_user_id = ? AND id <> ?", ownerUserId, cur?.id ?? '')))
      throw new MailError('That person already has a personal mailbox', 409, 'duplicate_owner');
    const nid = cur?.id ?? randomUUID();
    await this.db.tx(async (t) => {
      if (catchAll) await t.run('UPDATE mailboxes SET catch_all = false WHERE id <> ?', nid);
      if (cur) await t.run(`UPDATE mailboxes SET address = ?, display_name = ?, kind = ?, owner_user_id = ?, audience = ?, roles = ?, member_ids = ?, account_id = ?, catch_all = ?, enabled = ?, sort = ?, updated_at = now() WHERE id = ?`,
        address, displayName, kind, ownerUserId, audience, roles, memberIds, accountId, catchAll, enabled, sort, nid);
      else await t.run(`INSERT INTO mailboxes (id, address, display_name, kind, owner_user_id, audience, roles, member_ids, account_id, catch_all, enabled, sort, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        nid, address, displayName, kind, ownerUserId, audience, roles, memberIds, accountId, catchAll, enabled, sort, by);
    });
    // Re-assigning a personal mailbox or changing who can read a shared one is audited.
    const detail: Record<string, unknown> = { address, kind, audience, enabled };
    if (cur && cur.ownerUserId !== ownerUserId) detail.ownerChanged = { from: cur.ownerUserId, to: ownerUserId };
    if (cur && (JSON.stringify(cur.roles) !== JSON.stringify(roles) || JSON.stringify(cur.memberIds) !== JSON.stringify(memberIds))) detail.accessChanged = { roles, memberIds };
    await this.audit(by, cur ? 'MAILBOX_UPDATED' : 'MAILBOX_CREATED', { mailboxId: nid, accountId }, detail);
    return (await this.mailbox(nid))!;
  }
  async deleteMailbox(by: string, id: string) {
    const m = await this.mailbox(id); if (!m) throw new MailError('Unknown mailbox', 404, 'not_found');
    const n = (await this.db.get<{ c: number }>('SELECT COUNT(*)::int c FROM mail_messages WHERE mailbox_id = ?', id))!.c;
    await this.db.run('DELETE FROM mailboxes WHERE id = ?', id); // cached copies only; the mail itself stays at the mail host
    await this.audit(by, 'MAILBOX_REMOVED', { mailboxId: id }, { address: m.address, cachedMessages: n });
  }
  /** Mailboxes this user can open. */
  async visible(u: User): Promise<Mailbox[]> { return (await this.mailboxes()).filter((m) => canUseMailbox(u, m)); }
  /** User ids that can open the mailbox (for alerts). */
  usersOf(m: Mailbox, all: User[]): string[] { return all.filter((u) => u.active && canUseMailbox(u, m)).map((u) => u.id); }

  // ------------------------------------------------------------ signatures
  async signature(userId: string) { return (await this.db.get<{ html: string }>('SELECT html FROM mail_signatures WHERE user_id = ?', userId))?.html ?? ''; }
  async setSignature(userId: string, html: string) {
    await this.db.run('INSERT INTO mail_signatures (user_id, html, updated_at) VALUES (?,?,now()) ON CONFLICT (user_id) DO UPDATE SET html = EXCLUDED.html, updated_at = now()', userId, html);
  }

  // ------------------------------------------------------------ messages (reads)
  async unread(mailboxIds: string[]): Promise<Record<string, number>> {
    if (!mailboxIds.length) return {};
    const rows = await this.db.all("SELECT mailbox_id, COUNT(*)::int c FROM mail_messages WHERE mailbox_id = ANY(?) AND folder = 'INBOX' AND NOT seen GROUP BY mailbox_id", mailboxIds);
    const out: Record<string, number> = Object.fromEntries(mailboxIds.map((i) => [i, 0]));
    for (const r of rows) out[r.mailbox_id] = r.c;
    return out;
  }
  async folderCounts(mailboxId: string) {
    const rows = await this.db.all('SELECT folder, COUNT(*)::int n, COUNT(*) FILTER (WHERE NOT seen)::int u FROM mail_messages WHERE mailbox_id = ? GROUP BY folder', mailboxId);
    const out: Record<string, { total: number; unread: number }> = Object.fromEntries(FOLDERS.map((f) => [f, { total: 0, unread: 0 }]));
    for (const r of rows) out[r.folder] = { total: r.n, unread: r.u };
    const st = await this.db.get<{ c: number }>("SELECT COUNT(DISTINCT thread_id)::int c FROM mail_messages WHERE mailbox_id = ? AND starred AND folder NOT IN ('TRASH','SPAM')", mailboxId);
    out.STARRED = { total: st?.c ?? 0, unread: 0 };
    return out;
  }
  async threads(mailboxId: string, folder: LocalFolder | 'STARRED', q: string, offset: number, limit = 50) {
    const where = ['mailbox_id = ?']; const p: unknown[] = [mailboxId];
    if (folder === 'STARRED') where.push("starred AND folder NOT IN ('TRASH','SPAM')"); else { where.push('folder = ?'); p.push(folder); }
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push('(subject ILIKE ? OR from_email ILIKE ? OR COALESCE(from_name, \'\') ILIKE ? OR to_list::text ILIKE ? OR text_body ILIKE ?)'); p.push(like, like, like, like, like);
    }
    const rows = await this.db.all(`SELECT thread_id, MAX(sent_at) last_at, COUNT(*)::int n, BOOL_OR(NOT seen) unread, BOOL_OR(starred) starred,
        (ARRAY_AGG(subject ORDER BY sent_at DESC))[1] subject, (ARRAY_AGG(snippet ORDER BY sent_at DESC))[1] snippet,
        (ARRAY_AGG(COALESCE(from_name, from_email) ORDER BY sent_at DESC))[1] from_label, (ARRAY_AGG(from_email ORDER BY sent_at DESC))[1] from_email,
        (ARRAY_AGG(to_list ORDER BY sent_at DESC))[1] to_list, BOOL_OR(jsonb_array_length(attachments) > 0) has_att,
        (ARRAY_AGG(status ORDER BY sent_at DESC))[1] status, MAX(spam_score) spam_score,
        (ARRAY_AGG(lead_id ORDER BY sent_at DESC) FILTER (WHERE lead_id IS NOT NULL))[1] lead_id,
        (ARRAY_AGG(customer_id ORDER BY sent_at DESC) FILTER (WHERE customer_id IS NOT NULL))[1] customer_id
      FROM mail_messages WHERE ${where.join(' AND ')} GROUP BY thread_id ORDER BY MAX(sent_at) DESC LIMIT ? OFFSET ?`, ...p, limit + 1, offset);
    return { rows: rows.slice(0, limit), more: rows.length > limit };
  }
  async threadMessages(mailboxId: string, threadId: string) {
    return this.db.all('SELECT * FROM mail_messages WHERE mailbox_id = ? AND thread_id = ? ORDER BY sent_at, created_at', mailboxId, threadId);
  }
  async message(id: string) { return this.db.get('SELECT * FROM mail_messages WHERE id = ?', id); }
  async enqueue(accountId: string | null, messageId: string, op: string) {
    if (!accountId) return;
    await this.db.run('INSERT INTO mail_ops (account_id, message_id, op) VALUES (?,?,?)', accountId, messageId, op);
  }
}

/** Shapes a message row for a viewer: China never gets customer links, India office never gets supplier links. */
export function messageView(r: any, viewer: { role: string }, attUrl: (msgId: string, attId: string) => string) {
  const china = isChina(viewer.role), seesSupplier = fullView(viewer.role as Role) || china;
  return {
    id: r.id, threadId: r.thread_id, folder: r.folder, messageId: r.message_id, from: { email: r.from_email, name: r.from_name },
    to: r.to_list ?? [], cc: r.cc_list ?? [], bcc: r.bcc_list ?? [], subject: r.subject, snippet: r.snippet, text: r.text_body, html: r.html_body ?? null,
    remoteImages: !!r.remote_images, date: r.sent_at, seen: !!r.seen, starred: !!r.starred, spam: r.folder === 'SPAM' || (r.spam_score != null && r.spam_score >= 5), spamScore: r.spam_score ?? null,
    status: r.status ?? null, error: r.error ?? null,
    attachments: (r.attachments ?? []).filter((a: any) => !a.inline).map((a: any) => ({ id: a.id, name: a.name, mime: a.mime, size: a.size, url: attUrl(r.id, a.id) })),
    leadId: china ? null : r.lead_id ?? null, customerId: china ? null : r.customer_id ?? null, supplierId: seesSupplier ? r.supplier_id ?? null : null,
  };
}
