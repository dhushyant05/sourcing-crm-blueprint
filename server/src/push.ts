/**
 * Mobile push (Firebase Cloud Messaging, HTTP v1). Device tokens are stored per user; sends are a no-op until a
 * service account is configured: by the super admin in Settings (encrypted, see push-settings.ts) or, as a fallback,
 * FCM_SERVICE_ACCOUNT_JSON pointing at a key file. Payloads carry no customer data beyond the in-app notification fields.
 */
import { readFileSync } from 'node:fs';
import { createSign } from 'node:crypto';
import type { Db } from './db.js';

export interface Sa { client_email: string; private_key: string; project_id: string }
/** Public Firebase client identifiers (from google-services.json) the staff app needs to initialise FCM at runtime. */
export interface FirebaseClientConfig { apiKey: string; appId: string; projectId: string; messagingSenderId: string }
export interface PushMsg { title: string; body: string; data?: Record<string, string>; tag?: string }
type Fetch = typeof fetch;

export function readSaFile(path?: string): Sa | null {
  try { return path ? (JSON.parse(readFileSync(path, 'utf8')) as Sa) : null; } catch { return null; }
}

export class PushStore {
  private sa: Sa | null = null;
  private tok: { v: string; exp: number } | null = null;
  /** Client config for the app (null when the super admin has not pasted google-services.json). */
  client: FirebaseClientConfig | null = null;
  readonly envSa: Sa | null;
  constructor(private db: Db, saPath = process.env.FCM_SERVICE_ACCOUNT_JSON, private http: Fetch = fetch, sa?: Sa) {
    this.envSa = sa ?? readSaFile(saPath);
    this.sa = this.envSa;
  }
  get enabled() { return !!this.sa; }
  get projectId() { return this.sa?.project_id ?? null; }
  /** Applied by PushSettings.load(): saved settings win, else the env file (if any). */
  setConfig(sa: Sa | null, client: FirebaseClientConfig | null) {
    if (sa?.client_email !== this.sa?.client_email || sa?.private_key !== this.sa?.private_key) this.tok = null;
    this.sa = sa; this.client = client;
  }
  async register(userId: string, token: string, platform = 'android') {
    if (!token || token.length > 4096) throw new Error('Invalid token');
    await this.db.run('INSERT INTO device_tokens (token,user_id,platform,updated_at) VALUES (?,?,?,now()) ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, platform = EXCLUDED.platform, updated_at = now()', token, userId, platform.slice(0, 20));
  }
  async unregister(userId: string, token?: string) {
    if (token) await this.db.run('DELETE FROM device_tokens WHERE token = ? AND user_id = ?', token, userId);
    else await this.db.run('DELETE FROM device_tokens WHERE user_id = ?', userId);
  }
  async tokens(userId: string): Promise<string[]> { return (await this.db.all<{ token: string }>('SELECT token FROM device_tokens WHERE user_id = ?', userId)).map((r) => r.token); }
  async deviceCount(): Promise<number> { return Number((await this.db.get<{ c: number }>('SELECT COUNT(*)::int c FROM device_tokens'))?.c ?? 0); }

  private async access(sa: Sa = this.sa!): Promise<string> {
    const cached = sa === this.sa;
    if (cached && this.tok && this.tok.exp > Date.now() + 60_000) return this.tok.v;
    const now = Math.floor(Date.now() / 1000);
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
    const sig = createSign('RSA-SHA256').update(unsigned).sign(sa.private_key).toString('base64url');
    const r = await this.http('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${unsigned}.${sig}` });
    if (!r.ok) throw new Error(`Google rejected the service account (HTTP ${r.status})`);
    const j = (await r.json()) as { access_token: string; expires_in: number };
    if (cached) this.tok = { v: j.access_token, exp: Date.now() + j.expires_in * 1000 };
    return j.access_token;
  }
  /** Checks a service account can get an FCM access token (no message is sent). */
  async testAuth(sa: Sa | null = this.sa): Promise<{ ok: boolean; message: string }> {
    if (!sa) return { ok: false, message: 'No service account saved' };
    try { await this.access(sa); return { ok: true, message: `Connected to Firebase project ${sa.project_id}` }; } catch (e) { return { ok: false, message: (e as Error).message }; }
  }

  /**
   * Sends to every device of these users; tokens FCM reports as unregistered are dropped. `tag` makes Android replace the
   * previous alert with the same tag (one notification per conversation instead of one per message).
   */
  async send(userIds: string[], m: PushMsg): Promise<number> {
    if (!this.sa || !userIds.length) return 0;
    let sent = 0;
    const at = await this.access();
    for (const u of new Set(userIds)) {
      for (const token of await this.tokens(u)) {
        const r = await this.http(`https://fcm.googleapis.com/v1/projects/${this.sa.project_id}/messages:send`, {
          method: 'POST', headers: { authorization: `Bearer ${at}`, 'content-type': 'application/json' },
          body: JSON.stringify({ message: { token, notification: { title: m.title, body: m.body }, data: m.data ?? {},
            android: { priority: 'HIGH', ...(m.tag ? { collapse_key: m.tag.slice(0, 60) } : {}), notification: { channel_id: 'alerts_bell', sound: 'bell', ...(m.tag ? { tag: m.tag } : {}) } } } }),
        });
        if (r.ok) sent++;
        else if (r.status === 404 || r.status === 400) await this.db.run('DELETE FROM device_tokens WHERE token = ?', token);
      }
    }
    return sent;
  }

  /**
   * Customer-app push through the same super-admin Firebase project (a customer app registered in that project, package
   * in.sourceeasy.customer). Used only when no separate customer service account is configured. 'gone' = drop the token.
   */
  async sendToken(token: string, m: { title: string; body: string; data: Record<string, string> }): Promise<'ok' | 'gone'> {
    if (!this.sa) throw new Error('push not configured');
    const r = await this.http(`https://fcm.googleapis.com/v1/projects/${this.sa.project_id}/messages:send`, {
      method: 'POST', headers: { authorization: `Bearer ${await this.access()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ message: { token, notification: { title: m.title, body: m.body }, data: m.data, android: { priority: 'HIGH', notification: { channel_id: 'customer_updates' } } } }),
    });
    if (r.status === 404 || r.status === 400) return 'gone';
    if (!r.ok) throw new Error(`fcm ${r.status}`);
    return 'ok';
  }
}
