/**
 * Mail host presets and the thin IMAP / SMTP layer for the in-app mailbox. The client is generic IMAP + SMTP; the presets
 * only fill in host names and folder conventions. Zoho Mail (India data centre) is the default; Google (Gmail / Workspace)
 * is the second preset. Tests inject fake factories, production uses imapflow + nodemailer.
 */
export type MailProvider = 'zoho_in' | 'google' | 'custom';
export const MAIL_PROVIDERS: MailProvider[] = ['zoho_in', 'google', 'custom'];
export type LocalFolder = 'INBOX' | 'SENT' | 'DRAFTS' | 'ARCHIVE' | 'SPAM' | 'TRASH';
export const FOLDERS: LocalFolder[] = ['INBOX', 'SENT', 'DRAFTS', 'ARCHIVE', 'SPAM', 'TRASH'];
/** Folders read from the mail host (drafts stay in the app; Gmail's "All Mail" holds every message, so it is only a move target). */
export const SYNC_FOLDERS: LocalFolder[] = ['INBOX', 'SENT', 'SPAM', 'TRASH', 'ARCHIVE'];

export interface ServerSettings { imapHost: string; imapPort: number; imapSecure: boolean; smtpHost: string; smtpPort: number; smtpSecure: boolean; smtpStartTls: boolean }
export interface Preset extends ServerSettings {
  id: MailProvider; label: string;
  /** Host saves SMTP-sent mail into Sent by itself (Gmail does); otherwise we APPEND a copy when it is missing. */
  autoSavesSent: boolean;
  /** Candidate folder names per local folder, after special-use flags. */
  names: Record<Exclude<LocalFolder, 'DRAFTS'>, string[]>;
  /** Folders not synced for this host (Gmail "All Mail" duplicates everything). */
  skipSync: LocalFolder[];
  appPasswordHelp: string;
}

export const PRESETS: Record<'zoho_in' | 'google', Preset> = {
  zoho_in: {
    id: 'zoho_in', label: 'Zoho Mail (India)', imapHost: 'imap.zoho.in', imapPort: 993, imapSecure: true, smtpHost: 'smtp.zoho.in', smtpPort: 465, smtpSecure: true, smtpStartTls: false,
    autoSavesSent: false,
    names: { INBOX: ['INBOX'], SENT: ['Sent', 'Sent Items'], SPAM: ['Spam', 'Junk'], TRASH: ['Trash', 'Deleted Items'], ARCHIVE: ['Archive'] },
    skipSync: [],
    appPasswordHelp: 'Zoho Mail → My Account → Security → App Passwords → Generate (IMAP must be enabled in Zoho Mail settings → Mail Accounts → IMAP).',
  },
  google: {
    id: 'google', label: 'Google (Gmail / Workspace)', imapHost: 'imap.gmail.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.gmail.com', smtpPort: 465, smtpSecure: true, smtpStartTls: false,
    autoSavesSent: true,
    names: { INBOX: ['INBOX'], SENT: ['[Gmail]/Sent Mail', '[Google Mail]/Sent Mail'], SPAM: ['[Gmail]/Spam', '[Google Mail]/Spam'], TRASH: ['[Gmail]/Trash', '[Google Mail]/Trash', '[Gmail]/Bin', '[Google Mail]/Bin'], ARCHIVE: ['[Gmail]/All Mail', '[Google Mail]/All Mail'] },
    skipSync: ['ARCHIVE'],
    appPasswordHelp: 'Turn on 2-Step Verification, then create an App Password at myaccount.google.com/apppasswords.',
  },
};
const SPECIAL: Partial<Record<LocalFolder, string>> = { SENT: '\\Sent', SPAM: '\\Junk', TRASH: '\\Trash', ARCHIVE: '\\Archive', DRAFTS: '\\Drafts' };

export function presetOf(p: string | null | undefined): Preset { return p === 'google' ? PRESETS.google : PRESETS.zoho_in; }

/** Effective servers for an account: the preset, or (custom) the saved hosts on top of the Zoho defaults. */
export function serversFor(provider: MailProvider, custom: Partial<Record<string, unknown>> = {}): Preset {
  if (provider !== 'custom') return presetOf(provider);
  const b = PRESETS.zoho_in, n = (v: unknown, d: number) => { const x = Number(v); return Number.isInteger(x) && x > 0 && x < 65536 ? x : d; };
  const smtpPort = n(custom.smtpPort, 465), sec = String(custom.smtpSecurity ?? (smtpPort === 465 ? 'ssl' : 'starttls'));
  return { ...b, id: 'custom', label: 'Custom server', imapHost: String(custom.imapHost || b.imapHost), imapPort: n(custom.imapPort, 993), imapSecure: custom.imapSecure !== false,
    smtpHost: String(custom.smtpHost || b.smtpHost), smtpPort, smtpSecure: sec === 'ssl', smtpStartTls: sec === 'starttls' };
}

/** Picks the server path for each local folder: special-use flag first, then the preset's names (case-insensitive). */
export function mapFolders(list: { path: string; specialUse?: string; flags?: Set<string> | string[] }[], p: Preset): Partial<Record<LocalFolder, string>> {
  const out: Partial<Record<LocalFolder, string>> = { INBOX: list.find((f) => f.path.toUpperCase() === 'INBOX')?.path ?? 'INBOX' };
  for (const lf of ['SENT', 'SPAM', 'TRASH', 'ARCHIVE'] as const) {
    const flag = SPECIAL[lf]!;
    const bySpecial = list.find((f) => f.specialUse === flag || (f.flags && [...(f.flags as Iterable<string>)].includes(flag)));
    if (bySpecial) { out[lf] = bySpecial.path; continue; }
    // Gmail "All Mail" is \All, used as the archive target.
    if (lf === 'ARCHIVE') { const all = list.find((f) => f.specialUse === '\\All' || (f.flags && [...(f.flags as Iterable<string>)].includes('\\All'))); if (all) { out[lf] = all.path; continue; } }
    const hit = p.names[lf].map((n) => list.find((f) => f.path.toLowerCase() === n.toLowerCase())).find(Boolean);
    if (hit) out[lf] = hit.path;
  }
  return out;
}

// ---------------------------------------------------------------- IMAP / SMTP seams

export interface ImapMessage { uid: number; flags?: Set<string>; source?: Buffer; internalDate?: Date | string; size?: number }
export interface ImapLike {
  connect(): Promise<void>;
  logout(): Promise<void>;
  list(): Promise<{ path: string; specialUse?: string; flags?: Set<string> }[]>;
  mailboxOpen(path: string): Promise<{ uidValidity: bigint | number | string; uidNext?: number; exists?: number }>;
  search(q: Record<string, unknown>, o: { uid: true }): Promise<number[] | false>;
  fetch(range: string | number[], q: Record<string, unknown>, o: { uid: true }): AsyncIterable<ImapMessage>;
  messageFlagsAdd(range: number[], flags: string[], o: { uid: true }): Promise<boolean>;
  messageFlagsRemove(range: number[], flags: string[], o: { uid: true }): Promise<boolean>;
  messageMove(range: number[], dest: string, o: { uid: true }): Promise<unknown>;
  messageDelete(range: number[], o: { uid: true }): Promise<boolean>;
  append(path: string, raw: Buffer, flags?: string[]): Promise<unknown>;
  mailboxCreate(path: string): Promise<unknown>;
}
export interface Login { host: string; port: number; secure: boolean; user: string; pass: string }
export type ImapFactory = (o: Login) => ImapLike;
export interface SmtpLike { sendMail(m: Record<string, unknown>): Promise<unknown>; verify?(): Promise<unknown>; close?(): void }
export type MailSmtpFactory = (o: Login & { requireTLS: boolean }) => SmtpLike;

export const realImap: ImapFactory = (o) => {
  let c: any = null;
  const get = async () => {
    if (!c) {
      const { ImapFlow } = await import('imapflow');
      c = new ImapFlow({ host: o.host, port: o.port, secure: o.secure, auth: { user: o.user, pass: o.pass }, logger: false, socketTimeout: 60_000, greetingTimeout: 15_000, connectionTimeout: 15_000 } as any);
      c.on('error', () => undefined); // reported through the failing call instead
    }
    return c;
  };
  return {
    async connect() { await (await get()).connect(); },
    async logout() { try { await c?.logout(); } catch { try { c?.close(); } catch { /* gone */ } } },
    async list() { return (await get()).list(); },
    async mailboxOpen(p) { return (await get()).mailboxOpen(p); },
    async search(q, x) { return (await get()).search(q, x); },
    fetch(range, q, x) { return { [Symbol.asyncIterator]: async function* () { yield* (await get()).fetch(range, q, x); } } as AsyncIterable<ImapMessage>; },
    async messageFlagsAdd(r, f, x) { return (await get()).messageFlagsAdd(r, f, x); },
    async messageFlagsRemove(r, f, x) { return (await get()).messageFlagsRemove(r, f, x); },
    async messageMove(r, d, x) { return (await get()).messageMove(r, d, x); },
    async messageDelete(r, x) { return (await get()).messageDelete(r, x); },
    async append(p, raw, f) { return (await get()).append(p, raw, f); },
    async mailboxCreate(p) { return (await get()).mailboxCreate(p); },
  };
};

export const realSmtp: MailSmtpFactory = (o) => {
  let tx: any = null;
  const get = async () => {
    if (!tx) {
      const nm: any = await import('nodemailer' as string);
      tx = (nm.default ?? nm).createTransport({ host: o.host, port: o.port, secure: o.secure, requireTLS: o.requireTLS, auth: { user: o.user, pass: o.pass }, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 60_000 });
    }
    return tx;
  };
  return { async sendMail(m) { return (await get()).sendMail(m); }, async verify() { return (await get()).verify(); }, close() { try { tx?.close(); } catch { /* ignore */ } } };
};

/** Builds the raw RFC 822 message (for IMAP APPEND into Sent) with the same headers SMTP sent. */
export async function buildRaw(m: Record<string, unknown>): Promise<Buffer> {
  const mod: any = await import('nodemailer/lib/mail-composer/index.js' as string);
  const MailComposer = mod.default ?? mod;
  return new Promise((res, rej) => new MailComposer(m).compile().build((e: Error | null, b: Buffer) => (e ? rej(e) : res(b))));
}
