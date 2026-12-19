/** Customer portal client. Its own token (separate from the staff session) and only /api/portal/* endpoints. */
export interface PortalMe { name: string; phone: string; email: string | null; mustChangePassword: boolean; company: string | null; city: string | null }
export interface PortalFile { id: string; name: string; mime: string; size: number; createdAt: string }
export interface PortalQuote { id: string; label: string; product: string; status: 'SENT' | 'ACCEPTED' | 'REJECTED'; sentAt: string | null; decidedAt: string | null;
  qty: number | null; unitPrice: number | null; currency: string; total: number; moq: string | null; leadTime: string | null; validity: string | null; pdfUrl: string; canDecide: boolean }
export interface PortalOrder { id: string; product: string; qty: number; value: number; currency: string; paymentStatus: string; createdAt: string;
  shipment: { reference: string; status: string; mode: string | null; etd: string | null; eta: string | null; tracking: string | null; container: string | null; deliveredAt: string | null } | null }
export interface PortalFlowStep { key: string; label: string; state: 'done' | 'current' | 'upcoming'; at: string | null }
export interface PortalFlow { steps: PortalFlowStep[]; outcome: 'cancelled' | 'rejected' | null }
export interface PortalRequest { id: string; type: 'SOURCING'; reference: string | null; product: string | null; quantity: number | null; unit: string | null; createdAt: string;
  stage: string; stageIndex: number; closed: boolean; quotesWaiting: number; workflow?: PortalFlow;
  deliveryCity?: string | null; message?: string | null; targetPrice?: { amount: number; currency: string } | null;
  files?: PortalFile[]; quotes?: PortalQuote[]; orders?: PortalOrder[]; timeline?: { at: string; kind: string; text: string }[]; manufacturer?: PortalManufacturer | null }
/** Manufacturer details Source Easy chose to share on this request (only the fields staff picked). */
export interface PortalManufacturer { details: { field: string; label: string; value: string }[]; sharedAt: string }
export type PortalTarget = { kind: 'request' | 'premium' | 'shipping' | 'support' | 'home'; id: string | null };
export interface PortalNotification { id: string; template: string; title: string; body: string; reference: string | null; target: PortalTarget; link: string; createdAt: string; read: boolean }
export type DashCardLink = { filter: 'open' | 'action' | 'quotes' | 'orders' | 'ships'; target: PortalTarget | null };
export interface PortalDashboard {
  summary: { openRequests: number; awaitingAction: number; quotesToReview: number; ordersInProgress: number; shipments: number };
  cardLinks: Record<'openRequests' | 'awaitingAction' | 'quotesToReview' | 'ordersInProgress' | 'shipments', DashCardLink>;
  actionNeeded: { kind: string; title: string; detail: string; reference: string | null; target: PortalTarget; at: string | null }[];
  activity: { at: string; text: string; reference: string | null; target: PortalTarget }[];
  premium: { id: string; reference: string; product: string; status: string; statusLabel: string; paymentStatus: 'FREE' | 'PAID' | 'DUE' | 'REFUNDED' | 'CANCELLED'; createdAt: string }[];
  unread: number;
}
export interface PortalTracking { stage: string; carrier: string | null; tracking: string | null; container: string | null; etd: string | null; eta: string | null; deliveredAt: string | null; shipmentRef: string | null }
export interface PortalFreightQuote { id: string; label: string; version: number; amount: number; currency: string; mode: string | null; incoterm: string | null; transit: string | null; validUntil: string | null;
  note: string | null; status: 'SENT' | 'ACCEPTED' | 'REJECTED' | 'WITHDRAWN'; createdAt: string; decidedAt: string | null; canDecide: boolean }
export interface PortalShipping { id: string; type: 'SHIPPING'; reference: string; kind: 'SOURCED' | 'FREIGHT_ONLY'; serviceType?: 'STANDARD' | 'CHINA_DROP_SHIP'; dropShip?: PortalDropShip; status: string; goods: string; quantity: number | null; unit: string | null;
  destCity: string | null; createdAt: string; leadReference: string | null; quoteWaiting: boolean; tracking: PortalTracking | null; canCancel: boolean; canReply: boolean; workflow?: PortalFlow;
  packages?: number | null; weightKg?: number | null; cbm?: number | null; shipperName?: string | null; shipperPhone?: string | null; pickupAddress?: string | null; pickupCity?: string | null;
  destAddress?: string | null; destPincode?: string | null; mode?: string | null; incoterm?: string | null; readyDate?: string | null; customerNote?: string | null; question?: string | null;
  freightQuotes?: PortalFreightQuote[]; files?: PortalFile[]; timeline?: { at: string; kind: string; text: string }[] }
export interface PortalWarehouseAddress { warehouseName: string; contactName: string; chineseAddress: string; englishAddress: string; cityProvince: string; postalCode: string; phone: string; markingInstructions: string }
export interface PortalChinaWarehouse { configured: boolean; warehouse: PortalWarehouseAddress | null; markingCode: string; notice: string | null }
export interface PortalDropShip { sourcePlatform: string | null; chinaTrackingNumber: string | null; chinaCourier: string | null; orderReference: string | null; markingCode: string; modePreference: string | null;
  warehouseReceivedAt: string | null; received: boolean; actualWeightKg: number | null; actualDimensionsCm: string | null; warehouseConfigured: boolean; warehouse: PortalWarehouseAddress | null; canUpdateTracking: boolean }
export interface PortalShippableOrder { id: string; leadReference: string | null; product: string; qty: number }
export interface PortalNotifyPrefs { email: boolean; push: boolean; emailAvailable: boolean; pushAvailable: boolean }
export class PortalHttpError extends Error { status: number; code?: string; constructor(msg: string, status: number, code?: string) { super(msg); this.status = status; this.code = code; } }

const KEY = 'se.portal.token';
export const portalToken = { get: () => localStorage.getItem(KEY), set: (t: string | null) => (t ? localStorage.setItem(KEY, t) : localStorage.removeItem(KEY)) };

export class PortalApi {
  onAuthError: () => void = () => {};
  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const t = portalToken.get();
    const isForm = body instanceof FormData;
    const res = await fetch(`/api/portal${path}`, { method, cache: 'no-store',
      headers: { ...(t ? { authorization: `Bearer ${t}` } : {}), ...(body !== undefined && !isForm ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body) });
    const j = await res.json().catch(() => ({}));
    if (res.status === 401) { this.onAuthError(); throw new PortalHttpError(j.error ?? 'Please sign in again', 401); }
    if (!res.ok) throw new PortalHttpError(j.error ?? `Something went wrong (${res.status})`, res.status, j.code);
    return j as T;
  }
  async login(phone: string, password: string) {
    const res = await fetch('/api/portal/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone, password }) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new PortalHttpError(j.error ?? 'Sign-in failed', res.status);
    portalToken.set(j.token); return j as { token: string; customer: { name: string; mustChangePassword: boolean } };
  }
  /** Clears the local token immediately and revokes the session on the server (best effort, fire-and-forget). */
  logout() {
    const t = portalToken.get(); portalToken.set(null);
    if (t) void fetch('/api/portal/me/logout', { method: 'POST', cache: 'no-store', keepalive: true, headers: { authorization: `Bearer ${t}` } }).catch(() => undefined);
  }
  me() { return this.call<{ data: PortalMe }>('GET', '/me').then((r) => r.data); }
  dashboard() { return this.call<{ data: PortalDashboard }>('GET', '/dashboard').then((r) => r.data); }
  notifications() { return this.call<{ data: { unread: number; chatUnread?: number; data: PortalNotification[] } }>('GET', '/notifications').then((r) => r.data); }
  /** Unread staff chat messages for the floating bubble (server-side, so it survives a reload). */
  supportUnread() { return this.call<{ data: { unread: number } }>('GET', '/support/unread').then((r) => r.data.unread); }
  readNotification(id: string) { return this.call<{ unread: number }>('POST', `/notifications/${encodeURIComponent(id)}/read`, {}); }
  readAllNotifications() { return this.call<{ unread: number }>('POST', '/notifications/read-all', {}); }
  async changePassword(currentPassword: string, newPassword: string) {
    const r = await this.call<{ token: string; data: PortalMe }>('POST', '/me/password', { currentPassword, newPassword }); portalToken.set(r.token); return r.data;
  }
  requests() { return this.call<{ data: PortalRequest[] }>('GET', '/requests').then((r) => r.data); }
  request(id: string) { return this.call<{ data: PortalRequest }>('GET', `/requests/${encodeURIComponent(id)}`).then((r) => r.data); }
  create(fd: FormData) { return this.call<{ data: PortalRequest }>('POST', '/requests', fd).then((r) => r.data); }
  accept(qid: string) { return this.call<{ data: PortalRequest }>('POST', `/quotes/${encodeURIComponent(qid)}/accept`, {}).then((r) => r.data); }
  reject(qid: string, reasonCode: string, reason: string) { return this.call<{ data: PortalRequest }>('POST', `/quotes/${encodeURIComponent(qid)}/reject`, { reasonCode, reason }).then((r) => r.data); }
  reasons() { return this.call<{ data: string[] }>('GET', '/reject-reasons').then((r) => r.data); }
  shippingList() { return this.call<{ data: PortalShipping[] }>('GET', '/shipping-requests').then((r) => r.data); }
  chinaWarehouse() { return this.call<{ data: PortalChinaWarehouse }>('GET', '/china-warehouse').then((r) => r.data); }
  updateDropTracking(id: string, b: { chinaTrackingNumber?: string; chinaCourier?: string; orderReference?: string }) { return this.call<{ data: PortalShipping }>('PATCH', `/shipping-requests/${encodeURIComponent(id)}/tracking`, b).then((r) => r.data); }
  shipping(id: string) { return this.call<{ data: PortalShipping }>('GET', `/shipping-requests/${encodeURIComponent(id)}`).then((r) => r.data); }
  createShipping(fd: FormData) { return this.call<{ data: PortalShipping }>('POST', '/shipping-requests', fd).then((r) => r.data); }
  replyShipping(id: string, fd: FormData) { return this.call<{ data: PortalShipping }>('POST', `/shipping-requests/${encodeURIComponent(id)}/reply`, fd).then((r) => r.data); }
  cancelShipping(id: string) { return this.call<{ data: PortalShipping }>('POST', `/shipping-requests/${encodeURIComponent(id)}/cancel`, {}).then((r) => r.data); }
  shippableOrders() { return this.call<{ data: PortalShippableOrder[] }>('GET', '/shippable-orders').then((r) => r.data); }
  /** Echoes exactly what the customer was shown; the server refuses (409 stale) if the quote changed since. */
  acceptFreight(q: Pick<PortalFreightQuote, 'id' | 'version' | 'amount' | 'currency'>) { return this.call<{ data: PortalShipping }>('POST', `/freight-quotes/${encodeURIComponent(q.id)}/accept`, { version: q.version, amount: q.amount, currency: q.currency }).then((r) => r.data); }
  rejectFreight(qid: string, reasonCode: string, reason: string) { return this.call<{ data: PortalShipping }>('POST', `/freight-quotes/${encodeURIComponent(qid)}/reject`, { reasonCode, reason }).then((r) => r.data); }
  greetings() { return this.call<{ data: import('../greetings/Banner').Greeting[] }>('GET', '/greetings?surface=PORTAL').then((r) => r.data); }
  /** Authenticated image → blob URL (portal greeting artwork is not public). */
  async blobUrl(path: string) {
    if (!path.startsWith('/api/portal/')) throw new PortalHttpError('Bad link', 400);
    const res = await fetch(path, { headers: { authorization: `Bearer ${portalToken.get()}` } });
    if (!res.ok) throw new PortalHttpError('Could not load', res.status);
    return URL.createObjectURL(await res.blob());
  }
  notificationPrefs() { return this.call<{ data: PortalNotifyPrefs }>('GET', '/me/notifications').then((r) => r.data); }
  setNotificationPrefs(p: { email?: boolean; push?: boolean }) { return this.call<{ data: PortalNotifyPrefs }>('PUT', '/me/notifications', p).then((r) => r.data); }
  freightPdf(qid: string) { return this.openPath(`/api/portal/freight-quotes/${encodeURIComponent(qid)}/pdf`); }
  /** Opens one of the customer's own uploads (fetched with the token, shown as a blob URL). */
  openFile(requestId: string, f: PortalFile, kind: 'requests' | 'shipping-requests' = 'requests') { return this.openPath(`/api/portal/${kind}/${encodeURIComponent(requestId)}/files/${encodeURIComponent(f.id)}`); }
  /** Opens an authenticated portal document (quote PDF, file) as a blob URL; never a public link. */
  async openPath(path: string) {
    if (!path.startsWith('/api/portal/')) throw new PortalHttpError('Bad link', 400);
    const res = await fetch(path, { headers: { authorization: `Bearer ${portalToken.get()}` } });
    if (!res.ok) throw new PortalHttpError('Could not open the file', res.status);
    const url = URL.createObjectURL(await res.blob()); window.open(url, '_blank', 'noopener'); setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
  /** Live "request changed" events for this customer's own requests (SSE over fetch, token in the header). */
  async stream(onChange: (id: string, type: string) => void, signal: AbortSignal) {
    const res = await fetch('/api/portal/stream', { headers: { authorization: `Bearer ${portalToken.get()}`, accept: 'text/event-stream' }, signal, cache: 'no-store' });
    if (res.status === 401) { this.onAuthError(); return; }
    if (!res.ok || !res.body) return;
    const rd = res.body.getReader(), dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { value, done } = await rd.read(); if (done) return;
      buf += dec.decode(value, { stream: true });
      let i; while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2); let ev = '', data = '';
        for (const line of block.split('\n')) { if (line.startsWith('event:')) ev = line.slice(6).trim(); else if (line.startsWith('data:')) data += line.slice(5).trim(); }
        if (ev === 'revoked') { this.onAuthError(); return; }
        if (ev === 'change' && data) { try { { const d = JSON.parse(data); onChange(d.id, d.type); }; } catch { /* ignore */ } }
        if (ev === 'notification') { try { onChange('', 'notification'); } catch { /* ignore */ } }
      }
    }
  }
}
