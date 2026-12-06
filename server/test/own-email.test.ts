import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { setup, PW, form } from './portal-helpers.js';
import { canUseMailbox, type Mailbox } from '../src/mail.js';
import { mapFolders, PRESETS, serversFor } from '../src/mail-providers.js';
import { sanitizeEmailHtml, normSubject, parseAddressList } from '../src/mail-sanitize.js';
import type { ImapFactory, MailSmtpFactory, ImapLike } from '../src/mail-providers.js';

const ZPASS = 'zoho-app-pass-SECRET1', GPASS = 'abcdefghijklmnop';

/** In-memory mail host (one per login) behind the IMAP seam. */
class Host {
  folders = new Map<string, { validity: number; next: number; msgs: Map<number, { raw: Buffer; flags: Set<string> }> }>();
  moves: { uid: number; from: string; to: string }[] = []; appends: { path: string; raw: string }[] = []; deletes: number[] = [];
  constructor(public pass: string, public layout: { path: string; specialUse?: string }[]) { for (const f of layout) this.folders.set(f.path, { validity: 7, next: 1, msgs: new Map() }); }
  put(path: string, raw: string, flags: string[] = []) { const f = this.folders.get(path)!; const uid = f.next++; f.msgs.set(uid, { raw: Buffer.from(raw), flags: new Set(flags) }); return uid; }
}
function fakeImap(hosts: Record<string, Host>): ImapFactory {
  return (o) => {
    const h = hosts[o.user]; let open = 'INBOX';
    const c: ImapLike = {
      async connect() { if (!h || h.pass !== o.pass) throw new Error(`AUTHENTICATIONFAILED Invalid credentials for ${o.user} password=${o.pass}`); },
      async logout() {},
      async list() { return h.layout; },
      async mailboxOpen(p) { open = p; const f = h.folders.get(p); if (!f) throw new Error('no folder'); return { uidValidity: BigInt(f.validity), uidNext: f.next }; },
      async search(q: any) {
        const f = h.folders.get(open)!; const all = [...f.msgs.keys()];
        if (q.header) { const want = q.header['message-id']; return all.filter((u) => f.msgs.get(u)!.raw.toString().includes(want)); }
        if (typeof q.uid === 'string') { const from = Number(q.uid.split(':')[0]); return all.filter((u) => u >= from).concat(all.length ? [Math.max(...all)] : []); }
        return all;
      },
      fetch(range: any) { const f = h.folders.get(open)!; const uids = (Array.isArray(range) ? range : [...f.msgs.keys()]) as number[];
        return { async *[Symbol.asyncIterator]() { for (const u of [...new Set(uids)]) { const m = f.msgs.get(u); if (m) yield { uid: u, flags: new Set(m.flags), source: m.raw }; } } }; },
      async messageFlagsAdd(r, fl) { for (const u of r) for (const x of fl) h.folders.get(open)!.msgs.get(u)?.flags.add(x); return true; },
      async messageFlagsRemove(r, fl) { for (const u of r) for (const x of fl) h.folders.get(open)!.msgs.get(u)?.flags.delete(x); return true; },
      async messageMove(r, dest) { for (const u of r) { const m = h.folders.get(open)!.msgs.get(u)!; h.folders.get(open)!.msgs.delete(u); h.moves.push({ uid: u, from: open, to: dest }); if (!h.folders.has(dest)) h.folders.set(dest, { validity: 9, next: 1, msgs: new Map() }); h.put(dest, m.raw.toString(), [...m.flags]); } return true; },
      async messageDelete(r) { for (const u of r) { h.folders.get(open)!.msgs.delete(u); h.deletes.push(u); } return true; },
      async append(p, raw) { h.appends.push({ path: p, raw: raw.toString() }); h.put(p, raw.toString(), ['\\Seen']); return true; },
      async mailboxCreate(p) { h.folders.set(p, { validity: 3, next: 1, msgs: new Map() }); h.layout.push({ path: p }); return true; },
    };
    return c;
  };
}
function fakeSmtp(passes: Record<string, string>) {
  const sent: any[] = []; const opts: any[] = [];
  const f: MailSmtpFactory = (o) => { opts.push(o); return {
    async sendMail(m) { if (passes[o.user] !== o.pass) throw new Error(`535 Authentication failed for ${o.user} pass=${o.pass}`); sent.push(m); return {}; },
    async verify() { if (passes[o.user] !== o.pass) throw new Error(`535 bad login pass=${o.pass}`); return true; },
  }; };
  return { f, sent, opts };
}
const ZOHO_LAYOUT = () => [{ path: 'INBOX' }, { path: 'Sent', specialUse: '\\Sent' }, { path: 'Spam', specialUse: '\\Junk' }, { path: 'Trash', specialUse: '\\Trash' }, { path: 'Drafts', specialUse: '\\Drafts' }];
const GMAIL_LAYOUT = () => [{ path: 'INBOX' }, { path: '[Gmail]/Sent Mail', specialUse: '\\Sent' }, { path: '[Gmail]/Spam', specialUse: '\\Junk' }, { path: '[Gmail]/Trash', specialUse: '\\Trash' }, { path: '[Gmail]/All Mail', specialUse: '\\All' }, { path: '[Gmail]/Drafts', specialUse: '\\Drafts' }];

const eml = (o: { from: string; to: string; subject: string; id: string; body?: string; html?: string; inReplyTo?: string; extra?: string }) => [
  `From: ${o.from}`, `To: ${o.to}`, `Subject: ${o.subject}`, `Message-ID: ${o.id}`, `Date: ${new Date().toUTCString()}`, ...(o.inReplyTo ? [`In-Reply-To: ${o.inReplyTo}`, `References: ${o.inReplyTo}`] : []), ...(o.extra ? [o.extra] : []),
  'MIME-Version: 1.0', o.html ? 'Content-Type: text/html; charset=utf-8' : 'Content-Type: text/plain; charset=utf-8', '', o.html ?? o.body ?? 'Hello', ''].join('\r\n');

async function env(opts: { google?: boolean } = {}) {
  const zoho = new Host(ZPASS, ZOHO_LAYOUT()), gmail = new Host(GPASS, GMAIL_LAYOUT());
  const hosts: Record<string, Host> = { 'desk@sourceeasy.in': zoho, 'team@gmail.com': gmail };
  const smtp = fakeSmtp({ 'desk@sourceeasy.in': ZPASS, 'team@gmail.com': GPASS });
  const t = await setup({ mail: { imap: fakeImap(hosts), smtp: smtp.f, worker: false, sentCheckDelayMs: 5 } });
  await t.call('sa', 'POST', '/api/users', { email: 'mt@x.in', name: 'Market Team', role: 'MARKETPLACE_TEAM', password: PW });
  const mtTok = (await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'mt@x.in', password: PW } })).json().token;
  const svc = (t.app as any).mailService;
  const enable = () => t.call('sa', 'PUT', '/api/integrations/mail_server', { enabled: true, values: { domain: 'sourceeasy.in' } });
  const acct = async (login: string, provider: string, password: string) => (await t.call('sa', 'POST', '/api/mail/admin/accounts', { login, provider, password })).json().data;
  const box = async (b: Record<string, unknown>) => t.call('sa', 'POST', '/api/mail/admin/mailboxes', b);
  void opts;
  return { ...t, zoho, gmail, smtp, svc, enable, acct, box, mt: (m: any, u: string, b?: any) => t.as(mtTok, m, u, b) };
}
async function standard(e: Awaited<ReturnType<typeof env>>) {
  await e.enable();
  const a = await e.acct('desk@sourceeasy.in', 'zoho_in', ZPASS);
  await e.call('sa', 'POST', '/api/mail/admin/mailboxes/standard', { accountId: a.id });
  const mine = (await e.box({ address: 'priya', displayName: 'Priya', kind: 'PERSONAL', ownerUserId: e.ids.is, accountId: a.id })).json().data;
  await e.svc.tick(); // first pass = initial import (no alerts)
  return { a, mine };
}
const boxesOf = async (e: any, who: string) => (await e.call(who, 'GET', '/api/mail/mailboxes')).json().data as any[];
const idOf = async (e: any, who: string, address: string) => (await boxesOf(e, who)).find((b) => b.address === address)?.id;

describe('own email: disabled-safe and admin', () => {
  it('nothing is on until the super admin enables it; secrets never come back; only the super admin manages', async () => {
    const e = await env();
    expect((await e.call('is', 'GET', '/api/mail/status')).json().data).toMatchObject({ enabled: false, configured: false });
    expect((await e.call('is', 'GET', '/api/mail/mailboxes')).json().data).toEqual([]);
    expect((await e.call('is', 'GET', '/api/mail/threads?mailbox=x')).statusCode).toBe(404);
    for (const who of ['ia', 'is', 'ca', 'cs']) expect((await e.call(who, 'GET', '/api/mail/admin')).statusCode).toBe(403);
    expect((await e.mt('POST', '/api/mail/admin/accounts', { login: 'x@y.in', password: 'whatever1' })).statusCode).toBe(403);
    expect((await e.call('sa', 'POST', '/api/mail/admin/accounts', { login: 'desk@sourceeasy.in', provider: 'zoho_in' })).statusCode).toBe(400); // password required
    const a = await e.acct('desk@sourceeasy.in', 'zoho_in', ZPASS);
    expect(a).toMatchObject({ provider: 'zoho_in', passwordSaved: true, servers: { imapHost: 'imap.zoho.in', imapPort: 993, smtpHost: 'smtp.zoho.in', smtpPort: 465, smtpSecurity: 'ssl' } });
    const g = await e.acct('team@gmail.com', 'google', 'abcd efgh ijkl mnop'); // Google shows the app password in groups of four
    expect(g.servers).toMatchObject({ imapHost: 'imap.gmail.com', smtpHost: 'smtp.gmail.com', smtpPort: 465 });
    const admin = JSON.stringify((await e.call('sa', 'GET', '/api/mail/admin')).json());
    expect(admin).not.toContain(ZPASS); expect(admin).not.toContain(GPASS);
    expect(JSON.stringify(await e.db.all('SELECT * FROM mail_accounts'))).not.toContain(ZPASS);
    expect(JSON.stringify(await e.db.all('SELECT * FROM mail_audit'))).not.toContain(ZPASS);
    // Test: signs in to IMAP and SMTP, sends nothing; a wrong password is reported without echoing it.
    const ok = (await e.call('sa', 'POST', `/api/mail/admin/accounts/${a.id}/test`)).json().data;
    expect(ok.ok).toBe(true); expect(ok.folders).toMatchObject({ SENT: 'Sent', SPAM: 'Spam', TRASH: 'Trash' }); expect(e.smtp.sent).toHaveLength(0);
    await e.call('sa', 'PUT', `/api/mail/admin/accounts/${a.id}`, { password: 'wrong-pass-123' });
    const bad = (await e.call('sa', 'POST', `/api/mail/admin/accounts/${a.id}/test`)).json().data;
    expect(bad.ok).toBe(false); expect(JSON.stringify(bad)).not.toContain('wrong-pass-123');
    // The Integrations card test runs every login.
    await e.enable();
    const it = (await e.call('sa', 'POST', '/api/integrations/mail_server/test', {})).json().data;
    expect(it.ok).toBe(false); expect(JSON.stringify(it)).not.toContain('wrong-pass-123');
  });

  it('privacy rules for mailboxes (pure)', () => {
    const shared = (aud: 'INDIA' | 'CHINA', roles: any[], memberIds: string[] = []): Mailbox => ({ id: 'm', address: 'a@b.in', displayName: 'A', kind: 'SHARED', ownerUserId: null, audience: aud, roles, memberIds, accountId: null, catchAll: false, enabled: true, sort: 1 });
    const india = shared('INDIA', ['INDIA_STAFF', 'MARKETPLACE_TEAM']);
    expect(canUseMailbox({ id: '1', role: 'INDIA_STAFF' }, india)).toBe(true);
    expect(canUseMailbox({ id: '2', role: 'CHINA_STAFF' }, { ...india, memberIds: ['2'] })).toBe(false); // never, even as a member
    expect(canUseMailbox({ id: '3', role: 'SUPER_ADMIN' }, india)).toBe(true);
    expect(canUseMailbox({ id: '4', role: 'SUPPLIER' }, india)).toBe(false);
    const china = shared('CHINA', ['CHINA_STAFF']);
    expect(canUseMailbox({ id: '5', role: 'INDIA_ADMIN' }, { ...china, memberIds: ['5'] })).toBe(false);
    expect(canUseMailbox({ id: '6', role: 'CHINA_STAFF' }, china)).toBe(true);
    const personal: Mailbox = { ...india, kind: 'PERSONAL', ownerUserId: 'owner', roles: [] };
    expect(canUseMailbox({ id: 'owner', role: 'INDIA_STAFF' }, personal)).toBe(true);
    expect(canUseMailbox({ id: 'sa', role: 'SUPER_ADMIN' }, personal)).toBe(false); // the super admin cannot read personal mail
    expect(canUseMailbox({ id: '1', role: 'INDIA_STAFF' }, { ...india, enabled: false })).toBe(false);
  });

  it('China roles cannot be put on an India mailbox; personal mailboxes need an owner', async () => {
    const e = await env(); await e.enable();
    expect((await e.box({ address: 'support', kind: 'SHARED', audience: 'INDIA', roles: ['INDIA_STAFF', 'CHINA_STAFF'] })).statusCode).toBe(400);
    expect((await e.box({ address: 'support', kind: 'SHARED', audience: 'INDIA', memberIds: [e.ids.cs] })).statusCode).toBe(400);
    expect((await e.box({ address: 'cn', kind: 'SHARED', audience: 'CHINA', roles: ['INDIA_STAFF'] })).statusCode).toBe(400);
    expect((await e.box({ address: 'x', kind: 'PERSONAL' })).statusCode).toBe(400);
    const ok = await e.box({ address: 'support', kind: 'SHARED', audience: 'INDIA' });
    expect(ok.json().data).toMatchObject({ address: 'support@sourceeasy.in', roles: ['INDIA_STAFF', 'INDIA_ADMIN', 'MARKETPLACE_TEAM', 'SUPER_ADMIN'] });
  });
});

describe('own email: receiving', () => {
  it('routes by address (catch-all → support@), threads replies, dedupes, links customers, alerts the right people, never China', async () => {
    const e = await env(); await standard(e);
    // A known customer with a lead assigned to India staff.
    const cid = randomUUID();
    await e.db.run("INSERT INTO customers (id, name, company, email, email_key) VALUES (?, 'TEST Ravi', 'TEST Ravi Imports', 'ravi@customer.test', 'ravi@customer.test')", cid);
    const lead = (await e.call('ia', 'POST', '/api/records/leads', { name: 'TEST lead', clientName: 'TEST Ravi', productInterest: 'Valves', contactEmail: { primaryEmail: 'ravi@customer.test' } })).json().data;
    await e.db.run('UPDATE leads SET customer_id = ?, assigned_to = ? WHERE id = ?', cid, e.ids.is, lead.id);
    e.zoho.put('INBOX', eml({ from: 'TEST Ravi <ravi@customer.test>', to: 'sales@sourceeasy.in', subject: 'Quote for valves', id: '<m1@customer.test>', body: 'Need 500 valves' }));
    e.zoho.put('INBOX', eml({ from: 'stranger@other.test', to: 'unknown-desk@sourceeasy.in', subject: 'Hello', id: '<m2@other.test>' }));
    e.zoho.put('INBOX', eml({ from: 'friend@other.test', to: 'priya@sourceeasy.in', subject: 'Personal', id: '<m3@other.test>' }));
    await e.svc.tick();
    const sales = await idOf(e, 'is', 'sales@sourceeasy.in'), support = await idOf(e, 'is', 'support@sourceeasy.in'), priya = await idOf(e, 'is', 'priya@sourceeasy.in');
    const th = async (who: string, mb: string, folder = 'INBOX') => (await e.call(who, 'GET', `/api/mail/threads?mailbox=${mb}&folder=${folder}`)).json().data as any[];
    expect((await th('is', sales)).map((x) => x.subject)).toEqual(['Quote for valves']);
    expect((await th('is', support)).map((x) => x.subject)).toEqual(['Hello']); // unknown address → catch-all
    expect((await th('is', priya)).map((x) => x.subject)).toEqual(['Personal']);
    const t1 = (await th('is', sales))[0];
    expect(t1).toMatchObject({ unread: true, leadId: lead.id, customerId: cid });
    // Reply from the customer joins the same thread; a second pass adds nothing new.
    e.zoho.put('INBOX', eml({ from: 'ravi@customer.test', to: 'sales@sourceeasy.in', subject: 'Re: Quote for valves', id: '<m4@customer.test>', inReplyTo: '<m1@customer.test>' }));
    await e.svc.tick(); await e.svc.tick();
    const after = await th('is', sales); expect(after).toHaveLength(1); expect(after[0].count).toBe(2);
    expect((await e.db.get("SELECT COUNT(*)::int c FROM mail_messages WHERE message_id = '<m4@customer.test>'")).c).toBe(1);
    const thread = (await e.call('is', 'GET', `/api/mail/threads/${t1.threadId}?mailbox=${sales}`)).json().data;
    expect(thread.messages).toHaveLength(2); expect(thread.link).toMatchObject({ leadId: lead.id, customerId: cid, customerName: 'TEST Ravi · TEST Ravi Imports' });
    // Alerts: linked customer mail → the lead's assigned staff + Marketplace Team + super admin; never China; unknown sender → everyone with access.
    const notes = await e.db.all("SELECT user_id, product, detail FROM notifications WHERE kind = 'MAIL'");
    const to = (subj: string) => new Set(notes.filter((n: any) => n.product.includes(subj)).map((n: any) => n.user_id));
    const reply = to('Re: Quote');
    expect(reply.has(e.ids.is)).toBe(true); expect(reply.has(e.ids.sa)).toBe(true); expect(reply.has(e.ids.ia)).toBe(false);
    for (const c of [e.ids.ca, e.ids.cs]) expect(notes.some((n: any) => n.user_id === c)).toBe(false);
    expect(to('Personal')).toEqual(new Set([e.ids.is]));
    // China roles see no customer mailboxes and cannot open threads by id.
    expect(await boxesOf(e, 'cs')).toEqual([]); expect(await boxesOf(e, 'ca')).toEqual([]);
    expect((await e.call('cs', 'GET', `/api/mail/threads/${t1.threadId}?mailbox=${sales}`)).statusCode).toBe(404);
    // Personal mail: the super admin cannot open it; the Marketplace Team sees shared India boxes but not Priya's.
    expect((await e.call('sa', 'GET', `/api/mail/threads?mailbox=${priya}`)).statusCode).toBe(404);
    const mtBoxes = (await e.mt('GET', '/api/mail/mailboxes')).json().data.map((b: any) => b.address);
    expect(mtBoxes).toContain('support@sourceeasy.in'); expect(mtBoxes).not.toContain('priya@sourceeasy.in');
    expect((await e.call('is', 'GET', '/api/mail/status')).json().data.unread).toBeGreaterThanOrEqual(3);
  });

  it('customer mail never lands in a China mailbox (re-routed to the India catch-all)', async () => {
    const e = await env(); await standard(e);
    await e.db.run("INSERT INTO customers (id, name, email, email_key) VALUES ('c-x', 'TEST Cust', 'cust@customer.test', 'cust@customer.test')");
    const g = await e.acct('team@gmail.com', 'google', GPASS);
    expect((await e.box({ address: 'suppliers', kind: 'SHARED', audience: 'CHINA', accountId: g.id })).statusCode).toBe(201);
    await e.svc.tick();
    e.gmail.put('INBOX', eml({ from: 'cust@customer.test', to: 'suppliers@sourceeasy.in', subject: 'Who is the factory?', id: '<c1@customer.test>' }));
    e.gmail.put('INBOX', eml({ from: 'factory@ningbo.test', to: 'suppliers@sourceeasy.in', subject: 'Price list', id: '<s1@ningbo.test>' }));
    await e.svc.tick();
    const cn = await idOf(e, 'cs', 'suppliers@sourceeasy.in');
    const cnThreads = (await e.call('cs', 'GET', `/api/mail/threads?mailbox=${cn}`)).json().data.map((x: any) => x.subject);
    expect(cnThreads).toEqual(['Price list']);
    const support = await idOf(e, 'ia', 'support@sourceeasy.in');
    expect((await e.call('ia', 'GET', `/api/mail/threads?mailbox=${support}`)).json().data.map((x: any) => x.subject)).toContain('Who is the factory?');
    expect(await idOf(e, 'ia', 'suppliers@sourceeasy.in')).toBeUndefined(); // India office never sees the China mailbox
  });

  it('sanitises HTML: no scripts, handlers or javascript: links; remote images blocked; tracking pixels dropped', async () => {
    const r = sanitizeEmailHtml('<p onclick="x()">Hi<script>alert(1)</script></p><a href="javascript:alert(1)">bad</a><a href="https://ok.test">ok</a><img src="https://track.test/p.gif" width="1" height="1"><img src="https://img.test/logo.png" alt="logo"><iframe src="https://x"></iframe><form><input></form><style>body{background:url(https://x)}</style>');
    expect(r.html).not.toMatch(/script|onclick|javascript:|iframe|<form|<input|<style|track\.test/);
    expect(r.html).toContain('data-src="https://img.test/logo.png"'); expect(r.html).not.toMatch(/ src="https:\/\/img/);
    expect(r.html).toContain('rel="noopener noreferrer nofollow"'); expect(r.remoteImages).toBe(true);
    expect(normSubject('RE: Fwd: 回复: Quote')).toBe('quote');
    expect(parseAddressList('"Ravi, K" <Ravi@X.test>, b@y.test; bad')).toEqual([{ email: 'ravi@x.test', name: 'Ravi, K' }, { email: 'b@y.test', name: null }]);
    const e = await env(); await standard(e);
    e.zoho.put('INBOX', eml({ from: 'a@other.test', to: 'support@sourceeasy.in', subject: 'Html', id: '<h1@other.test>', html: '<div>Hi <img src="https://img.test/a.png"><script>steal()</script></div>' }));
    e.zoho.put('INBOX', eml({ from: 'spam@spam.test', to: 'support@sourceeasy.in', subject: 'Win', id: '<sp@spam.test>', extra: 'X-Spam-Status: Yes, score=9.1' }));
    await e.svc.tick();
    const support = await idOf(e, 'ia', 'support@sourceeasy.in');
    const list = (await e.call('ia', 'GET', `/api/mail/threads?mailbox=${support}`)).json().data;
    const h = list.find((x: any) => x.subject === 'Html');
    const msg = (await e.call('ia', 'GET', `/api/mail/threads/${h.threadId}?mailbox=${support}`)).json().data.messages[0];
    expect(msg.html).not.toContain('script'); expect(msg.remoteImages).toBe(true);
    expect(list.find((x: any) => x.subject === 'Win').spam).toBe(true);
    expect(await e.db.get("SELECT 1 x FROM notifications WHERE kind = 'MAIL' AND product LIKE '%Win%'")).toBeUndefined(); // no alert for spam
  });
});

describe('own email: sending and folders', () => {
  it('reply goes out from the mailbox with threading headers; Zoho gets a Sent copy (APPEND), Google does not', async () => {
    const e = await env(); await standard(e);
    e.zoho.put('INBOX', eml({ from: 'ravi@customer.test', to: 'support@sourceeasy.in', subject: 'Need help', id: '<q1@customer.test>' }));
    await e.svc.tick();
    const support = await idOf(e, 'is', 'support@sourceeasy.in');
    const t = (await e.call('is', 'GET', `/api/mail/threads?mailbox=${support}`)).json().data[0];
    const msg = (await e.call('is', 'GET', `/api/mail/threads/${t.threadId}?mailbox=${support}`)).json().data.messages[0];
    expect(e.smtp.sent).toHaveLength(0); // nothing is sent until Send
    const f = form({ mailbox: support, to: 'ravi@customer.test', subject: 'Re: Need help', html: '<p>Sure <b>Ravi</b></p><script>x()</script>', replyToId: msg.id }, [{ name: 'spec.pdf', data: Buffer.from('%PDF-1.4 test') }]);
    const r = await e.app.inject({ method: 'POST', url: '/api/mail/send', payload: f.payload, headers: { ...f.headers, authorization: `Bearer ${e.tok.is}` } });
    expect(r.statusCode).toBe(200);
    const out = e.smtp.sent.at(-1);
    expect(out.from).toBe('"Staff is" <support@sourceeasy.in>'); expect(out.to).toBe('ravi@customer.test');
    expect(out.inReplyTo).toBe('<q1@customer.test>'); expect(out.html).not.toContain('script'); expect(out.attachments[0].filename).toBe('spec.pdf');
    expect(e.smtp.opts.at(-1)).toMatchObject({ host: 'smtp.zoho.in', port: 465, secure: true });
    await new Promise((res) => setTimeout(res, 80));
    expect(e.zoho.appends.map((a) => a.path)).toEqual(['Sent']);
    const thread = (await e.call('is', 'GET', `/api/mail/threads/${t.threadId}?mailbox=${support}`)).json().data;
    expect(thread.messages.map((m: any) => m.status)).toEqual([null, 'SENT']);
    // The host's Sent copy syncs back onto the same row (no duplicate).
    await e.svc.tick();
    expect((await e.db.get("SELECT COUNT(*)::int c FROM mail_messages WHERE folder = 'SENT'")).c).toBe(1);
    expect((await e.db.get("SELECT imap_uid FROM mail_messages WHERE folder = 'SENT'")).imap_uid).not.toBeNull();
    // Google: Gmail saves SMTP mail into Sent itself, so no APPEND.
    const g = await e.acct('team@gmail.com', 'google', GPASS);
    await e.box({ address: 'team@gmail.com', displayName: 'Gmail team', kind: 'SHARED', audience: 'INDIA', accountId: g.id });
    const gb = await idOf(e, 'is', 'team@gmail.com');
    expect((await e.call('is', 'POST', '/api/mail/send', { mailbox: gb, to: 'x@y.test', subject: 'Hi', html: 'Hello' })).statusCode).toBe(200);
    expect(e.smtp.opts.at(-1)).toMatchObject({ host: 'smtp.gmail.com', port: 465 });
    await new Promise((res) => setTimeout(res, 80));
    expect(e.gmail.appends).toHaveLength(0);
    // China staff cannot send from an India mailbox.
    expect((await e.call('cs', 'POST', '/api/mail/send', { mailbox: support, to: 'x@y.test', subject: 'x', html: 'x' })).statusCode).toBe(404);
  });

  it('read / star / archive / trash are written back to the host; Gmail archive = All Mail', async () => {
    const e = await env(); await standard(e);
    e.zoho.put('INBOX', eml({ from: 'a@other.test', to: 'support@sourceeasy.in', subject: 'Move me', id: '<mv@other.test>' }));
    await e.svc.tick();
    const support = await idOf(e, 'ia', 'support@sourceeasy.in');
    const t = (await e.call('ia', 'GET', `/api/mail/threads?mailbox=${support}`)).json().data[0];
    await e.call('ia', 'POST', `/api/mail/threads/${t.threadId}/action?mailbox=${support}`, { action: 'read' });
    await e.call('ia', 'POST', `/api/mail/threads/${t.threadId}/action?mailbox=${support}`, { action: 'star' });
    await e.svc.tick();
    const inbox = e.zoho.folders.get('INBOX')!; const m = [...inbox.msgs.values()][0]!;
    expect(m.flags.has('\\Seen')).toBe(true); expect(m.flags.has('\\Flagged')).toBe(true);
    await e.call('ia', 'POST', `/api/mail/threads/${t.threadId}/action?mailbox=${support}`, { action: 'move', folder: 'ARCHIVE' });
    expect((await e.call('ia', 'GET', `/api/mail/threads?mailbox=${support}&folder=ARCHIVE`)).json().data).toHaveLength(1);
    await e.svc.tick(); await e.svc.tick();
    expect(e.zoho.moves.at(-1)).toMatchObject({ from: 'INBOX', to: 'Archive' }); // created on demand for Zoho
    expect((await e.db.get("SELECT COUNT(*)::int c FROM mail_messages WHERE message_id = '<mv@other.test>'")).c).toBe(1);
    expect((await e.db.get("SELECT folder, imap_uid FROM mail_messages WHERE message_id = '<mv@other.test>'"))).toMatchObject({ folder: 'ARCHIVE' });
    // Delete forever only from Trash.
    expect((await e.call('ia', 'POST', `/api/mail/threads/${t.threadId}/action?mailbox=${support}`, { action: 'delete' })).statusCode).toBe(400);
    // Folder mapping for both presets.
    expect(mapFolders(GMAIL_LAYOUT(), PRESETS.google)).toEqual({ INBOX: 'INBOX', SENT: '[Gmail]/Sent Mail', SPAM: '[Gmail]/Spam', TRASH: '[Gmail]/Trash', ARCHIVE: '[Gmail]/All Mail' });
    expect(mapFolders([{ path: 'INBOX' }, { path: 'Sent' }, { path: 'Spam' }, { path: 'Trash' }], PRESETS.zoho_in)).toEqual({ INBOX: 'INBOX', SENT: 'Sent', SPAM: 'Spam', TRASH: 'Trash' });
    expect(PRESETS.google.autoSavesSent).toBe(true); expect(PRESETS.zoho_in.autoSavesSent).toBe(false);
    expect(serversFor('zoho_in')).toMatchObject({ imapHost: 'imap.zoho.in', smtpHost: 'smtp.zoho.in', smtpPort: 465, smtpSecure: true });
    expect(serversFor('custom', { smtpHost: 'smtp.gmail.com', smtpPort: 587, smtpSecurity: 'starttls' })).toMatchObject({ smtpPort: 587, smtpSecure: false, smtpStartTls: true });
  });

  it('drafts and signatures stay in the app; signature is sanitised', async () => {
    const e = await env(); await standard(e);
    const support = await idOf(e, 'is', 'support@sourceeasy.in');
    const s = (await e.call('is', 'PUT', '/api/mail/signature', { html: '<b>Priya</b><script>x</script>' })).json().data;
    expect(s.html).toBe('<b>Priya</b>');
    const d = (await e.call('is', 'PUT', '/api/mail/drafts', { mailbox: support, to: 'a@b.test', subject: 'Draft 1', html: 'hello' })).json().data;
    expect((await e.call('is', 'GET', `/api/mail/threads?mailbox=${support}&folder=DRAFTS`)).json().data[0].subject).toBe('Draft 1');
    expect((await e.call('ia', 'PUT', '/api/mail/drafts', { id: d.id, mailbox: support, subject: 'hijack' })).statusCode).toBe(404); // only the author edits
    expect((await e.call('is', 'POST', '/api/mail/send', { mailbox: support, to: 'a@b.test', subject: 'Draft 1', html: 'hello', draftId: d.id })).statusCode).toBe(200);
    expect((await e.call('is', 'GET', `/api/mail/threads?mailbox=${support}&folder=DRAFTS`)).json().data).toHaveLength(0);
  });
});

describe('own email: login details and customer notifications', () => {
  it('"Send by email" goes through support@ (Zoho), on click only, never stored by us; the synced Sent copy is redacted', async () => {
    const e = await env(); await standard(e);
    await e.call('sa', 'PUT', '/api/integrations/mail_server', { enabled: true, values: { domain: 'sourceeasy.in', notifyMailbox: 'support@sourceeasy.in' } });
    const reg = await e.app.inject({ method: 'POST', url: '/api/portal/auth/register', remoteAddress: '10.9.9.9', payload: { name: 'TEST Riya', phone: '+91 98450 99999', email: 'riya.test@example.test', company: 'TEST Riya Imports' } });
    expect(reg.statusCode).toBeLessThan(300);
    const r = (await e.call('sa', 'GET', '/api/portal-admin/login-requests?status=PENDING')).json().data[0];
    const ap = (await e.call('sa', 'POST', `/api/portal-admin/login-requests/${r.id}/approve`, { createNew: true })).json().data;
    expect(ap.canEmail).toBe(true);
    expect(e.smtp.sent.filter((m) => String(m.to).includes('riya.test'))).toHaveLength(0);
    expect((await e.mt('POST', `/api/portal-admin/login-requests/${r.id}/send-login-email`, { password: ap.tempPassword })).json().data.sent).toBe(true);
    const m = e.smtp.sent.find((x) => String(x.to).includes('riya.test@example.test'));
    expect(m.from).toBe('"Source Easy" <support@sourceeasy.in>'); expect(m.html).toContain(ap.tempPassword); expect(m.html).toContain('choose your own password');
    expect(m.headers['X-SE-Sensitive']).toBe('1');
    await new Promise((res) => setTimeout(res, 80));
    expect(e.zoho.appends.some((a) => a.path === 'Sent' && a.raw.includes('riya.test@example.test'))).toBe(true); // copy in Sent at Zoho
    await e.svc.tick(); // the Sent copy syncs back
    for (const tbl of ['mail_messages', 'mail_audit', 'mail_ops', 'portal_audit', 'notifications', 'integration_audit']) expect(JSON.stringify(await e.db.all(`SELECT * FROM ${tbl}`))).not.toContain(ap.tempPassword);
    expect((await e.db.get("SELECT text_body FROM mail_messages WHERE folder = 'SENT' AND to_list::text LIKE '%riya.test%'"))?.text_body).toContain('not stored');
  });

  it('Gmail-first: one plain @gmail.com mailbox is the default sender with no extra setup; switching to Zoho later is one setting', async () => {
    const e = await env();
    await e.enable();
    const g = await e.acct('team@gmail.com', 'google', GPASS);
    expect((await e.box({ address: 'team@gmail.com', displayName: 'Source Easy', kind: 'SHARED', audience: 'INDIA', catchAll: true, accountId: g.id })).statusCode).toBe(201);
    const admin = (await e.call('sa', 'GET', '/api/mail/admin')).json().data;
    expect(admin.defaultSender).toBe('team@gmail.com'); expect(admin.notifyMailbox).toBeNull();
    expect(admin).toMatchObject({ fromName: 'Source Easy', pollSeconds: 60, initialDays: 30, domain: 'sourceeasy.in' });
    // Integrations API still lists the unused Email sending / Support email / Mail server providers (Settings no longer shows those cards).
    expect((await e.call('sa', 'GET', '/api/integrations')).json().data.map((x: { provider: string }) => x.provider)).toEqual(expect.arrayContaining(['mail_server', 'email', 'support_email']));
    expect((await e.call('sa', 'GET', '/api/mail/status')).json().data.configured).toBe(true);
    // Customer mail to the Gmail address lands in it and is linked to the customer.
    e.gmail.put('INBOX', eml({ from: 'Buyer <buyer@arora.in>', to: 'team@gmail.com', subject: 'TEST need a quote', id: '<g1@arora.test>' }));
    await e.svc.tick(); // initial import
    const bid = await idOf(e, 'is', 'team@gmail.com');
    expect((await e.call('is', 'GET', `/api/mail/threads?mailbox=${bid}&folder=INBOX`)).json().data[0]).toMatchObject({ subject: 'TEST need a quote' });
    // Login details go out from the Gmail mailbox, From "Source Easy", Reply-To the same address; Gmail saves Sent itself (no APPEND).
    const reg = await e.app.inject({ method: 'POST', url: '/api/portal/auth/register', remoteAddress: '10.9.9.8', payload: { name: 'TEST Asha', phone: '+91 98450 88888', email: 'asha.test@example.test', company: 'TEST Asha Traders' } });
    expect(reg.statusCode).toBeLessThan(300);
    const r = (await e.call('sa', 'GET', '/api/portal-admin/login-requests?status=PENDING')).json().data[0];
    const ap = (await e.call('sa', 'POST', `/api/portal-admin/login-requests/${r.id}/approve`, { createNew: true })).json().data;
    expect(ap.canEmail).toBe(true);
    expect((await e.call('sa', 'POST', `/api/portal-admin/login-requests/${r.id}/send-login-email`, { password: ap.tempPassword })).json().data.sent).toBe(true);
    const m = e.smtp.sent.find((x) => String(x.to).includes('asha.test@example.test'));
    expect(m.from).toBe('"Source Easy" <team@gmail.com>'); expect(m.replyTo).toBe('team@gmail.com');
    expect(e.smtp.opts.at(-1)).toMatchObject({ host: 'smtp.gmail.com', user: 'team@gmail.com' });
    await new Promise((res) => setTimeout(res, 80));
    expect(e.gmail.appends).toHaveLength(0);
    // Later: Zoho support@ added; switching the default sender is just the notifyMailbox setting.
    const z = await e.acct('desk@sourceeasy.in', 'zoho_in', ZPASS);
    await e.box({ address: 'sales', displayName: 'Sales', kind: 'SHARED', audience: 'INDIA', accountId: z.id });
    expect((await e.call('sa', 'GET', '/api/mail/admin')).json().data.defaultSender).toBe('team@gmail.com'); // unchanged until chosen
    await e.call('sa', 'PUT', '/api/integrations/mail_server', { values: { notifyMailbox: 'sales@sourceeasy.in' } });
    expect((await e.call('sa', 'GET', '/api/mail/admin')).json().data.defaultSender).toBe('sales@sourceeasy.in');
    expect((await e.call('sa', 'GET', '/api/integrations/mail_server')).json().data.active).toBe(true); // still on
  });
  it('a successful login Test turns Mail on when a mailbox is already connected, then the inbox fills', async () => {
    const e = await env();
    // Same situation as live: login + shared Gmail mailbox saved, notifyMailbox set, but the Mail server toggle left off.
    const g = await e.acct('team@gmail.com', 'google', GPASS);
    expect((await e.box({ address: 'team@gmail.com', displayName: 'Source Easy', kind: 'SHARED', audience: 'INDIA', catchAll: true, accountId: g.id })).statusCode).toBe(201);
    await e.call('sa', 'PUT', '/api/integrations/mail_server', { values: { notifyMailbox: 'team@gmail.com' } });
    expect((await e.call('sa', 'GET', '/api/mail/admin')).json().data.enabled).toBe(false);
    expect((await e.call('sa', 'GET', '/api/mail/status')).json().data).toMatchObject({ enabled: false, configured: false });
    expect((await e.call('is', 'GET', '/api/mail/mailboxes')).json().data).toEqual([]);
    e.gmail.put('INBOX', eml({ from: 'Buyer <buyer@arora.in>', to: 'team@gmail.com', subject: 'TEST after sign-in', id: '<g-on@arora.test>' }));
    const t = (await e.call('sa', 'POST', `/api/mail/admin/accounts/${g.id}/test`)).json().data;
    expect(t.ok).toBe(true); expect(t.mailEnabled).toBe(true);
    expect((await e.call('sa', 'GET', '/api/mail/status')).json().data).toMatchObject({ enabled: true, configured: true });
    const bid = await idOf(e, 'is', 'team@gmail.com');
    expect((await e.call('is', 'GET', `/api/mail/threads?mailbox=${bid}&folder=INBOX`)).json().data[0]).toMatchObject({ subject: 'TEST after sign-in' });
    // Already on: a later Test does not error and leaves it on.
    const again = (await e.call('sa', 'POST', `/api/mail/admin/accounts/${g.id}/test`)).json().data;
    expect(again.ok).toBe(true); expect(again.mailEnabled).toBe(true);
    expect((await e.call('sa', 'GET', '/api/integrations/mail_server')).json().data.active).toBe(true);
  });
});
