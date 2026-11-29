/**
 * Firebase push (FCM) keys entered by the super admin in Settings → Push notifications (Firebase).
 * - Same storage pattern as the Cashfree keys (payment-settings.ts): AES-256-GCM, key derived from JWT_SECRET via HKDF with
 *   its own label; rows live in the provider-keyed payment_gateway_settings / payment_gateway_audit tables (provider 'firebase').
 * - The service-account JSON (private key) never goes back to the client; only the project, the account e-mail and who/when.
 * - google-services.json only holds public client identifiers; the staff app fetches them at runtime (GET /api/push/config)
 *   so no app rebuild is needed. Without a saved service account, FCM_SERVICE_ACCOUNT_JSON (env file) stays the fallback,
 *   and with neither, push is off and the app keeps its live stream + background service.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Db } from './db.js';
import type { FirebaseClientConfig, PushStore, Sa } from './push.js';

export const STAFF_APP_PACKAGE = 'com.sourceeasy.app';
const INFO = 'source-easy/push-settings/v1';
const keyOf = (root: string) => Buffer.from(hkdfSync('sha256', Buffer.from(root, 'utf8'), Buffer.from('source-easy-settings'), Buffer.from(INFO), 32));
const seal = (key: Buffer, plain: string) => {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1:${iv.toString('base64url')}:${c.getAuthTag().toString('base64url')}:${ct.toString('base64url')}`;
};
const unseal = (key: Buffer, sealed: string) => {
  const [v, iv, tag, ct] = sealed.split(':');
  if (v !== 'v1' || !iv || !tag || ct === undefined) throw new Error('bad ciphertext');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url')); d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
};

export class PushSettingsError extends Error { constructor(msg: string, public status = 400, public appCode = 'invalid') { super(msg); } }
const parseJson = (raw: unknown, what: string): any => {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  if (raw.length > 20_000) throw new PushSettingsError(`The ${what} is too large`);
  try { return JSON.parse(raw); } catch { throw new PushSettingsError(`The ${what} is not valid JSON`); }
};

/** Validates a Firebase service-account key (Project settings → Service accounts → Generate new private key). */
export function parseServiceAccount(raw: unknown): Sa | null {
  const j = parseJson(raw, 'service account JSON');
  if (!j) return null;
  if (j.type !== 'service_account' || typeof j.client_email !== 'string' || typeof j.private_key !== 'string' || typeof j.project_id !== 'string'
    || !j.private_key.includes('PRIVATE KEY')) throw new PushSettingsError('This is not a Firebase service account key (expected "type": "service_account" with a private key)', 400, 'serviceAccount');
  return { client_email: j.client_email, private_key: j.private_key, project_id: j.project_id };
}

/** Reads the staff app's entry from google-services.json (Project settings → Your apps → Android). */
export function parseGoogleServices(raw: unknown, pkg = STAFF_APP_PACKAGE): FirebaseClientConfig | null {
  const j = parseJson(raw, 'google-services.json');
  if (!j) return null;
  const projectId = j?.project_info?.project_id, sender = j?.project_info?.project_number;
  const clients: any[] = Array.isArray(j?.client) ? j.client : [];
  const c = clients.find((x) => x?.client_info?.android_client_info?.package_name === pkg);
  if (!projectId || !sender) throw new PushSettingsError('This is not a google-services.json file', 400, 'googleServices');
  if (!c) throw new PushSettingsError(`google-services.json has no Android app with package ${pkg}. Add that app in Firebase and download the file again.`, 400, 'googleServices');
  const appId = c?.client_info?.mobilesdk_app_id, apiKey = Array.isArray(c?.api_key) ? c.api_key[0]?.current_key : null;
  if (!appId || !apiKey) throw new PushSettingsError('google-services.json is missing the app id or API key', 400, 'googleServices');
  return { apiKey: String(apiKey), appId: String(appId), projectId: String(projectId), messagingSenderId: String(sender) };
}

export interface PushView {
  configured: boolean; source: 'settings' | 'env' | 'none'; projectId: string | null; serviceAccountEmail: string | null; clientConfigured: boolean;
  appId: string | null; updatedAt: string | null; updatedBy: string | null; unreadable: boolean; devices: number; packageName: string;
}

export class PushSettings {
  private key: Buffer;
  private unreadable = false;
  constructor(private db: Db, rootSecret: string, private push: PushStore, private log?: { warn: (o: unknown, m?: string) => void }) {
    if (!rootSecret || rootSecret.length < 32) throw new Error('A server secret of at least 32 characters is required to encrypt push keys');
    this.key = keyOf(rootSecret);
  }
  private row() { return this.db.get<any>("SELECT * FROM payment_gateway_settings WHERE provider = 'firebase'"); }
  async load() {
    const r = await this.row().catch(() => null);
    this.unreadable = false;
    let sa: Sa | null = this.push.envSa, client: FirebaseClientConfig | null = null;
    if (r?.secret_enc) {
      try {
        sa = JSON.parse(unseal(this.key, r.secret_enc)) as Sa;
        client = r.webhook_enc ? (JSON.parse(unseal(this.key, r.webhook_enc)) as FirebaseClientConfig) : null;
      } catch { this.unreadable = true; sa = this.push.envSa; client = null; this.log?.warn({ provider: 'firebase' }, 'saved push keys cannot be decrypted (server secret changed?)'); }
    }
    this.push.setConfig(sa, client);
  }
  async view(nameOf: (id: string | null) => string | null = () => null): Promise<PushView> {
    const r = await this.row().catch(() => null);
    const fromDb = !!r?.secret_enc && !this.unreadable;
    return {
      configured: this.push.enabled && !!this.push.client, source: fromDb ? 'settings' : this.push.envSa ? 'env' : 'none',
      projectId: this.push.projectId, serviceAccountEmail: fromDb ? r.secret_last4 : this.push.envSa?.client_email ?? null,
      clientConfigured: !!this.push.client, appId: this.push.client?.appId ?? null,
      updatedAt: r?.updated_at ?? null, updatedBy: nameOf(r?.updated_by ?? null), unreadable: this.unreadable,
      devices: await this.push.deviceCount().catch(() => 0), packageName: STAFF_APP_PACKAGE,
    };
  }
  /** Partial updates: an empty field keeps what is saved. Returns the audit detail (no secrets). */
  async save(b: { serviceAccountJson?: unknown; googleServicesJson?: unknown }, by: string) {
    const r = await this.row();
    const sa = parseServiceAccount(b.serviceAccountJson);
    const client = parseGoogleServices(b.googleServicesJson);
    let curSa: Sa | null = null, curClient: FirebaseClientConfig | null = null;
    try { curSa = r?.secret_enc ? JSON.parse(unseal(this.key, r.secret_enc)) : null; curClient = r?.webhook_enc ? JSON.parse(unseal(this.key, r.webhook_enc)) : null; } catch { /* re-enter */ }
    const nextSa = sa ?? curSa, nextClient = client ?? curClient;
    if (!nextSa) throw new PushSettingsError('Paste the Firebase service account JSON', 400, 'serviceAccount');
    if (nextClient && nextClient.projectId !== nextSa.project_id) throw new PushSettingsError(`google-services.json is for project ${nextClient.projectId} but the service account is for ${nextSa.project_id}`, 400, 'project');
    await this.db.run(`INSERT INTO payment_gateway_settings (provider, mode, app_id, secret_enc, secret_last4, webhook_enc, webhook_last4, updated_by, updated_at)
      VALUES ('firebase','production',?,?,?,?,?,?,now()) ON CONFLICT (provider) DO UPDATE SET app_id = EXCLUDED.app_id, secret_enc = EXCLUDED.secret_enc,
      secret_last4 = EXCLUDED.secret_last4, webhook_enc = EXCLUDED.webhook_enc, webhook_last4 = EXCLUDED.webhook_last4, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      nextSa.project_id, seal(this.key, JSON.stringify(nextSa)), nextSa.client_email, nextClient ? seal(this.key, JSON.stringify(nextClient)) : null, nextClient?.appId?.slice(-4) ?? null, by);
    const detail = { projectId: nextSa.project_id, serviceAccountReplaced: !!sa, googleServicesReplaced: !!client };
    await this.audit(r ? 'UPDATED' : 'CREATED', by, detail);
    await this.load();
    return detail;
  }
  async clear(by: string) {
    const n = await this.db.run("DELETE FROM payment_gateway_settings WHERE provider = 'firebase'");
    if (n) await this.audit('CLEARED', by, {});
    await this.load();
    return !!n;
  }
  async test(b: { serviceAccountJson?: unknown }, by: string, sendToMe: boolean) {
    const sa = parseServiceAccount(b.serviceAccountJson);
    const res = await this.push.testAuth(sa ?? undefined);
    let sent: number | null = null;
    if (res.ok && sendToMe && !sa) {
      sent = await this.push.send([by], { title: 'Source Easy', body: 'Test push from Settings: push notifications work on this phone.', data: { kind: 'TEST' }, tag: 'se-test' }).catch(() => 0);
    }
    await this.audit('TESTED', by, { ok: res.ok, sent });
    return { ...res, sent };
  }
  async audit(action: string, by: string | null, detail: Record<string, unknown>) {
    await this.db.run("INSERT INTO payment_gateway_audit (provider, action, actor_id, detail) VALUES ('firebase',?,?,?)", action, by, JSON.stringify(detail));
  }
  async history(limit = 20) { return this.db.all<any>("SELECT action, actor_id, detail, at FROM payment_gateway_audit WHERE provider = 'firebase' ORDER BY at DESC, id DESC LIMIT ?", limit); }
}

/** Admin routes (super admin only) + the app's runtime client config (any signed-in staff). Mounted inside the staff auth plugin. */
export function registerPushSettings(api: FastifyInstance, st: PushSettings, push: PushStore, nameOf: (id: string | null) => string | null) {
  const sa = (req: any) => { if (req.user?.role !== 'SUPER_ADMIN') throw new PushSettingsError('Only the super admin can manage push keys', 403, 'forbidden'); return req.user.id as string; };
  const out = async () => ({ data: await st.view(nameOf), history: (await st.history()).map((h) => ({ action: h.action, by: nameOf(h.actor_id), at: h.at, detail: h.detail })) });
  const wrap = (f: (req: any) => Promise<unknown>) => async (req: any, reply: any) => {
    try { return await f(req); } catch (e) { if (e instanceof PushSettingsError) return reply.code(e.status).send({ error: e.message, code: e.appCode }); throw e; }
  };
  api.get('/api/settings/push', wrap(async (req) => { sa(req); return out(); }));
  api.put('/api/settings/push', wrap(async (req) => { const by = sa(req); await st.save(req.body ?? {}, by); return out(); }));
  api.post('/api/settings/push/test', wrap(async (req) => { const by = sa(req); return { data: await st.test(req.body ?? {}, by, req.body?.sendToMe === true) }; }));
  api.delete('/api/settings/push', wrap(async (req) => {
    const by = sa(req); if (req.query?.confirm !== '1') throw new PushSettingsError('Please confirm: this removes the saved Firebase keys', 400, 'confirm');
    await st.clear(by); return out();
  }));
  // Public Firebase identifiers for the staff app (not secrets; the same values ship inside any FCM app).
  api.get('/api/push/config', async (req) => {
    const c = push.enabled ? push.client : null;
    return { data: c ? { enabled: true, ...c } : { enabled: false } };
  });
}
