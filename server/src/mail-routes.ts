/** HTTP routes for the in-app mailbox (staff only; mounted inside the staff auth plugin). */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { User } from './users.js';
import type { Staged, UploadStore } from './uploads.js';
import { readFileSync } from 'node:fs';
import { MailError, canUseMailbox, messageView, allowedRoles, INDIA_DEFAULT_ROLES, type Mailbox } from './mail.js';
import { MailService } from './mail-service.js';
import { PRESETS, FOLDERS, type LocalFolder } from './mail-providers.js';
import { sanitizeComposerHtml, snippetOf, htmlToText, parseAddressList } from './mail-sanitize.js';

export interface MailRouteDeps {
  mail: MailService; uploads: UploadStore;
  settings: () => { enabled: boolean; domain: string; fromName: string; pollSeconds: number; initialDays: number; notifyMailbox: string | null };
  /** Turns Mail on (integration mail_server) after a successful login test when a mailbox is already connected. */
  enableMail?: (by: string) => Promise<void>;
  users: () => User[]; userById: (id: string) => User | undefined;
  readMultipart: (req: FastifyRequest, maxFiles: number) => Promise<{ fields: Record<string, string>; files: Staged[]; err: { status: number; error: string; code: string } | null }>;
  leadRef: (leadId: string) => Promise<string | null>;
  customerName: (id: string) => Promise<string | null>;
}

const fileKey = (id: string) => `ml_${id.replace(/-/g, '')}`.slice(0, 64);
const SAFE_INLINE = /^image\/(png|jpeg|gif|webp)$/;
const nf = () => new MailError('Not found', 404, 'not_found');

export function registerMail(api: FastifyInstance, d: MailRouteDeps) {
  const st = d.mail.store;
  const sa = (req: any): string => { if (req.user?.role !== 'SUPER_ADMIN') throw new MailError('Only the super admin can manage mailboxes', 403, 'forbidden'); return req.user.id; };
  const boxFor = async (u: User, id: string): Promise<Mailbox> => { const m = await st.mailbox(String(id ?? '')); if (!canUseMailbox(u, m)) throw nf(); return m!; };
  const msgFor = async (u: User, id: string) => { const r = await st.message(String(id)); if (!r) throw nf(); const m = await boxFor(u, r.mailbox_id); return { r, m }; };
  const attUrl = (mid: string, aid: string) => `/api/mail/messages/${mid}/attachments/${aid}`;
  const folderOf = (v: unknown): LocalFolder | 'STARRED' => { const f = String(v ?? 'INBOX').toUpperCase(); if (f === 'STARRED' || (FOLDERS as string[]).includes(f)) return f as LocalFolder | 'STARRED'; throw new MailError('Unknown folder', 400, 'folder'); };
  const userName = (id: string | null) => (id ? d.userById(id)?.name ?? null : null);

  // ---------------------------------------------------------------- reading
  api.get('/api/mail/status', async (req) => {
    const u = req.user!; const s = d.settings(); const boxes = s.enabled ? await st.visible(u) : [];
    const unread = await st.unread(boxes.map((b) => b.id));
    return { data: { enabled: s.enabled, configured: s.enabled && boxes.some((b) => !!b.accountId), unread: Object.values(unread).reduce((a, b) => a + b, 0), isSuperAdmin: u.role === 'SUPER_ADMIN' } };
  });
  api.get('/api/mail/mailboxes', async (req) => {
    const u = req.user!; const s = d.settings();
    if (!s.enabled) return { data: [], enabled: false };
    const boxes = await st.visible(u); const unread = await st.unread(boxes.map((b) => b.id));
    const accounts = new Map((await st.accounts()).map((a) => [a.id, a]));
    return { enabled: true, data: boxes.map((b) => ({ id: b.id, address: b.address, displayName: b.displayName, kind: b.kind, audience: b.audience, unread: unread[b.id] ?? 0,
      connected: !!(b.accountId && accounts.get(b.accountId)?.hasPassword && accounts.get(b.accountId)?.enabled), lastSyncAt: b.accountId ? accounts.get(b.accountId)?.lastOkAt ?? null : null,
      syncError: b.accountId ? (accounts.get(b.accountId)?.lastError ? 'The last check for new mail failed' : null) : null })) };
  });
  api.get<{ Params: { id: string } }>('/api/mail/mailboxes/:id/folders', async (req) => ({ data: await st.folderCounts((await boxFor(req.user!, req.params.id)).id) }));
  api.get<{ Querystring: { mailbox?: string; folder?: string; q?: string; offset?: string } }>('/api/mail/threads', async (req) => {
    const u = req.user!, m = await boxFor(u, String(req.query.mailbox ?? ''));
    const q = String(req.query.q ?? '').trim().slice(0, 100), off = Math.max(0, Math.min(10_000, Number(req.query.offset) || 0));
    const { rows, more } = await st.threads(m.id, folderOf(req.query.folder), q, off);
    const china = u.role.startsWith('CHINA');
    return { more, data: rows.map((r: any) => ({ threadId: r.thread_id, subject: r.subject || '(no subject)', snippet: r.snippet, from: r.from_label, fromEmail: r.from_email, to: r.to_list ?? [],
      date: r.last_at, count: r.n, unread: !!r.unread, starred: !!r.starred, hasAttachments: !!r.has_att, status: r.status ?? null, spam: r.spam_score != null && r.spam_score >= 5,
      leadId: china ? null : r.lead_id ?? null, customerId: china ? null : r.customer_id ?? null })) };
  });
  api.get<{ Params: { id: string }; Querystring: { mailbox?: string } }>('/api/mail/threads/:id', async (req) => {
    const u = req.user!, m = await boxFor(u, String(req.query.mailbox ?? ''));
    const rows = await st.threadMessages(m.id, req.params.id); if (!rows.length) throw nf();
    const msgs = rows.map((r: any) => messageView(r, u, attUrl));
    const last = [...msgs].reverse().find((x) => x.leadId || x.customerId);
    const link = last ? { leadId: last.leadId, leadRef: last.leadId ? await d.leadRef(last.leadId) : null, customerId: last.customerId, customerName: last.customerId ? await d.customerName(last.customerId) : null } : null;
    return { data: { threadId: req.params.id, mailbox: { id: m.id, address: m.address }, subject: rows.at(-1).subject || '(no subject)', messages: msgs, link } };
  });
  api.get<{ Params: { id: string; att: string } }>('/api/mail/messages/:id/attachments/:att', async (req, reply) => {
    const { r } = await msgFor(req.user!, req.params.id);
    const meta = (r.attachments ?? []).find((a: any) => a.id === req.params.att); if (!meta) throw nf();
    const f = d.uploads.file(fileKey(r.id), meta.id); if (!f) throw nf();
    const inline = SAFE_INLINE.test(meta.mime);
    reply.header('content-type', inline ? meta.mime : 'application/octet-stream').header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox").header('cache-control', 'private, max-age=300')
      .header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(meta.name)}`);
    return reply.send(readFileSync(f.path));
  });

  // ---------------------------------------------------------------- actions (write back to the mail host on the next pass)
  type Act = { action?: string; folder?: string; value?: boolean };
  const act = async (u: User, rows: any[], b: Act) => {
    const a = String(b.action ?? '');
    for (const r of rows) {
      if (a === 'read' || a === 'unread') { const v = a === 'read'; if (!!r.seen !== v) { await st.db.run('UPDATE mail_messages SET seen = ?, updated_at = now() WHERE id = ?', v, r.id); await st.enqueue(r.account_id, r.id, v ? 'seen' : 'unseen'); } }
      else if (a === 'star' || a === 'unstar') { const v = a === 'star'; if (!!r.starred !== v) { await st.db.run('UPDATE mail_messages SET starred = ?, updated_at = now() WHERE id = ?', v, r.id); await st.enqueue(r.account_id, r.id, v ? 'star' : 'unstar'); } }
      else if (a === 'move') {
        const to = folderOf(b.folder); if (to === 'STARRED' || to === 'DRAFTS' || to === 'SENT') throw new MailError('Cannot move there', 400, 'folder');
        if (r.folder === 'DRAFTS') { if (to === 'TRASH') { await st.db.run('DELETE FROM mail_messages WHERE id = ?', r.id); } continue; }
        if (r.folder === to) continue;
        await st.db.run('UPDATE mail_messages SET folder = ?, updated_at = now() WHERE id = ?', to, r.id); await st.enqueue(r.account_id, r.id, `move:${to}`);
      } else if (a === 'delete') {
        if (r.folder !== 'TRASH' && r.folder !== 'SPAM' && r.folder !== 'DRAFTS') throw new MailError('Move it to Trash first', 400, 'not_trash');
        if (r.imap_uid && r.account_id) await st.enqueue(r.account_id, r.id, 'delete');
        else await st.db.run('DELETE FROM mail_messages WHERE id = ?', r.id);
      } else throw new MailError('Unknown action', 400, 'action');
    }
    void u;
  };
  api.post<{ Params: { id: string }; Querystring: { mailbox?: string }; Body: Act }>('/api/mail/threads/:id/action', async (req) => {
    const u = req.user!, m = await boxFor(u, String(req.query.mailbox ?? ''));
    let rows = await st.threadMessages(m.id, req.params.id); if (!rows.length) throw nf();
    const scope = String((req.body as any)?.scope ?? '');
    if (req.body?.action === 'move' || req.body?.action === 'delete') { if (scope) rows = rows.filter((r: any) => r.folder === scope.toUpperCase()); }
    await act(u, rows, req.body ?? {});
    return { data: { ok: true } };
  });
  api.post<{ Params: { id: string }; Body: Act }>('/api/mail/messages/:id/action', async (req) => { const { r } = await msgFor(req.user!, req.params.id); await act(req.user!, [r], req.body ?? {}); return { data: { ok: true } }; });
  api.post<{ Body: { mailbox?: string } }>('/api/mail/sync', async (req) => {
    const u = req.user!, m = await boxFor(u, String(req.body?.mailbox ?? ''));
    if (!m.accountId) return { data: { accounts: 0, fetched: 0 } };
    return { data: await d.mail.tick([m.accountId]) };
  });

  // ---------------------------------------------------------------- compose
  api.get('/api/mail/signature', async (req) => ({ data: { html: await st.signature(req.user!.id) } }));
  api.put<{ Body: { html?: string } }>('/api/mail/signature', async (req) => { const h = sanitizeComposerHtml(String(req.body?.html ?? '').slice(0, 20_000)); await st.setSignature(req.user!.id, h); return { data: { html: h } }; });
  /** Drafts live in the app only (not synced to the host's Drafts folder). */
  api.put<{ Body: { id?: string; mailbox?: string; to?: string; cc?: string; bcc?: string; subject?: string; html?: string; replyToId?: string } }>('/api/mail/drafts', async (req) => {
    const u = req.user!, b = req.body ?? {}, m = await boxFor(u, String(b.mailbox ?? ''));
    const html = sanitizeComposerHtml(String(b.html ?? '').slice(0, 500_000)), text = htmlToText(html);
    const subject = String(b.subject ?? '').replace(/[\r\n]+/g, ' ').slice(0, 300);
    const lists = [parseAddressList(b.to ?? ''), parseAddressList(b.cc ?? ''), parseAddressList(b.bcc ?? '')].map((x) => JSON.stringify(x));
    let parent: any = null; if (b.replyToId) { parent = await st.message(b.replyToId); if (!parent || parent.mailbox_id !== m.id) parent = null; }
    if (b.id) {
      const n = await st.db.run("UPDATE mail_messages SET to_list = ?::jsonb, cc_list = ?::jsonb, bcc_list = ?::jsonb, subject = ?, html_body = ?, text_body = ?, snippet = ?, updated_at = now(), sent_at = now() WHERE id = ? AND mailbox_id = ? AND folder = 'DRAFTS' AND created_by = ?",
        ...lists, subject, html, text, snippetOf(text), b.id, m.id, u.id);
      if (!n) throw nf(); return { data: { id: b.id } };
    }
    const { randomUUID } = await import('node:crypto'); const id = randomUUID();
    await st.db.run(`INSERT INTO mail_messages (id, mailbox_id, folder, thread_id, in_reply_to, refs, from_email, from_name, to_list, cc_list, bcc_list, subject, html_body, text_body, snippet, seen, status, created_by)
      VALUES (?,?,'DRAFTS',?,?,?,?,?,?::jsonb,?::jsonb,?::jsonb,?,?,?,?,true,'DRAFT',?)`, id, m.id, parent?.thread_id ?? randomUUID(), parent?.message_id ?? null, parent ? [...(parent.refs ?? []), parent.message_id].filter(Boolean) : [], m.address, u.name, ...lists, subject, html, text, snippetOf(text), u.id);
    return { data: { id } };
  });
  api.post('/api/mail/send', async (req, reply) => {
    const u = req.user!; let b: Record<string, string> = {}; let files: Staged[] = [];
    if (req.isMultipart()) { const mp = await d.readMultipart(req, 10); if (mp.err) return reply.code(mp.err.status).send({ error: mp.err.error, code: mp.err.code }); b = mp.fields; files = mp.files; }
    else b = Object.fromEntries(Object.entries((req.body ?? {}) as Record<string, unknown>).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
    try {
      const m = await boxFor(u, b.mailbox ?? '');
      let fwd: { messageId: string; attIds: string[] } | null = null;
      if (b.forwardFrom) { try { const x = JSON.parse(b.forwardFrom); fwd = { messageId: String(x.messageId), attIds: (Array.isArray(x.attIds) ? x.attIds : []).map(String).slice(0, 20) }; } catch { throw new MailError('Bad forward data', 400, 'forward'); } }
      const out = await d.mail.send(u, m, { to: b.to ?? '', cc: b.cc, bcc: b.bcc, subject: b.subject ?? '', html: b.html ?? '', replyToId: b.replyToId || null, draftId: b.draftId || null,
        files: files.map((f) => ({ name: f.name, mime: f.mime, data: readFileSync(f.path) })), forwardFrom: fwd });
      return { data: out };
    } finally { d.uploads.discard(files); }
  });

  // ---------------------------------------------------------------- super admin: logins + mailboxes
  api.get('/api/mail/admin', async (req) => {
    sa(req);
    const users = d.users().filter((x) => x.active && x.role !== 'SUPPLIER');
    const audit = await st.db.all('SELECT actor_id, action, mailbox_id, account_id, detail, at FROM mail_audit ORDER BY id DESC LIMIT 30');
    return { data: {
      presets: Object.values(PRESETS).map((p) => ({ id: p.id, label: p.label, imap: `${p.imapHost}:${p.imapPort} SSL`, smtp: `${p.smtpHost}:${p.smtpPort} SSL`, help: p.appPasswordHelp })),
      accounts: (await st.accounts()).map((a) => st.accountView(a)),
      mailboxes: (await st.mailboxes()).map((b) => ({ ...b, ownerName: userName(b.ownerUserId), memberNames: b.memberIds.map(userName) })),
      staff: users.map((x) => ({ id: x.id, name: x.name, email: x.email, role: x.role })),
      roleOptions: { INDIA: allowedRoles('INDIA'), CHINA: allowedRoles('CHINA') },
      enabled: d.settings().enabled,
      domain: d.settings().domain, fromName: d.settings().fromName, pollSeconds: d.settings().pollSeconds, initialDays: d.settings().initialDays,
      notifyMailbox: d.settings().notifyMailbox, defaultSender: (await d.mail.systemMailbox())?.address ?? null,
      audit: audit.map((x: any) => ({ action: x.action, by: userName(x.actor_id), at: x.at, mailboxId: x.mailbox_id, accountId: x.account_id, detail: x.detail })),
    } };
  });
  api.post<{ Body: Record<string, unknown> }>('/api/mail/admin/accounts', async (req, reply) => reply.code(201).send({ data: st.accountView(await st.saveAccount(sa(req), req.body ?? {})) }));
  api.put<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/mail/admin/accounts/:id', async (req) => ({ data: st.accountView(await st.saveAccount(sa(req), req.body ?? {}, req.params.id)) }));
  api.delete<{ Params: { id: string }; Querystring: { confirm?: string } }>('/api/mail/admin/accounts/:id', async (req) => {
    const by = sa(req); if (req.query.confirm !== '1') throw new MailError('Please confirm: this removes the saved login (mail at the host is not touched)', 400, 'confirm');
    await st.deleteAccount(by, req.params.id); return { data: { ok: true } };
  });
  api.post<{ Params: { id: string } }>('/api/mail/admin/accounts/:id/test', async (req) => {
    const by = sa(req); const r = await d.mail.testAccount(req.params.id); await st.audit(by, 'ACCOUNT_TESTED', { accountId: req.params.id }, { ok: r.ok });
    // A successful Test used to leave Mail switched off if the Integrations toggle was never flipped, so the inbox stayed empty.
    let mailEnabled = d.settings().enabled;
    if (r.ok && !mailEnabled && d.enableMail) {
      const linked = (await st.mailboxes()).some((b) => b.accountId === req.params.id && b.enabled);
      if (linked) { await d.enableMail(by); mailEnabled = true; await d.mail.tick([req.params.id]).catch(() => undefined); }
    }
    return { data: { ...r, mailEnabled } };
  });
  api.post<{ Body: Record<string, unknown> }>('/api/mail/admin/mailboxes', async (req, reply) => reply.code(201).send({ data: await st.saveMailbox(sa(req), req.body ?? {}, d.userById, d.settings().domain) }));
  api.put<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/mail/admin/mailboxes/:id', async (req) => ({ data: await st.saveMailbox(sa(req), req.body ?? {}, d.userById, d.settings().domain, req.params.id) }));
  api.delete<{ Params: { id: string }; Querystring: { confirm?: string } }>('/api/mail/admin/mailboxes/:id', async (req) => {
    const by = sa(req); if (req.query.confirm !== '1') throw new MailError('Please confirm: this removes the mailbox from Source Easy (the mail itself stays at the mail host)', 400, 'confirm');
    await st.deleteMailbox(by, req.params.id); return { data: { ok: true } };
  });
  /** Creates support@ (catch-all), sourcing@ and sales@ (India audience) when missing. */
  api.post<{ Body: { accountId?: string } }>('/api/mail/admin/mailboxes/standard', async (req) => {
    const by = sa(req), dom = d.settings().domain, made: string[] = [];
    for (const [local, name, catchAll] of [['support', 'Customer support', true], ['sourcing', 'Sourcing', false], ['sales', 'Sales', false]] as const) {
      if (await st.byAddress(`${local}@${dom}`)) continue;
      await st.saveMailbox(by, { address: `${local}@${dom}`, displayName: name, kind: 'SHARED', audience: 'INDIA', roles: INDIA_DEFAULT_ROLES, catchAll, accountId: req.body?.accountId ?? null }, d.userById, dom);
      made.push(`${local}@${dom}`);
    }
    return { data: { created: made } };
  });
}
