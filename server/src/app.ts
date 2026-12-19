import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import jwt from 'jsonwebtoken';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes, createHash, createHmac, randomUUID } from 'node:crypto';
import multipart from '@fastify/multipart';
import { RefCounter } from './refs.js';
import { diskOf, FILE_RE, inventory, KEY_RE, type StoredFile } from './storage.js';
import { MAX_FILES, MAX_STAFF_FILES, MAX_VIDEO_BYTES, UploadStore, kindFromField, isVideo, stripImageMetadata, type Staged, type Attachment, type FileKind } from './uploads.js';
import { capabilities, isRole, manageableRoles, sides, viewSides, fullView, type Role } from './roles.js';
import { PermStore, PERMISSIONS } from './permissions.js';
import { canRead, CHINA_LEAD_STATUSES, FILTERABLE, Forbidden, PLURAL_TO_OBJECT, readFilter, writeCheck, type Ctx, type ObjectName, type Rec } from './policy.js';
import type { Db } from './db.js';
import type { Bus } from './bus.js';
import { LeadStore } from './leads.js';
import { CustomerStore, BadCustomer, NO_STATS } from './customers.js';
import type { UserStore, User } from './users.js';
import { QuoteStore, QUOTE_STATUSES, cqTotals, quoteCarton, type Quote } from './quotes.js';
import { ChatStore, canAccessSupportInbox, canAccessDeskKind, canAccessSupplierEmail, isChinaRole } from './chat.js';
import { EmailChannel, emailConfigFromEnv, senderFromConfig, type EmailConfig, type MailSender } from './email-channel.js';
import { registerPublicEmail, registerStaffEmail } from './email-routes.js';
import { CustomRoleStore } from './custom-roles.js';
import { registerStaffChat } from './chat-routes.js';
import { SupportStore } from './support-chat.js';
import { Presence, CustomerPresence } from './presence.js';
import { registerPublicSupport, registerPortalSupport, registerStaffSupport, registerEmbedSupport } from './support-chat-routes.js';
import { DEFAULT_EMBED_ORIGINS, parseEmbedOrigins } from './support-embed.js';
import { OrderStore, INDIA_KEYS, CHINA_KEYS, type Order } from './orders.js';
import { freightQuotePdf, customerQuotePdf } from './pdf.js';
import { AvatarStore, BadImage, AVATAR_MAX_BYTES } from './avatars.js';
import { RejectStore, REJECT_REASONS } from './rejections.js';
import { registerManufacturerShare, ManufacturerShares } from './manufacturer-share.js';
import { Notifier, httpEmailFromEnv, customerFcmFromEnv, type TemplateKey, type NotifyTarget, type PushAdapter } from './notify.js';
import { GreetingStore, GreetingError, cleanGreeting, publishProblems, problemCodes, greetingDto, grKey, checkArtwork, GREETING_IMAGE_BYTES, SURFACES } from './greetings.js';
import { ShippingStore, SrError, cleanFields, CUSTOMER_FIELDS, SR_OPEN, SR_STAGES, STAGE_LABEL, srKey, type ShippingRequest,
  DROP_SHIP, isDropShip, markingCodeFor, cleanDropShip, readWarehouse, writeWarehouse, cleanWarehouse, warehouseConfigured } from './shipping.js';
import { ShipmentStore, SHIP_CHINA_KEYS, SHIP_INDIA_KEYS, CHINA_SHIP_STATUS, INDIA_SHIP_STATUS, shipRank, type Shipment } from './shipments.js';
import { PushStore } from './push.js';
import { PushSettings, registerPushSettings } from './push-settings.js';
import { MailStore, DEFAULT_SETTINGS as MAIL_DEFAULTS, type MailSettings } from './mail.js';
import { MailService, loginEmailHtml } from './mail-service.js';
import { registerMail } from './mail-routes.js';
import type { ImapFactory, MailSmtpFactory } from './mail-providers.js';
import { otpEmail } from './otp.js';
import { AssignStore, type Assignment, type Office, type NotifKind } from './assign.js';
import { WorkflowStore, warnAt, type LeadEvent, type EventKind, type Vis } from './workflow.js';
import { PortalStore, PortalError, loginView, tempPassword, customerStage, sourcingFlow, freightFlow, PORTAL_MIN_PASSWORD, type CustomerUser } from './portal.js';
import { phoneKey } from './customers.js';
import { AiSearch, loadAiConfig, registerAiSearch, registerAiSearchAdmin, type AiSearchDeps } from './ai-search.js';
import { ownerKey, registerPublicCatalog, registerStaffCatalog, registerPortalCatalog, marketplaceTeamAllowed, supplierAllowed, CatalogStore, isActiveMember } from './catalog.js';
import { SupplierAccountStore } from './supplier-accounts.js';
import { registerPublicSupplier, registerStaffSupplier } from './supplier-routes.js';
import { registerCatalogSeo } from './catalog-seo.js';
import { registerPublicTrendingVideos, registerStaffTrendingVideos } from './trending-videos.js';
import { OtpService, otpConfigFromEnv, emailOtpFromEnv, smsOtpFromEnv } from './otp.js';
import { registerCustomerSignup } from './customer-register.js';
import { Cashfree, cashfreeConfigFromEnv } from './cashfree.js';
import { Razorpay, razorpayConfigFromEnv } from './razorpay.js';
import { PaymentSettings, registerGatewayAdmin } from './payment-settings.js';
import { IntegrationSettings, registerIntegrationsAdmin, buildMailer, otpSenderFromMailer, emailAdapterFromMailer, smsSenderFrom, supportConfigFrom, aiOverrideFrom, type IntegrationDeps } from './integrations.js';
import { registerPublicPremium, registerPortalPremium, registerStaffPremium, paymentsFor, customerStatusLabel, type PremiumDeps } from './premium-sourcing.js';
import { syncSourcingDrafts, backfillSourcingDrafts, repairSourcingDrafts, linkSourcingDraftSuppliers } from './catalog-from-sourcing.js';
import { recordEnquiryEvent } from './catalog-engagement.js';

export interface AppOptions {
  /** TESTS ONLY: re-open the old anonymous enquiry endpoints. Production keeps every sourcing / shipping / quote request behind an approved customer login. */
  allowAnonymousRequests?: boolean;
  db: Db;
  bus: Bus;
  users: UserStore;
  jwtSecret: string;
  jwtTtl?: string;
  /** Customer portal token lifetime (default 12h). */
  portalTtl?: string;
  /** Customer notifications (email + customer-app push). Defaults to env-configured adapters, which stay disabled without config. */
  notifier?: Notifier;
  webDir?: string;
  push?: PushStore;
  backupLinks?: { label: string; url: string }[];
  logger?: boolean;
  /** Private folder for enquiry attachments (default: in-memory temp dir for tests). */
  uploadsDir?: string;
  /** Persistent folder holding source-easy.apk + version.json (published by infra/app-servers/publish-apk.sh). */
  downloadsDir?: string;
  /** Clock for SLA (tests). */
  now?: () => number;
  /** SLA checker interval in ms (default 30 s; 0 = off, call app.slaTick() manually). */
  slaTickMs?: number;
  /** Email channel config + sender (tests). Default: from env, disabled unless configured. */
  emailConfig?: EmailConfig;
  emailSender?: MailSender;
  /** Unread-chat email digest interval in ms (default 5 min; 0 = off). */
  emailTickMs?: number;
  /** Cross-origin support-chat embed allowlist, "origin=site,..." (default: env SUPPORT_EMBED_ORIGINS, else fortuneengineering.in). */
  supportEmbedOrigins?: string;
  /** AI search (RAG). Default: env-configured (AI_SEARCH_ENABLED, OPENROUTER_*), disabled without a key. Tests inject config + a mocked fetch. */
  aiSearch?: Pick<AiSearchDeps, 'config' | 'env' | 'fetch'>;
  /** Registration one-time codes (tests inject a service with mock senders). Default: from env, disabled unless configured. */
  otp?: OtpService;
  /** Super-admin Integrations (email/SMS/support email/AI). Tests inject a mocked fetch and a fake SMTP transport. */
  integrations?: Pick<IntegrationDeps, 'fetch' | 'smtp'>;
  /** In-app mailbox (tests inject fake IMAP / SMTP). `worker: false` = no background polling (call app.mailService.tick()). */
  mail?: { imap?: ImapFactory; smtp?: MailSmtpFactory; worker?: boolean; sentCheckDelayMs?: number };
  /** Cashfree payment gateway (tests inject a mocked fetch). Default: from env, disabled without keys. */
  cashfree?: Cashfree;
  /** Razorpay payment gateway (tests inject a mocked fetch). Default: from env, disabled without keys. */
  razorpay?: Razorpay;
}

declare module 'fastify' { interface FastifyRequest { user?: User; customer?: CustomerUser } interface FastifyInstance { slaTick: () => Promise<{ warn: number; breach: number }>; emailChannel?: EmailChannel } }

export async function buildApp(o: AppOptions) {
  const app = Fastify({ logger: o.logger ?? false, trustProxy: true, bodyLimit: 1 << 20 });
  const refs = new RefCounter(o.db);
  const leadDb = new LeadStore(o.db);
  /** Next shared lead reference (atomic counter in PostgreSQL). */
  const nextRef = () => refs.next();
  // Another API process changed a user (or a token was revoked): reload, and close that user's live streams if revoked.
  const revokeSubs = new Map<string, Set<() => void>>();
  o.users.onChange = (id) => { void o.bus.publish('se:revoke', { id, v: o.users.tokenVersion(id) ?? null, pid: process.pid }).catch(() => undefined); };
  o.bus.subscribe('se:revoke', (m: { id: string; v: number | null; pid: number }) => {
    void (async () => {
      if (m.pid !== process.pid) await o.users.reload();
      const u = o.users.byId(m.id);
      for (const f of revokeSubs.get(m.id) ?? []) f();
    })().catch(() => undefined);
  });

  // ---- Lead ownership (raisedBy / assignedTo) + notifications ----
  const assign = new AssignStore(o.db, o.bus);
  const push = o.push ?? new PushStore(o.db);
  const KIND_EN: Record<string, string> = { CUSTOMER_REGISTRATION: 'New customer registration', CHAT_MESSAGE: 'New chat message', ORDER_UPDATE: 'Order updated', ORDER_SHIPPED: 'Order shipped', SHIPMENT_UPDATE: 'Shipment updated', ORDER_NEW: 'New order', ASSIGNED: 'Lead assigned to you', QUEUE: 'New lead in queue', RETURNED: 'Lead returned', QUOTE_ACCEPTED: 'Quote accepted', QUOTE_REJECTED: 'Quote rejected', LEAD_CLOSED: 'Lead closed', LEAD_COMPLETED: 'Lead completed', FOLLOW_UP: 'Follow-up due', REVISE_REQUESTED: 'Revision requested', SENT_BACK: 'Sent back — needs info', INFO_PROVIDED: 'Info added — lead re-sent', QUOTE_REVISED: 'Quote revised', SLA_WARN: 'SLA warning', SLA_BREACH: 'SLA breached', PRIORITY: 'Priority changed', LOGIN_REQUEST: 'Customer portal login requested', PORTAL_REQUEST: 'New request from customer portal', SHIP_REQUEST: 'New shipping request', SHIP_REQUEST_UPDATE: 'Shipping request updated', SHIP_SLA_WARN: 'Shipping request SLA warning', SHIP_SLA_BREACH: 'Shipping request SLA breached', SHIP_READY: 'Shipping request ready to book', PREMIUM_PAID: 'Source a product request paid', PREMIUM_NEW: 'New Source a product request' };
  // Push (FCM) is configured at runtime by the super admin (Settings → Push notifications); a no-op until then.
  const pushSettings = new PushSettings(o.db, o.jwtSecret, push, app.log);
  await pushSettings.load();
  assign.onNotify = (ids, n) => {
    if (!push.enabled) return;
    void (async () => {
      const det = n.detail ? ` — ${String(n.detail).replace(/^(production|ship|payment):/, '').replace(/_/g, ' ')}` : '';
      const title = `${KIND_EN[n.kind] ?? 'Source Easy'}${n.leadRef ? ` · ${n.leadRef}` : ''}`;
      // One alert per conversation on the phone (newer messages replace the older alert).
      const tag = n.conversationId ? `se-chat-${n.conversationId}` : `se-${n.id}`;
      const data = { id: n.id, leadId: n.leadId ?? '', kind: n.kind, conversationId: n.conversationId ?? '' };
      // Privacy: China-side users get the SE reference + product only (same as their in-app system notifications).
      const china = ids.filter((id) => { const u = o.users.byId(id); return !!u && isChinaRole(u.role); });
      const rest = ids.filter((id) => !china.includes(id));
      if (rest.length) await push.send(rest, { title, body: `${n.product ?? ''}${det}${n.byName ? ` (${n.byName})` : ''}`.trim() || 'Source Easy', data, tag });
      if (china.length) await push.send(china, { title: `Source Easy${n.leadRef ? ` · ${n.leadRef}` : ''}`, body: n.product || 'Source Easy', data, tag });
    })().catch((e) => app.log.warn(e, 'push failed'));
  };
  const quotes = new QuoteStore(o.db);
  const customers = new CustomerStore(o.db);
  const orders = new OrderStore(o.db);
  const ships = new ShipmentStore(o.db);
  const srs = new ShippingStore(o.db);
  const rejects = new RejectStore(o.db);
  /** Shipment fields from the customer quote (falls back to China's shipping offer). */
  const shipFrom = (q: Quote | null) => ({ mode: q?.cq?.shipMode ?? q?.shipMode ?? null, incoterm: q?.cq?.shipTerm ?? q?.shipTerm ?? null,
    port: q?.cq?.port ?? q?.shipPort ?? null, transit: q?.cq?.transit ?? q?.shipTransit ?? null });
  const orderShipStatus = (x: Order) => (x.indiaStatus !== 'NONE' && x.indiaStatus ? x.indiaStatus : x.production === 'SHIPPED' ? 'IN_TRANSIT' : 'PENDING');
  const shipFor = async (x: Order) => (await ships.byOrder(x.id)) ?? ships.create({ orderId: x.id, leadId: x.leadId, leadRef: x.leadRef, ...shipFrom(await quotes.get(x.quoteId)),
    tracking: x.tracking, container: x.container, etd: x.etd, eta: x.eta, status: orderShipStatus(x), createdAt: x.createdAt });
  // Every order has its shipment.
  for (const x of (await orders.all()).reverse()) await shipFor(x);
  const wf = new WorkflowStore(o.db, o.now ?? Date.now);
  const portal = new PortalStore(o.db, o.jwtSecret, o.portalTtl ?? '12h');
  const notifier = o.notifier ?? new Notifier(o.db, httpEmailFromEnv(), customerFcmFromEnv());
  const greetings = new GreetingStore(o.db);
  const mfrShares = new ManufacturerShares(o.db);
  notifier.onInApp = (customerUserId) => { void o.bus.publish('se:data', { type: 'customer-notif', customerUserId, at: Date.now() }).catch(() => undefined); };
  /** Enqueue a customer notification only for an active portal login that OWNS the subject (lead shared to it, or its own shipping request). */
  // Customer-app push: a separate customer service account (env) if set, else the super admin's Firebase project
  // (Settings → Push notifications) with the customer app registered in it. Disabled until one exists.
  if (!notifier.push.enabled && !o.notifier) {
    const viaSettings: PushAdapter = { get enabled() { return push.enabled; }, send: (token, m) => push.sendToken(token, m) };
    notifier.push = viaSettings;
  }
  /** Enqueue a customer notification only for an active portal login that OWNS the subject (lead shared to it, or its own shipping request). */
  const notifyCustomer = async (customerId: string | null | undefined, t: TemplateKey, vars: Record<string, unknown>, dedupe: string, target?: NotifyTarget | null, inAppDedupe?: string) => {
    if (!customerId) return;
    const us = await o.db.all('SELECT id, name FROM customer_users WHERE customer_id = ? AND active', customerId);
    for (const u of us) await notifier.enqueue(u.id, t, { name: u.name, ...vars }, `${dedupe}${us.length > 1 ? `:${u.id}` : ''}`, target, inAppDedupe ? `${inAppDedupe}${us.length > 1 ? `:${u.id}` : ''}` : undefined);
    if (us.length) void notifier.dispatch().catch(() => undefined);
  };
  /** Lead events that come back to the customer (only customer-visible ones; INDIA/CHINA-only events never notify). */
  const LEAD_NOTIFY: Partial<Record<string, TemplateKey>> = { CQ_SENT: 'QUOTE_READY', ORDER_CREATED: 'ORDER_CONFIRMED', SHIPPED: 'SHIPPED', COMPLETED: 'DELIVERED',
    CQ_REVERTED: 'QUOTE_REOPENED', ORDER_CANCELLED: 'ORDER_CANCELLED', LEAD_CLOSED: 'REQUEST_CLOSED', CLOSED_PERMANENT: 'REQUEST_CLOSED', ORDER_UPDATE: 'ORDER_UPDATE', SHIPMENT_UPDATE: 'ORDER_UPDATE' };
  const SHIP_WORDS: Record<string, string> = { BOOKED: 'shipment booked', IN_TRANSIT: 'in transit', ARRIVED: 'arrived at port', CUSTOMS: 'in customs', CLEARED: 'customs cleared', OUT_FOR_DELIVERY: 'out for delivery', DELIVERED: 'delivered' };
  const PROD_WORDS: Record<string, string> = { IN_PRODUCTION: 'in production', READY: 'ready to ship' };
  const notifyLead = async (leadId: string, kind: string, data: Record<string, unknown>, vis: string = 'ALL') => {
    const t = LEAD_NOTIFY[kind]; if (!t || vis !== 'ALL') return;
    const r = await o.db.get('SELECT customer_id, lead_ref FROM leads WHERE id = ? AND portal_customer_id = customer_id', leadId); if (!r) return;
    const n = Number(data.n);
    let label = Number.isInteger(n) && n > 0 ? `${r.lead_ref}-Q${n}` : r.lead_ref, key = Number.isInteger(n) ? String(n) : '';
    if (kind === 'ORDER_UPDATE') {
      const prod = String((data.fields as any)?.production ?? '').toUpperCase();
      if (!prod || !PROD_WORDS[prod]) return; // only production stage changes reach the customer (never prices, payments or notes)
      label = `production ${PROD_WORDS[prod]}`; key = prod;
    }
    if (kind === 'SHIPMENT_UPDATE') { const st = String(data.status ?? '').toUpperCase(); if (!SHIP_WORDS[st] || st === 'DELIVERED') return; label = SHIP_WORDS[st]; key = st; }
    if (kind === 'CQ_SENT' || kind === 'CQ_REVERTED') key = `${key}:${Date.now()}`; // a re-sent / reopened quote notifies again
    await notifyCustomer(r.customer_id, t, { reference: r.lead_ref, label }, `${leadId}:${kind}:${key}`, { kind: 'request', id: leadId });
  };
  const officeOf = (r: Role): Office | null => (r.startsWith('INDIA') ? 'INDIA' : r.startsWith('CHINA') ? 'CHINA' : null);
  const staffOf = (office: Office) => o.users.list().filter((u) => u.active && officeOf(u.role) === office);
  const bad = (msg: string, status = 400) => Object.assign(new Error(msg), { status });
  /** No India owner yet (typically a public website enquiry): nobody raised it and no India member holds it. */
  const noIndiaOwner = (rec: Rec, a: Assignment | null | undefined) => !a?.raisedBy && !((a?.ownerOffice ?? 'INDIA') === 'INDIA' && a?.assignedTo) && !['CLOSED', 'LOST', 'COMPLETED', 'DELIVERED'].includes(String(rec.status));
  /** Adds raisedBy/assignedTo (+ names) to a filtered lead. Only staff names/ids, never customer data. */
  const decorate = async (rec: Rec, a: Assignment | null | undefined, names: Map<string, string>) => ({
    ...rec, raisedBy: a?.raisedBy ?? null, raisedByName: (a?.raisedBy && names.get(a.raisedBy)) || null,
    assignedTo: a?.assignedTo ?? null, assignedToName: (a?.assignedTo && names.get(a.assignedTo)) || null,
    ownerOffice: a?.ownerOffice ?? (rec.assignedOffice === 'CHINA' ? 'CHINA' : 'INDIA'),
    unassignedIndia: noIndiaOwner(rec, a),
    rejection: rec.id ? await rejects.summary(String(rec.id), names) : null,
    priority: await wf.priority(String(rec.id)), sla: await slaView(String(rec.id), names),
    ...(await leadMetaView(rec, names)),
  });
  const leadMetaView = async (rec: Rec, names: Map<string, string>) => {
    const m = rec.id ? await wf.meta(String(rec.id)) : null;
    if (!m) return {};
    const sb = m.sendBack;
    return { sendBack: sb ? { side: sb.side, note: sb.note, at: sb.at, byName: (sb.by && names.get(sb.by)) || null, quoteId: sb.quoteId } : null, ...(m.closedAt ? { status: 'CLOSED', closedAt: m.closedAt, closedByName: (m.closedBy && names.get(m.closedBy)) || null } : {}),
      followUp: m.followUp, createdFromRef: m.fromRef, createdFromId: m.fromId };
  };
  const slaView = async (leadId: string, names?: Map<string, string>) => {
    const c = await wf.clock(leadId);
    return c ? { office: c.office, startedAt: c.startedAt, dueAt: c.dueAt, breached: c.breached, assignee: c.assignee, assigneeName: (c.assignee && names?.get(c.assignee)) || null } : null;
  };
  const actorOf = (u: User | null) => (u ? { id: u.id, name: u.name, office: officeOf(u.role) ?? ('ADMIN' as const) } : null);
  /** Log a timeline event. */
  const ev = async (leadId: string, kind: EventKind, actor: User | null, data: Record<string, unknown> = {}, vis: Vis = 'ALL') => {
    const r = await wf.log(leadId, kind, actorOf(actor), data, vis);
    await notifyLead(leadId, kind, data, vis).catch(() => undefined);
    return r;
  };
  const userNames = () => new Map(o.users.list().map((u) => [u.id, u.name]));
  /**
   * Hands a lead to an office. `to` = specific member, null = office queue, undefined = default
   * (China: queue; India: the India member who raised it, else queue). Notifies the new owner, or the office admins for a queue.
   */
  /** India members + the super admin can own a returned lead; a raiser must be one of them and active. */
  const indiaOwner = (u: User | null | undefined) => !!u && u.active && (officeOf(u.role) === 'INDIA' || u.role === 'SUPER_ADMIN');
  /** Who hears about an unowned India/China lead: that office's admins, plus the super admin(s). */
  const queueWatchers = (office: Office) => o.users.list().filter((u) => u.active && (u.role === 'SUPER_ADMIN' || (officeOf(u.role) === office && u.role.endsWith('ADMIN')))).map((u) => u.id);
  const handoff = async (lead: Rec, actor: User | null, office: Office, to: string | null | undefined, why?: { kind: NotifKind; detail?: string | null }) => {
    const leadId = String(lead.id), prev = await assign.get(leadId);
    if (to) {
      const u = o.users.byId(to);
      if (!u || !u.active || (officeOf(u.role) !== office && !(office === 'INDIA' && u.role === 'SUPER_ADMIN'))) throw bad(`Assignee must be an active ${office} staff member`);
    }
    // Remember who raised the lead when nobody was recorded (public enquiries, older leads):
    // the India member/super admin who sends it to China, or the India member it gets assigned to.
    if (!prev?.raisedBy) {
      const by = office === 'CHINA' && indiaOwner(actor) ? actor!.id : office === 'INDIA' && to ? to : null;
      if (by) await assign.set(leadId, { raisedBy: by });
    }
    if (to === undefined) {
      const r = prev?.raisedBy ? o.users.byId(prev.raisedBy) : null;
      to = office === 'INDIA' && indiaOwner(r) ? r!.id : null;
    }
    const returned = office === 'INDIA' && prev?.ownerOffice === 'CHINA';
    // Any move to the other office closes an open send-back request held by this office.
    { const sb = (await wf.meta(leadId)).sendBack; if (sb && sb.side !== office) await wf.setSendBack(leadId, null); }
    const changed = prev?.ownerOffice !== office || (prev?.assignedTo ?? null) !== to;
    await assign.set(leadId, { ownerOffice: office, assignedTo: to });
    if (changed) {
      const toName = to ? o.users.byId(to)?.name ?? null : null;
      await ev(leadId, returned ? 'RETURNED' : prev?.ownerOffice === office ? 'REASSIGNED' : !to ? 'QUEUED' : 'ASSIGNED', actor, { office, to: toName });
      // Each handoff to another office starts that office's SLA clock; a reassignment within the office keeps it running.
      if (prev?.ownerOffice !== office || (await wf.clock(leadId))) await wf.start(leadId, office, to);
    }
    if (changed || why) {
      const recips = (to ? [to] : queueWatchers(office)).filter((id) => id !== actor?.id);
      await assign.notify(recips, { leadId, leadRef: (lead.leadRef as string) ?? null, product: (lead.productInterest as string) ?? null,
        kind: why?.kind ?? (!to ? 'QUEUE' : returned ? 'RETURNED' : 'ASSIGNED'), office, byName: actor?.name ?? null, detail: why?.detail ?? null });
    }
    await liveData({ type: 'lead', id: leadId, leadId, at: Date.now() });
  };
  const stopClock = (leadId: string, office?: Office) => wf.stop(leadId, office);
  /** SLA watcher: 80% → the clock's assignee (or the office queue watchers); breach → office admins + super admin (+ assignee), logged on the timeline. */
  let srSlaTick: () => Promise<{ warn: number; breach: number }> = async () => ({ warn: 0, breach: 0 });
  const slaTick = async () => {
    const { warn, breach } = await wf.tick();
    const sr = await srSlaTick().catch(() => ({ warn: 0, breach: 0 }));
    for (const [c, kind] of [...warn.map((c) => [c, 'SLA_WARN'] as const), ...breach.map((c) => [c, 'SLA_BREACH'] as const)]) {
      const lead = await leadDb.get(c.leadId);
      if (!lead) { await wf.forgetLead(c.leadId); continue; }
      const owner = c.assignee && o.users.byId(c.assignee)?.active ? [c.assignee] : [];
      const sa = o.users.list().filter((u) => u.active && u.role === 'SUPER_ADMIN').map((u) => u.id);
      const recips = kind === 'SLA_WARN' ? [...new Set([...(owner.length ? owner : queueWatchers(c.office)), ...sa])] : [...new Set([...queueWatchers(c.office), ...owner])];
      if (kind === 'SLA_BREACH') await wf.log(c.leadId, 'SLA_BREACH', null, { office: c.office, dueAt: c.dueAt, assignee: (c.assignee && o.users.byId(c.assignee)?.name) || null, priority: c.priority });
      await assign.notify(recips, { leadId: c.leadId, leadRef: (lead.leadRef as string) ?? null, product: (lead.productInterest as string) ?? null, kind, office: c.office, byName: null });
    }
    for (const f of await wf.dueFollowUps()) {
      const lead = await leadDb.get(f.leadId); if (!lead) continue;
      const a = await assign.get(f.leadId);
      const recips = [...new Set([f.by, a?.raisedBy, a?.ownerOffice === 'INDIA' ? a?.assignedTo : null].filter((x): x is string => !!x && !!o.users.byId(x)?.active))];
      await wf.log(f.leadId, 'FOLLOW_UP_DUE', null, { date: f.date });
      if (recips.length) await assign.notify(recips, { leadId: f.leadId, leadRef: (lead.leadRef as string) ?? null, product: (lead.productInterest as string) ?? null, kind: 'FOLLOW_UP', office: 'INDIA', byName: null, detail: f.date });
    }
    return { warn: warn.length + sr.warn, breach: breach.length + sr.breach };
  };
  const tickMs = o.slaTickMs ?? 30000;
  if (tickMs > 0) {
    const t = setInterval(() => { slaTick().catch((e) => app.log.warn(e, 'sla tick failed')); }, tickMs);
    t.unref?.(); app.addHook('onClose', async () => clearInterval(t));
    // One-off: open leads created before SLA clocks existed get a clock (from now) for the office that holds them.
    const bf = setTimeout(() => { void (async () => {
      if (!(await wf.once('clock-backfill-v1'))) return;
      const ls = await leadDb.list(); let n = 0;
      for (const l of ls) {
        const id = String(l.id), st = String(l.status ?? 'NEW');
        if (['WON', 'LOST', 'DELIVERED', 'SHIPPING', 'CLOSED', 'COMPLETED'].includes(st) || (await wf.clock(id))) continue;
        const a = await assign.get(id), office = (a?.ownerOffice ?? (l.assignedOffice as Office) ?? 'INDIA') as Office;
        await wf.start(id, office, a?.assignedTo ?? null); n++;
      }
      app.log.info({ n }, 'sla clock backfill');
    })().catch((e) => app.log.warn(e, 'sla clock backfill failed')); }, 5000);
    bf.unref?.(); app.addHook('onClose', async () => clearTimeout(bf));
  }
  app.decorate('slaTick', slaTick);
  // Live data-change events go through Redis (`se:data`) so every API process can push them to its SSE streams.
  const dataSubs = new Set<(d: Rec) => void>();
  o.bus.subscribe('se:data', (d: Rec) => { for (const f of dataSubs) { try { f(d); } catch { /* broken stream */ } } });
  const onLiveData = (f: (d: Rec) => void) => { dataSubs.add(f); return () => { dataSubs.delete(f); }; };
  const liveData = (d: Rec) => o.bus.publish('se:data', d).catch((e) => app.log.warn(e, 'live publish failed'));
  /** Workflow stage for the progress bar. */
  const STAGES = ['NEW', 'CHINA', 'SOURCING', 'QUOTED', 'CQ_SENT', 'DECIDED', 'ORDER', 'SHIPPED', 'DELIVERED'] as const;
  const stageOf = async (lead: Rec, owner: Office | null) => {
    // While a revised quote is being sourced after a rejection, the rejected quotes no longer decide the stage.
    const revising = !!(await rejects.summary(String(lead.id), new Map()))?.revising;
    const qs = (await quotes.list(String(lead.id))).filter((q) => !(revising && q.status === 'REJECTED')), ords = await orders.byLead(String(lead.id)), st = String(lead.status ?? 'NEW');
    const lost = st === 'LOST' || (qs.some((q) => q.status === 'REJECTED') && !qs.some((q) => q.status === 'ACCEPTED' || q.status === 'SENT'));
    let stage: (typeof STAGES)[number] = 'NEW';
    if (st === 'DELIVERED' || st === 'COMPLETED' || ords.some((x) => x.indiaStatus === 'DELIVERED')) stage = 'DELIVERED';
    else if (st === 'SHIPPING' || ords.some((x) => x.production === 'SHIPPED')) stage = 'SHIPPED';
    else if (ords.length) stage = 'ORDER';
    else if (st === 'WON' || st === 'LOST' || qs.some((q) => q.status === 'ACCEPTED' || q.status === 'REJECTED')) stage = 'DECIDED';
    else if (qs.some((q) => q.status === 'SENT')) stage = 'CQ_SENT';
    else if (st === 'QUOTED' || st === 'APPROVED' || (qs.length && owner === 'INDIA')) stage = 'QUOTED';
    else if (st === 'SOURCING' || qs.length) stage = 'SOURCING';
    else if (owner === 'CHINA' || lead.assignedOffice === 'CHINA' || st === 'ASSIGNED') stage = 'CHINA';
    return { stage, index: STAGES.indexOf(stage), stages: STAGES, won: !lost && STAGES.indexOf(stage) >= 5, lost };
  };
  /** Role filter: China never sees India-only events (customer quote prices, payments); India never sees supplier identity. China does see the customer's rejection reason so it can revise. */
  const viewEvent = (role: Role, e: LeadEvent) => {
    const s = viewSides(role);
    if (s.superAdmin) return e;
    if (e.vis === 'INDIA' && !s.india) return null;
    if (e.vis === 'CHINA' && !s.china) return null;
    const data = { ...e.data };
    if (!s.china) delete data.supplier;
    return { ...e, data };
  };
  /** Body field `assignedTo` ('' / null = office queue). Stripped before the lead write. */
  const takeAssignee = (body: Rec): string | null | undefined => {
    if (!('assignedTo' in body)) return undefined;
    const v = body.assignedTo; delete body.assignedTo;
    return v ? String(v) : null;
  };

  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof BadImage || err?.code === 'FST_REQ_FILE_TOO_LARGE') return reply.code(400).send({ error: err instanceof BadImage ? err.message : 'Image must be 5 MB or smaller' });
    const status = err instanceof Forbidden ? 403 : err.status ?? err.statusCode ?? 500;
    if (status >= 500) app.log.error(err);
    reply.code(status).send({ error: status >= 500 && status !== 502 ? 'Internal error' : err.message, ...(status < 500 && err.appCode ? { code: err.appCode } : {}) });
  });
  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
  });

  // Per-user feature permissions (role defaults + super-admin overrides). Reloaded on every API process via Redis `se:perms`.
  const perms = await new PermStore(o.db, o.bus).load();
  const customRoles = await new CustomRoleStore(o.db, perms, o.users).load();
  const can = (u: User, k: string) => perms.can(u, k);
  const need = (u: User, k: string) => { if (!perms.can(u, k)) throw new Forbidden(`You do not have permission: ${k}`); };
  o.bus.subscribe('se:perms', (m: { id: string; pid: number }) => { void (async () => {
    if (m.pid !== process.pid) await perms.load();
    void liveData({ type: 'perms', id: m.id, leadId: null, at: Date.now() });
  })(); });
  /** Users this actor may manage: office admins their side, staff granted staff.manage their own side's staff; the super admin everyone. */
  const manageable = (u: User): Role[] => {
    if (u.role === 'SUPER_ADMIN') return manageableRoles(u.role);
    if (!can(u, 'staff.manage')) return [];
    const r = manageableRoles(u.role); if (r.length) return r;
    return [u.role];
  };
  /** Lead ids a user without `leads.all` may see: assigned to them, raised by them, or (China) quoted by them. */
  const mineSet = async (u: User) => {
    const ids = new Set<string>();
    const india = officeOf(u.role) === 'INDIA';
    for (const [id, a] of await assign.all()) if (a?.assignedTo === u.id || a?.raisedBy === u.id || (india && !a?.raisedBy && !a?.assignedTo && a?.ownerOffice === 'INDIA')) ids.add(id);
    for (const q of await quotes.all()) if (q.createdBy === u.id) ids.add(q.leadId);
    return ids;
  };
  const scope = async (u: User) => (can(u, 'leads.all') ? null : await mineSet(u));
  const sign = (u: User) => jwt.sign({ sub: u.id, role: u.role, v: o.users.tokenVersion(u.id) }, o.jwtSecret, { expiresIn: (o.jwtTtl ?? '12h') as any });

  async function auth(req: FastifyRequest, reply: FastifyReply) {
    const h = req.headers.authorization;
    // Customer portal routes live in a separate realm: only a portal token is accepted there, never a staff one (and vice versa).
    if (req.routeOptions.url?.startsWith('/api/portal/')) return portalAuth(req, reply);
    if (!h?.startsWith('Bearer ')) return reply.code(401).send({ error: 'Not signed in' });
    try {
      const p = jwt.verify(h.slice(7), o.jwtSecret) as { sub: string; v: number };
      const u = o.users.byId(p.sub);
      // Role always comes from the DB, never from the token; token is revoked on password/role change.
      if (!u || !u.active || o.users.tokenVersion(u.id) !== p.v) return reply.code(401).send({ error: 'Session expired' });
      req.user = u;
    } catch { return reply.code(401).send({ error: 'Session expired' }); }
  }
  /** Portal realm: bearer token in the Authorization header only (never in URLs, which end up in logs). */
  async function portalAuth(req: FastifyRequest, reply: FastifyReply) {
    const h = req.headers.authorization, t = h?.startsWith('Bearer ') ? h.slice(7) : '';
    if (!t) return reply.code(401).send({ error: 'Not signed in' });
    const c = await portal.verifyToken(t);
    if (!c) return reply.code(401).send({ error: 'Session expired' });
    req.customer = c;
    // A temporary password must be changed before anything else.
    if (c.mustChangePassword && !['/api/portal/me', '/api/portal/me/password', '/api/portal/me/logout', '/api/portal/me/devices'].includes(req.routeOptions.url ?? ''))
      return reply.code(403).send({ error: 'Please change your temporary password first', code: 'password_change' });
  }
  const ctxOf = async (role: Role): Promise<Ctx> => ({ role });
  const avatars = await new AvatarStore(o.db).load();
  const avatarOf = (id: string) => avatars.urls().get(id) ?? null;
  const supplierAccounts = new SupplierAccountStore(o.db, o.users);
  const me = async (u: User) => {
    const base = { id: u.id, email: u.email, name: u.name, role: u.role, language: u.language ?? null, avatarUrl: avatarOf(u.id), capabilities: capabilities(u.role), permissions: perms.effective(u) };
    if (u.role !== 'SUPPLIER') return base;
    const profile = await supplierAccounts.byUser(u.id);
    return {
      ...base,
      supplierStatus: profile?.status ?? null,
      supplierVerified: !!profile?.publicVerified,
      supplierRejectReason: profile?.status === 'DECLINED' ? profile.rejectReason : null,
    };
  };
  // Public by design (an <img> cannot send a bearer token); ids are random UUIDs and pictures are low-sensitivity.
  app.get<{ Params: { id: string } }>('/api/avatars/:id', async (req, reply) => {
    const a = await avatars.get(req.params.id); if (!a) return reply.code(404).send({ error: 'Not found' });
    return reply.header('content-type', 'image/webp').header('cache-control', 'public, max-age=31536000, immutable').send(a.data);
  });
  /** Reads one image file from a multipart request into memory (max 5 MB). */
  const readImage = async (req: FastifyRequest) => {
    if (!req.isMultipart()) throw new BadImage('multipart/form-data expected');
    const f = await req.file({ limits: { fileSize: AVATAR_MAX_BYTES, files: 1 } });
    if (!f) throw new BadImage('No file');
    // Do not trust the part's Content-Type: the Flutter http client sends every file as
    // application/octet-stream, so a real JPG from the staff app was rejected here. The bytes are
    // checked by sharp (magic bytes + decode) in AvatarStore.set.
    const buf = await f.toBuffer();
    if (f.file.truncated) throw new BadImage('Image must be 5 MB or smaller');
    return buf;
  };

  app.get('/api/health', async () => ({ ok: true }));

  app.post<{ Body: { email?: string; password?: string } }>('/api/auth/login', async (req, reply) => {
    const { email = '', password = '' } = req.body ?? {};
    // Failed-login counter in Redis (shared by every API process): 5 failures → 10 min lock.
    const key = `se:fail:${req.ip}|${email.toLowerCase()}`;
    if (Number((await o.bus.get(key)) ?? 0) >= 5) return reply.code(429).send({ error: 'Too many attempts, try again in a few minutes' });
    const any = await o.users.verifyAny(email, password);
    if (!any) { await o.bus.incr(key, 600); return reply.code(401).send({ error: 'Invalid email or password' }); }
    if (!any.active) {
      const profile = any.role === 'SUPPLIER' ? await supplierAccounts.byUser(any.id) : null;
      if (profile && profile.status === 'DECLINED') {
        return reply.code(403).send({ error: 'This supplier account was declined', code: 'declined' });
      }
      await o.bus.incr(key, 600);
      return reply.code(401).send({ error: 'Invalid email or password' });
    }
    const u = any;
    await o.bus.del(key);
    const body = (req.body ?? {}) as { refresh?: boolean; device?: string };
    return { token: sign(u), user: await me(u), ...(body.refresh ? { refreshToken: await issueRefresh(u, body.device) } : {}) };
  });

  // ---- Customer portal sign-in (phone + password). Separate counters from staff; 5 failures per phone+IP → 10 min lock, 30 per IP per 10 min. ----
  app.post<{ Body: { phone?: string; password?: string; app?: boolean } }>('/api/portal/auth/login', async (req, reply) => {
    const phone = String(req.body?.phone ?? '').trim().slice(0, 160), password = String(req.body?.password ?? '').slice(0, 200);
    const pk = phone.includes('@') ? phone.toLowerCase() : phoneKey(phone) ?? 'none', k1 = `se:pfail:${req.ip}|${pk}`, k2 = `se:pip:${req.ip}`;
    if (Number((await o.bus.get(k1)) ?? 0) >= 5 || Number((await o.bus.get(k2)) ?? 0) >= 30) return reply.code(429).send({ error: 'Too many attempts, try again in a few minutes' });
    const c = phone && password ? await portal.verify(phone, password) : null;
    if (!c) { await o.bus.incr(k1, 600); await o.bus.incr(k2, 600); return reply.code(401).send({ error: 'Invalid mobile number or password' }); }
    await o.bus.del(k1);
    await portal.audit({ id: c.id, kind: 'CUSTOMER' }, 'LOGIN', c.customerId, { ip: req.ip });
    // The customer app asks for an "app" session (long-lived, renewed silently) so customers stay signed in.
    return { token: portal.sign(c, req.body?.app === true ? 'app' : 'web'), customer: { name: c.name, phone: c.phone, mustChangePassword: c.mustChangePassword } };
  });

  // ---- New-customer self-registration (email OTP; mobile OTP later behind MOBILE_OTP_ENABLED) ----
  const otp = o.otp ?? new OtpService(o.bus, createHmac('sha256', o.jwtSecret).update('source-easy-otp-v1').digest('base64url'), otpConfigFromEnv(), emailOtpFromEnv(), smsOtpFromEnv());
  // ---- Super-admin Integrations: saved settings (encrypted) override env with no restart; env stays the fallback ----
  const integrations = new IntegrationSettings(o.db, o.jwtSecret, { ...(o.integrations ?? {}), appUrl: process.env.APP_URL, log: app.log });
  const baseOtpEmail = otp.email, baseOtpSms = otp.sms, baseMobileEnabled = otp.cfg.mobileEnabled, baseNotifyEmail = notifier.email;
  // Outgoing customer mail: the in-app mailbox (Zoho / Google, "Mail server" integration) when it is ready, else "Email sending", else env.
  let smtpOtp = baseOtpEmail, smtpNotify = baseNotifyEmail, mailReady = false;
  let mailSvc: MailService | null = null;
  const mailSettings = (): MailSettings => {
    const e = integrations.get('mail_server'); if (!e) return { ...MAIL_DEFAULTS };
    const v = e.values, n = (k: string, dflt: number) => (v[k] ? Number(v[k]) : dflt);
    return { enabled: e.enabled, domain: v.domain || MAIL_DEFAULTS.domain, pollSeconds: n('pollSeconds', 60), initialDays: n('initialDays', 30), notifyMailbox: v.notifyMailbox || null, fromName: v.fromName || 'Source Easy' };
  };
  notifier.email = {
    get enabled() { return mailReady || smtpNotify.enabled; },
    async send(m) { if (mailReady && mailSvc) return mailSvc.sendSystem(m); return smtpNotify.send(m); },
  };
  otp.email = {
    get enabled() { return mailReady || smtpOtp.enabled; },
    get name() { return mailReady ? 'mailbox' : smtpOtp.name; },
    async send(to, code, cfg) {
      if (mailReady && mailSvc) { const x = otpEmail(code, cfg.organization, cfg.validityMin); return mailSvc.sendSystem({ to, subject: x.subject, text: x.text, html: x.html, sensitive: true }); }
      return smtpOtp.send(to, code, cfg);
    },
  };
  integrations.onApply((p, e) => {
    if (p === 'email') {
      const m = e && e.active ? buildMailer(e, { fetch: integrations.fetch, smtp: o.integrations?.smtp }) : null;
      smtpOtp = m ? otpSenderFromMailer(m) : baseOtpEmail;
      smtpNotify = m ? emailAdapterFromMailer(m) : baseNotifyEmail;
    } else if (p === 'sms') {
      const on = !!e && e.active;
      otp.sms = on ? smsSenderFrom(e!, integrations.fetch) : baseOtpSms;
      otp.cfg.mobileEnabled = on ? true : baseMobileEnabled;
    }
  });
  registerCustomerSignup(app, { db: o.db, bus: o.bus, otp, portal, customers, onRegistered: async (requestId, name) => {
    // Only the people who can approve hear about it (customer identity never goes to China roles).
    const ids = o.users.list().filter((u) => u.active && (u.role === 'SUPER_ADMIN' || u.role === 'MARKETPLACE_TEAM')).map((u) => u.id);
    if (ids.length) await assign.notify(ids, { leadId: null, leadRef: null, product: name.slice(0, 120), kind: 'CUSTOMER_REGISTRATION', office: 'INDIA', byName: null, detail: `registration:${requestId}` } as any);
    app.log.info({ requestId, notified: ids.length }, 'customer registration received');
  } });

  // Long-lived rotating refresh tokens (mobile). Format "<id>.<secret>"; only a SHA-256 of the secret is stored.
  // Revoked by sign-out, password reset/role change (token_version), disabling or removing the user.
  const RT_DAYS = Number(process.env.REFRESH_TTL_DAYS ?? 60);
  const sha = (x: string) => createHash('sha256').update(x).digest('hex');
  const issueRefresh = async (u: User, device?: string) => {
    const id = randomUUID(), secret = randomBytes(32).toString('base64url');
    await o.db.run("DELETE FROM refresh_tokens WHERE expires_at < now()");
    await o.db.run(`INSERT INTO refresh_tokens (id, user_id, token_hash, token_version, device, expires_at) VALUES (?,?,?,?,?, now() + interval '${RT_DAYS} days')`, id, u.id, sha(secret), o.users.tokenVersion(u.id) ?? 0, String(device ?? '').slice(0, 120) || null);
    return `${id}.${secret}`;
  };
  const parseRt = (t: unknown) => { const m = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{20,})$/.exec(String(t ?? '')); return m ? { id: m[1], secret: m[2] } : null; };
  app.post<{ Body: { refreshToken?: string } }>('/api/auth/refresh', async (req, reply) => {
    const p = parseRt(req.body?.refreshToken); if (!p) return reply.code(401).send({ error: 'Session expired' });
    const row = await o.db.get<{ user_id: string; token_hash: string; prev_hash: string | null; token_version: number; expired: boolean }>('SELECT user_id, token_hash, prev_hash, token_version, expires_at < now() AS expired FROM refresh_tokens WHERE id = ?', p.id);
    if (!row) return reply.code(401).send({ error: 'Session expired' });
    const h = sha(p.secret);
    if (h !== row.token_hash) {
      // An already-rotated token was replayed: treat the whole session as stolen.
      if (h === row.prev_hash) await o.db.run('DELETE FROM refresh_tokens WHERE id = ?', p.id);
      return reply.code(401).send({ error: 'Session expired' });
    }
    const u = o.users.byId(row.user_id);
    if (row.expired || !u || !u.active || (o.users.tokenVersion(u.id) ?? 0) !== row.token_version) {
      await o.db.run('DELETE FROM refresh_tokens WHERE id = ?', p.id);
      return reply.code(401).send({ error: u && !u.active ? 'Account disabled' : 'Session expired' });
    }
    const secret = randomBytes(32).toString('base64url');
    await o.db.run(`UPDATE refresh_tokens SET prev_hash = token_hash, token_hash = ?, rotated_at = now(), expires_at = now() + interval '${RT_DAYS} days' WHERE id = ?`, sha(secret), p.id);
    return { token: sign(u), refreshToken: `${p.id}.${secret}`, user: await me(u) };
  });
  app.post<{ Body: { refreshToken?: string } }>('/api/auth/logout', async (req) => {
    const p = parseRt(req.body?.refreshToken);
    if (p) { const row = await o.db.get<{ token_hash: string }>('SELECT token_hash FROM refresh_tokens WHERE id = ?', p.id); if (row && row.token_hash === sha(p.secret)) await o.db.run('DELETE FROM refresh_tokens WHERE id = ?', p.id); }
    return { ok: true };
  });

  // Public website enquiry -> a NEW lead for the India office. No auth; honeypot + per-IP rate limit (5/hour).
  // Accepts multipart/form-data (with up to 5 attachments, 10 MB each) or plain JSON.
  const uploads = new UploadStore(o.uploadsDir ?? `${process.env.TMPDIR ?? '/tmp'}/se-uploads-${process.pid}`);
  /** Indexes a folder's files in lead_media (the bytes stay on disk) and keeps the lead's attachmentCount in step. */
  const mediaSync = async (key: string, list: Attachment[]) => {
    await o.db.tx(async (t) => {
      await t.run('DELETE FROM lead_media WHERE owner_key = ?', key);
      for (const a of list) await t.run('INSERT INTO lead_media (id, owner_key, name, mime, size, created_at, kind) VALUES (?,?,?,?,?,?,?)', a.id, key, a.name, a.mime, a.size, Number.isFinite(Date.parse(a.createdAt)) ? a.createdAt : new Date().toISOString(), a.kind ?? null); // mirror only; bad legacy timestamps must not break syncing
      if (!key.startsWith('q_')) await t.run('UPDATE leads SET attachment_count = ?, updated_at = now() WHERE id = ?', list.length, key);
    });
  };
  await app.register(multipart, { limits: { fileSize: MAX_VIDEO_BYTES, files: MAX_STAFF_FILES, fields: 40, fieldSize: 4000 } });
  /** Reads a multipart body: files are streamed to staging (validated by magic bytes), fields collected. */
  const readMultipart = async (req: FastifyRequest, maxFiles: number) => {
    const fields: Record<string, string> = {}; const files: Staged[] = [];
    const bad = (status: number, error: string, code: string) => { uploads.discard(files); return { fields, files, err: { status, error, code } }; };
    try {
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          const f = await uploads.stage(part.filename ?? 'file', part.file);
          if (f.error === 'empty') continue;
          if (f.error === 'size') return bad(413, `Too large: ${part.filename} (photos/documents 10 MB, videos 100 MB)`, 'size');
          if (f.error === 'type') return bad(415, `File type not allowed: ${part.filename}`, 'type');
          const kind = kindFromField(part.fieldname);
          if (kind) f.kind = kind;
          files.push(f);
          if (files.length > maxFiles) return bad(413, `Up to ${maxFiles} files`, 'count');
        } else fields[part.fieldname] = String(part.value ?? '');
      }
    } catch (e: any) {
      if (e?.code === 'FST_FILES_LIMIT') return bad(413, `Up to ${maxFiles} files`, 'count');
      if (e?.code === 'FST_REQ_FILE_TOO_LARGE') return bad(413, 'Videos must be 100 MB or smaller', 'size');
      uploads.discard(files); throw e;
    }
    return { fields, files, err: null };
  };
  // ---- In-app mailbox ("own email"): IMAP sync + SMTP send through Zoho Mail (default) or Google ----
  const mailStore = new MailStore(o.db, o.jwtSecret);
  const mailService = new MailService({
    db: o.db, store: mailStore, uploads, settings: mailSettings, users: () => o.users.list(),
    notify: async (ids, n) => { await assign.notify(ids, { leadId: n.leadId, leadRef: null, product: n.product, kind: 'MAIL', office: 'INDIA', byName: n.byName, detail: n.detail }); },
    live: (d) => { void liveData({ ...d, leadId: null }); },
    imap: o.mail?.imap, smtp: o.mail?.smtp, sentCheckDelayMs: o.mail?.sentCheckDelayMs, log: app.log, now: o.now,
  });
  mailSvc = mailService;
  const refreshMailReady = async () => { mailReady = await mailService.systemReady().catch(() => false); };
  integrations.onApply((p) => { if (p === 'mail_server') void refreshMailReady(); });
  integrations.hooks.mailTest = async () => {
    const accts = (await mailStore.accounts()).filter((a) => a.enabled && a.hasPassword);
    if (!accts.length) return { ok: false, message: 'No mailbox logins yet. Add them in Settings → Mailboxes.' };
    const res = []; for (const a of accts) res.push({ login: a.login, ...(await mailService.testAccount(a.id)) });
    const bad = res.filter((r) => !r.ok);
    return { ok: !bad.length, message: bad.length ? `${bad.length} of ${res.length} logins failed: ${bad.map((b) => `${b.login} (${b.imap}; ${b.smtp})`).join(' · ')}`.slice(0, 400) : `All ${res.length} mailbox logins signed in (IMAP and SMTP). Nothing was sent.`, details: res };
  };
  await integrations.load('mail_server'); await refreshMailReady();
  if (o.mail?.worker !== false) { mailService.start(); app.addHook('onClose', async () => mailService.stop()); }
  app.decorate('mailService', mailService);
  const UNITS = ['pcs', 'kg', 'ton', 'm', 'sqm', 'sets', 'cartons', 'containers'];
  /** Anonymous sourcing / shipping / quote requests are closed: customers register, get approved, then raise requests when signed in. */
  const LOGIN_REQUIRED = { error: 'Please log in or register to raise a request.', code: 'login_required' };
  app.post('/api/public/enquiry', async (req, reply) => {
    if (!o.allowAnonymousRequests) return reply.code(401).send(LOGIN_REQUIRED);
    const b: Record<string, string> = {}; let files: Staged[] = [];
    if (req.isMultipart()) {
      const m = await readMultipart(req, MAX_FILES);
      if (m.err) return reply.code(m.err.status).send({ error: m.err.error, code: m.err.code });
      Object.assign(b, m.fields); files = m.files;
    } else Object.assign(b, Object.fromEntries(Object.entries((req.body ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')])));
    const reject = (code: number, body: unknown) => { uploads.discard(files); return reply.code(code).send(body); };
    const str = (k: string, max = 200) => (b[k] ?? '').trim().slice(0, max);
    if (str('website')) return reject(202, { ok: true }); // bot filled the hidden field
    const enqKey = `se:enq:${req.ip}:${Math.floor(Date.now() / 3600e3)}`;
    if (Number((await o.bus.get(enqKey)) ?? 0) >= 5) return reject(429, { error: 'Too many enquiries, please try again later' });

    const name = str('name', 120), email = str('email', 160), product = str('product', 1000);
    const code = str('phoneCode', 6) || '+91';
    let digits = str('phone', 40).replace(/[\s\-().]/g, '');
    if (digits.startsWith(code)) digits = digits.slice(code.length);
    if (!name || !product || !digits) return reject(400, { error: 'Name, mobile number and product are required', code: 'required' });
    if (!/^\+\d{1,4}$/.test(code) || !/^\d{6,14}$/.test(digits) || (code === '+91' && !/^[6-9]\d{9}$/.test(digits)))
      return reject(400, { error: 'Invalid mobile number', code: 'phone' });
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return reject(400, { error: 'Invalid email', code: 'email' });
    const ref = str('referenceUrl', 500);
    if (ref && !/^https?:\/\/[^\s]+$/i.test(ref)) return reject(400, { error: 'Reference link must start with http:// or https://', code: 'url' });
    const currency = ['USD', 'CNY', 'INR'].includes(str('currency', 3)) ? str('currency', 3) : 'INR';
    const price = Number(str('targetPrice', 20)), qty = Number(str('quantity', 12));
    const unit = UNITS.includes(str('unit', 12)) ? str('unit', 12) : 'pcs';
    await o.bus.incr(enqKey, 3600);

    const leadRef = await nextRef();
    const company = str('company', 160), msg = str('message', 2000), city = str('deliveryCity', 120);
    const lead = await leadDb.create({
      name: `${company || name} — ${product}`.slice(0, 200), clientName: company || name, productInterest: product,
      ...(qty > 0 ? { quantity: qty, unit } : {}),
      ...(price > 0 ? { targetPrice: { amountMicros: Math.round(price * 1e6), currencyCode: currency } } : {}),
      contactPhone: { primaryPhoneNumber: digits, primaryPhoneCallingCode: code },
      ...(email ? { contactEmail: { primaryEmail: email } } : {}),
      ...(city ? { deliveryCity: city } : {}), ...(ref ? { referenceUrl: { primaryLinkUrl: ref } } : {}),
      ...(msg ? { enquiryMessage: msg } : {}), contactName: name, leadRef, attachmentCount: files.length,
      ...(str('summary', 2000) ? { summary: str('summary', 2000) } : {}),
      sourceChannel: 'WEBSITE', status: 'NEW', assignedOffice: 'INDIA', office: 'INDIA',
    });
    if (files.length) await mediaSync(String(lead.id), uploads.commit(String(lead.id), files)); else uploads.discard(files);
    { await ev(String(lead.id), 'CREATED', null, { channel: 'WEBSITE', files: files.length }); await handoff({ ...lead, leadRef, productInterest: product }, null, 'INDIA', null); }
    // Every active India staff member (not only admins) hears about a new website enquiry, live.
    {
      const admins = new Set(queueWatchers('INDIA'));
      const staff = o.users.list().filter((u) => u.active && officeOf(u.role) === 'INDIA' && !admins.has(u.id)).map((u) => u.id);
      if (staff.length) await assign.notify(staff, { leadId: String(lead.id), leadRef, product, kind: 'QUEUE', office: 'INDIA', byName: null });
      await liveData({ type: 'lead', id: String(lead.id), leadId: String(lead.id), created: true, at: Date.now() });
    } // India queue; India admins are notified
    // Optional: the enquirer asks for a customer portal login (manual approval by India admins / super admin).
    let loginRequested = false;
    if (/^(1|true|on|yes)$/i.test(str('requestLogin', 5))) {
      const r = await portal.request({ leadId: String(lead.id), name, phone: `${code} ${digits}`, email: email || null, company: company || null });
      if (r) {
        loginRequested = true;
        await portal.audit({ id: null, kind: 'PUBLIC' }, 'LOGIN_REQUESTED', r.id, { leadRef });
        await assign.notify(queueWatchers('INDIA'), { leadId: String(lead.id), leadRef, product, kind: 'LOGIN_REQUEST', office: 'INDIA', byName: null });
      }
    }
    return reply.code(201).send({ ok: true, reference: leadRef, attachments: files.length, ...(loginRequested ? { loginRequested } : {}) });
  });

  const createCatalogEnquiry = async (input: {
    product?: { id: string; title: string; slug: string };
    name: string; phone: string; phoneCode: string; email?: string; company?: string;
    quantity?: number; unit?: string; message?: string; city?: string; requirement?: string; requestLogin?: boolean; customerId?: string;
  }) => {
    const code = input.phoneCode || '+91';
    let digits = input.phone.replace(/[\s\-().]/g, '');
    if (digits.startsWith(code)) digits = digits.slice(code.length);
    if (!/^\+\d{1,4}$/.test(code) || !/^\d{6,14}$/.test(digits) || (code === '+91' && !/^[6-9]\d{9}$/.test(digits)))
      throw Object.assign(new Error('Invalid mobile number'), { status: 400, appCode: 'phone' });
    if (input.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.email))
      throw Object.assign(new Error('Invalid email'), { status: 400, appCode: 'email' });
    const leadRef = await nextRef();
    const company = (input.company || input.name).slice(0, 160);
    const product = (input.product?.title || String(input.requirement ?? '').trim() || 'General sourcing request').slice(0, 200);
    const lead = await leadDb.create({
      name: `${company} — ${product}`.slice(0, 200), clientName: company, productInterest: product,
      ...(input.quantity && input.quantity > 0 ? { quantity: input.quantity, unit: input.unit || 'pcs' } : {}),
      contactPhone: { primaryPhoneNumber: digits, primaryPhoneCallingCode: code },
      ...(input.email ? { contactEmail: { primaryEmail: input.email } } : {}),
      ...(input.city ? { deliveryCity: input.city } : {}),
      ...(input.message ? { enquiryMessage: input.message } : {}),
      contactName: input.name, leadRef, sourceChannel: 'CATALOG', status: 'NEW', assignedOffice: 'INDIA', office: 'INDIA',
    } as Rec);
    if (input.product?.id) await o.db.run('UPDATE leads SET catalog_product_id = ? WHERE id = ?', input.product.id, String(lead.id));
    await ev(String(lead.id), 'CREATED', null, { channel: 'CATALOG', ...(input.product?.id ? { productId: input.product.id } : {}) });
    await handoff({ ...lead, leadRef, productInterest: product }, null, 'INDIA', null);
    {
      const admins = new Set(queueWatchers('INDIA'));
      const staff = o.users.list().filter((u) => u.active && officeOf(u.role) === 'INDIA' && !admins.has(u.id)).map((u) => u.id);
      if (staff.length) await assign.notify(staff, { leadId: String(lead.id), leadRef, product, kind: 'QUEUE', office: 'INDIA', byName: null });
      await liveData({ type: 'lead', id: String(lead.id), leadId: String(lead.id), created: true, at: Date.now() });
    }
    let loginRequested = false;
    if (input.requestLogin) {
      const r = await portal.request({ leadId: String(lead.id), name: input.name, phone: `${code} ${digits}`, email: input.email || null, company: company || null });
      if (r) {
        loginRequested = true;
        await portal.audit({ id: null, kind: 'PUBLIC' }, 'LOGIN_REQUESTED', r.id, { leadRef });
        await assign.notify(queueWatchers('INDIA'), { leadId: String(lead.id), leadRef, product, kind: 'LOGIN_REQUEST', office: 'INDIA', byName: null });
      }
    }
    return { leadId: String(lead.id), leadRef, loginRequested };
  };

  const lookupProduct = async (idOrSlug: string) => {
    const r = await o.db.get<{ id: string; title: string; slug: string }>(
      "SELECT id, title, slug FROM products WHERE (id = ? OR slug = ?) AND deleted_at IS NULL AND status = 'PUBLISHED'",
      idOrSlug, idOrSlug,
    );
    return r ?? null;
  };
  const customerOwnsLead = async (customerId: string, leadId: string) =>
    !!(await o.db.get('SELECT 1 FROM leads WHERE id = ? AND customer_id = ? AND portal_customer_id = customer_id', leadId, customerId));
  const customerOwnsOrder = async (customerId: string, orderId: string) =>
    !!(await o.db.get(
      `SELECT 1 FROM orders o JOIN leads l ON l.id = o.lead_id
       WHERE o.id = ? AND l.customer_id = ? AND l.portal_customer_id = l.customer_id`,
      orderId, customerId,
    ));
  const createSupportLead = async (input: {
    name: string; phone?: string | null; email?: string | null; company?: string | null;
    productTitle?: string | null; productId?: string | null; message?: string | null; sourceSite?: string | null;
  }) => {
    const leadRef = await nextRef();
    const viaFe = input.sourceSite === 'fortune_engineering';
    const name = String(input.name || 'Support guest').slice(0, 160);
    const product = (input.productTitle || 'Support chat').slice(0, 200);
    const company = (input.company || name).slice(0, 160);
    const rec: Rec = {
      name: `${company} — ${product}`.slice(0, 200),
      clientName: company,
      productInterest: product,
      contactName: name,
      leadRef,
      sourceChannel: 'SUPPORT_CHAT',
      status: 'NEW',
      assignedOffice: 'INDIA',
      office: 'INDIA',
    };
    const phone = String(input.phone ?? '').trim();
    if (phone) {
      let digits = phone.replace(/[\s\-().]/g, '');
      let code = '+91';
      if (digits.startsWith('+')) {
        const m = digits.match(/^(\+\d{1,4})(\d{6,14})$/);
        if (m) { code = m[1]!; digits = m[2]!; }
      } else if (digits.startsWith('91') && digits.length === 12) {
        digits = digits.slice(2);
      }
      if (/^\d{6,14}$/.test(digits)) rec.contactPhone = { primaryPhoneNumber: digits, primaryPhoneCallingCode: code };
    }
    if (input.email) rec.contactEmail = { primaryEmail: input.email };
    if (input.message || viaFe) rec.enquiryMessage = [viaFe ? '[Via Fortune Engineering website chat]' : null, input.message || null].filter(Boolean).join('\n');
    const lead = await leadDb.create(rec);
    if (input.productId) await o.db.run('UPDATE leads SET catalog_product_id = ? WHERE id = ?', input.productId, String(lead.id));
    await ev(String(lead.id), 'CREATED', null, { channel: 'SUPPORT_CHAT', sourceSite: viaFe ? 'fortune_engineering' : 'sourceeasy' });
    await handoff({ ...lead, leadRef, productInterest: product }, null, 'INDIA', null);
    const admins = new Set(queueWatchers('INDIA'));
    const staff = o.users.list().filter((u) => u.active && !admins.has(u.id) && canAccessSupportInbox(u) && !isChinaRole(u.role)).map((u) => u.id);
    if (staff.length) await assign.notify(staff, { leadId: String(lead.id), leadRef, product, kind: 'QUEUE', office: 'INDIA', byName: null });
    await liveData({ type: 'lead', id: String(lead.id), leadId: String(lead.id), created: true, at: Date.now() });
    return { leadId: String(lead.id), leadRef };
  };

  let afterPublicShipping: (r: ShippingRequest) => Promise<void> = async () => undefined;
  const createPublicShipping = async (input: {
    name: string; phone: string; phoneCode: string; email?: string; company?: string;
    goods: string; quantity?: number; unit?: string; packages?: number; weightKg?: number; cbm?: number;
    shipperName?: string; shipperPhone?: string; pickupAddress?: string; pickupCity?: string;
    destCity: string; destAddress?: string; destPincode?: string; mode?: string; incoterm?: string;
    readyDate?: string; customerNote?: string; files: Staged[];
  }) => {
    const code = input.phoneCode || '+91';
    let digits = input.phone.replace(/[\s\-().]/g, '');
    if (digits.startsWith(code)) digits = digits.slice(code.length);
    const phone = `${code} ${digits}`.trim();
    let cid = await customers.match(phone, input.email, input.company);
    if (!cid) cid = (await customers.add({ name: input.name || input.company || phone, company: input.company || null, phone, email: input.email || null, city: input.destCity || null, country: code === '+91' ? 'India' : null }, null)).id;
    const fields = cleanFields({
      goods: input.goods, quantity: input.quantity, unit: input.unit, packages: input.packages, weightKg: input.weightKg, cbm: input.cbm,
      shipperName: input.shipperName || input.name, shipperPhone: input.shipperPhone || phone, pickupAddress: input.pickupAddress, pickupCity: input.pickupCity,
      destCity: input.destCity, destAddress: input.destAddress, destPincode: input.destPincode, mode: input.mode, incoterm: input.incoterm,
      readyDate: input.readyDate, customerNote: input.customerNote,
    }, CUSTOMER_FIELDS);
    const r = await srs.create({ kind: 'FREIGHT_ONLY', customerId: cid, createdByKind: 'CUSTOMER', createdBy: null, fields });
    if (input.files.length) {
      const list = uploads.commit(srKey(r.id), input.files);
      const added = list.slice(-input.files.length);
      await srs.addFiles(r.id, added.map((f, i) => ({ id: f.id, kind: input.files[i]?.kind ?? f.kind ?? null })), 'CUSTOMER');
    }
    await afterPublicShipping(r);
    return { id: r.id, ref: r.ref };
  };
  const reservePublicEnquiry = async (req: FastifyRequest, honeypot: string) => {
    if (honeypot) return { skip: true as const };
    const key = `se:enq:${req.ip}:${Math.floor(Date.now() / 3600e3)}`;
    if (Number((await o.bus.get(key)) ?? 0) >= 5) return { limited: true as const };
    await o.bus.incr(key, 3600);
    return { ok: true as const };
  };

  const catalogDeps = {
    anonymousRequests: () => !!o.allowAnonymousRequests,
    db: o.db, uploads, perms, mediaSync, createEnquiry: createCatalogEnquiry,
    readMultipart, reservePublicEnquiry, createPublicShipping,
    isPaidMember: async (req: any) => {
      const h = String(req.headers?.authorization ?? '');
      const token = h.startsWith('Bearer ') ? h.slice(7) : '';
      if (!token) return false;
      const u = await portal.verifyToken(token);
      return u ? isActiveMember(o.db, u.customerId) : false;
    },
    supplierOf: async (userId: string) => {
      const p = await supplierAccounts.byUser(userId);
      return p ? { supplierId: p.supplierId, status: p.status } : null;
    },
    livePublicGreetings: async () => {
      const live = await greetings.live('PUBLIC');
      return live.filter((g) => g.imageDesktop).map((g, i) => ({
        id: `gr-${g.id}`, sort: -100 - i, altText: g.altText || g.heading || 'Source Easy',
        imageUrl: `/api/public/greetings/${g.id}/image/desktop?v=${g.version}`,
        mobileUrl: g.imageMobile ? `/api/public/greetings/${g.id}/image/mobile?v=${g.version}` : null,
        href: g.linkPath ?? null, source: 'greeting' as const,
      }));
    },
  };

  const syncFromSourcing = async (leadId: string, by: string | null, opts: { quoteId?: string; force?: boolean } = {}) => {
    try {
      const lead = await leadDb.get(leadId);
      if (!lead) return;
      const a = await assign.get(leadId);
      const rec = { ...lead, ownerOffice: a?.ownerOffice ?? lead.assignedOffice } as any;
      await syncSourcingDrafts(catalogDeps, rec, await quotes.list(leadId), by, opts);
    } catch (err) {
      app.log.error({ err, leadId }, 'sourcing marketplace draft sync failed');
    }
  };

  registerPublicCatalog(app, catalogDeps);
  const aiSearch = new AiSearch({ db: o.db, bus: o.bus, ...(o.aiSearch ?? {}), log: (m) => app.log.warn(m) });
  registerAiSearch(app, aiSearch);
  aiSearch.setSettingsSource(() => aiOverrideFrom(integrations.get('ai_search')));
  integrations.onApply((p) => { if (p === 'ai_search') aiSearch.settingsChanged(); });
  integrations.hooks.aiTest = () => aiSearch.testConnection();
  integrations.hooks.envConfigured = (p) => p === 'ai_search' ? !!loadAiConfig(o.aiSearch?.env ?? process.env).apiKey
    : p === 'email' ? baseOtpEmail.enabled : p === 'sms' ? baseOtpSms.enabled : !!baseEmailConfig.enabled;
  aiSearch.start();
  const trendingDeps = { db: o.db, uploads, perms, mediaSync, readMultipart, secret: o.jwtSecret };
  registerPublicTrendingVideos(app, trendingDeps);
  // ---- Premium "Source a product" (Razorpay default; Cashfree kept; off until keys + admin switch) ----
  const cashfree = o.cashfree ?? new Cashfree(cashfreeConfigFromEnv());
  const razorpay = o.razorpay ?? new Razorpay(razorpayConfigFromEnv());
  // Keys saved by the super admin (encrypted; key derived from JWT_SECRET) take priority over env vars.
  const paymentSettings = new PaymentSettings(o.db, o.jwtSecret, cashfree, cashfree.cfg, app.log, razorpay, razorpay.cfg);
  await paymentSettings.load();
  const baseEmailConfig = o.emailConfig ?? emailConfigFromEnv();
  let emailChannel: EmailChannel | null = null; let baseEmailSender: MailSender | null = null;
  integrations.onApply((p, e) => {
    if (p !== 'support_email' || !emailChannel) return;
    if (e && e.enabled) emailChannel.setConfig(supportConfigFrom(e, baseEmailConfig), senderFromConfig(supportConfigFrom(e, baseEmailConfig), integrations.fetch));
    else if (baseEmailSender) emailChannel.setConfig(baseEmailConfig, baseEmailSender);
  });
  await integrations.loadAll();
  const startSourcingLead: PremiumDeps['startSourcingLead'] = async (input) => {
    const cust = await customers.get(input.customerId);
    const leadRef = await nextRef();
    const product = input.product.slice(0, 1000);
    const qty = Number(String(input.quantity ?? '').replace(/,/g, '').match(/[0-9]+(?:\.[0-9]+)?/)?.[0] ?? '');
    const currency = ['USD', 'CNY', 'INR'].includes(String(input.targetCurrency ?? '')) ? String(input.targetCurrency) : 'INR';
    const msg = [input.specs, input.description, input.referenceUrl ? `Reference: ${input.referenceUrl}` : null, `Opened from premium request ${input.reference}.`]
      .filter(Boolean).join('\n').slice(0, 2000);
    const rec: Rec = {
      name: `${(cust?.company || cust?.name || 'Customer')} — ${product}`.slice(0, 200),
      clientName: cust?.company || cust?.name || 'Customer',
      contactName: cust?.name || 'Customer',
      productInterest: product,
      leadRef,
      sourceChannel: 'PORTAL',
      status: 'NEW',
      assignedOffice: 'INDIA',
      office: 'INDIA',
      ...(qty > 0 ? { quantity: qty, unit: 'pcs' } : {}),
      ...(input.targetPrice && input.targetPrice > 0 ? { targetPrice: { amountMicros: Math.round(input.targetPrice * 1e6), currencyCode: currency } } : {}),
      ...(input.destination ? { deliveryCity: String(input.destination).slice(0, 120) } : {}),
      ...(input.referenceUrl ? { referenceUrl: { primaryLinkUrl: input.referenceUrl } } : {}),
      ...(msg ? { enquiryMessage: msg } : {}),
    };
    const phone = String(cust?.phone ?? '').replace(/[^\d+]/g, '');
    if (phone) rec.contactPhone = { primaryPhoneNumber: phone };
    if (cust?.email) rec.contactEmail = { primaryEmail: cust.email };
    const lead = await leadDb.create(rec);
    const lid = String(lead.id);
    await o.db.run('UPDATE leads SET customer_id = ?, portal_customer_id = ?, portal_user_id = ?, portal_shared_at = now() WHERE id = ?', input.customerId, input.customerId, input.customerUserId, lid);
    await ev(lid, 'CREATED', null, { channel: 'PREMIUM', premiumRef: input.reference });
    await handoff({ ...lead, leadRef, productInterest: product }, null, 'INDIA', null);
    const admins = new Set(queueWatchers('INDIA'));
    const staff = o.users.list().filter((u) => u.active && officeOf(u.role) === 'INDIA' && !admins.has(u.id)).map((u) => u.id);
    if (staff.length) await assign.notify(staff, { leadId: lid, leadRef, product, kind: 'PORTAL_REQUEST', office: 'INDIA', byName: null });
    await liveData({ type: 'lead', id: lid, leadId: lid, created: true, at: Date.now() });
    return { leadId: lid, leadRef };
  };
  const premiumDeps: PremiumDeps = { db: o.db, uploads, perms, secret: o.jwtSecret, cashfree, razorpay, activeGateway: () => paymentSettings.activeProvider, gatewayEnabled: () => paymentSettings.gatewayEnabled, readMultipart, mediaSync, log: app.log,
    notify: (cid, t, vars, dedupe, target) => notifyCustomer(cid, t, vars, dedupe, target),
    notifyStaff: async (kind, r) => {
      // Super admin + Marketplace Team + the assigned staff + the lead's India owner when the request already became a lead.
      const ids = new Set(o.users.list().filter((u) => u.active && (u.role === 'SUPER_ADMIN' || u.role === 'MARKETPLACE_TEAM')).map((u) => u.id));
      if (r.assignedTo && o.users.byId(r.assignedTo)?.active) ids.add(r.assignedTo);
      if (r.leadId) { const a = await assign.get(r.leadId); for (const x of [a?.assignedTo, a?.raisedBy]) if (x && o.users.byId(x)?.active && !isChinaRole(o.users.byId(x)!.role)) ids.add(x); }
      if (ids.size) await assign.notify([...ids], { leadId: r.leadId, leadRef: r.ref, product: r.product.slice(0, 160), kind, office: 'INDIA', byName: null, detail: r.detail });
    },
    live: async (id) => { await liveData({ type: 'premium', id, leadId: null, at: Date.now() } as any); },
    manufacturerOf: (leadId) => mfrShares.customerView(leadId),
    startSourcingLead };
  const premiumPay = paymentsFor(premiumDeps);
  registerPublicPremium(app, premiumDeps, { registration: () => true, markPaid: premiumPay.markPaid });
  registerPublicSupplier(app, supplierAccounts);

  app.register(async (api) => {
    api.addHook('preHandler', auth);
    api.addHook('preHandler', async (req, reply) => {
      const u = req.user; if (!u || u.role !== 'MARKETPLACE_TEAM') return;
      const path = req.routeOptions.url ?? '';
      if (!marketplaceTeamAllowed(path, req.method)) return reply.code(403).send({ error: 'This login can only manage the catalog' });
    });
    api.addHook('preHandler', async (req, reply) => {
      const u = req.user; if (!u || u.role !== 'SUPPLIER') return;
      const path = req.routeOptions.url ?? '';
      if (!supplierAllowed(path, req.method)) return reply.code(403).send({ error: 'This login can only manage your own catalog' });
    });
    registerStaffCatalog(api, catalogDeps);
    registerAiSearchAdmin(api, aiSearch, (req) => req.user?.role === 'SUPER_ADMIN');
    registerStaffTrendingVideos(api, trendingDeps);
    registerStaffPremium(api, premiumDeps, premiumPay, (id) => (id ? o.users.byId(id)?.name ?? null : null));
    registerGatewayAdmin(api, paymentSettings, (id) => (id ? o.users.byId(id)?.name ?? null : null));
    registerIntegrationsAdmin(api, integrations, (id) => (id ? o.users.byId(id)?.name ?? null : null));
    registerPushSettings(api, pushSettings, push, (id) => (id ? o.users.byId(id)?.name ?? null : null));
    registerMail(api, { mail: mailService, uploads, settings: mailSettings, enableMail: async (by) => { await integrations.save('mail_server', { enabled: true }, by); await refreshMailReady(); }, users: () => o.users.list(), userById: (id) => o.users.byId(id) ?? undefined,
      readMultipart, leadRef: async (id) => ((await o.db.get('SELECT lead_ref FROM leads WHERE id = ?', id))?.lead_ref ?? null),
      customerName: async (id) => { const c = await o.db.get('SELECT name, company FROM customers WHERE id = ?', id); return c ? (c.company ? `${c.name} · ${c.company}` : c.name) : null; } });
    // Mailbox / login changes can change which mailbox sends system mail.
    api.addHook('onResponse', async (req) => { if (req.method !== 'GET' && String(req.routeOptions.url ?? '').startsWith('/api/mail/admin')) await refreshMailReady(); });
    api.post<{ Body: { dryRun?: boolean | string; confirm?: unknown } }>('/api/catalog/sourcing-drafts/backfill', async (req, reply) => {
      if (req.user!.role !== 'SUPER_ADMIN') throw new Forbidden('Super admin only');
      const dryRun = req.body?.dryRun === true || req.body?.dryRun === 'true';
      if (!dryRun && req.body?.confirm !== true && req.body?.confirm !== 'true') throw bad('Confirm backfill of unpublished sourcing drafts');
      const result = await backfillSourcingDrafts(catalogDeps, req.user!.id, { dryRun });
      return reply.code(200).send({ data: result, dryRun });
    });
    api.post<{ Body: { dryRun?: boolean | string; confirm?: unknown } }>('/api/catalog/sourcing-drafts/repair', async (req, reply) => {
      if (req.user!.role !== 'SUPER_ADMIN') throw new Forbidden('Super admin only');
      const dryRun = req.body?.dryRun === true || req.body?.dryRun === 'true';
      if (!dryRun && req.body?.confirm !== true && req.body?.confirm !== 'true') throw bad('Confirm repair of unpublished sourcing drafts');
      const result = await repairSourcingDrafts(catalogDeps, req.user!.id, { dryRun });
      return reply.code(200).send({ data: result, dryRun });
    });
    api.post<{ Body: { dryRun?: boolean | string; confirm?: unknown } }>('/api/catalog/sourcing-drafts/link-suppliers', async (req, reply) => {
      if (req.user!.role !== 'SUPER_ADMIN') throw new Forbidden('Super admin only');
      const dryRun = req.body?.dryRun === true || req.body?.dryRun === 'true';
      if (!dryRun && req.body?.confirm !== true && req.body?.confirm !== 'true') throw bad('Confirm linking sourced drafts to their quote suppliers');
      const result = await linkSourcingDraftSuppliers(catalogDeps, req.user!.id, { dryRun });
      return reply.code(200).send({ data: result, dryRun });
    });
    registerStaffSupplier(api, supplierAccounts);
    // Feature permissions: one 403 gate per endpoint (route pattern + method), after authentication.
    const PAY = ['qty', 'agreedPrice', 'advance', 'paymentStatus'], INR = ['agreedPrice', 'advance'];
    const GATES: Record<string, (u: User, b: Rec) => string[]> = {
      'GET /api/quotes/:qid/files/:fid': () => ['quotes.view'],
      'POST /api/leads/:id/quotes': () => ['quotes.create'],
      'DELETE /api/quotes/:qid': () => ['quotes.create'],
      'POST /api/quotes/:qid/files': () => ['quotes.create'],
      'PATCH /api/quotes/:qid/files': () => ['quotes.create'],
      'PATCH /api/quotes/:qid': (u) => (sides(u.role).china ? ['quotes.create'] : ['quotes.customer', 'prices.inr']),
      'PUT /api/quotes/:qid/customer': () => ['quotes.customer', 'prices.inr'],
      'POST /api/quotes/:qid/pdf': () => ['quotes.customer', 'prices.inr'],
      'GET /api/quotes/:qid/pdf': (u) => (fullView(u.role) ? [] : ['quotes.customer', 'prices.inr']),
      'POST /api/quotes/:qid/status': () => ['quotes.customer'],
      'POST /api/leads/:id/rejection/revise': () => ['quotes.customer'],
      'POST /api/quotes/:qid/send-back': () => ['quotes.view'],
      'POST /api/quotes/:qid/resubmit': () => ['quotes.create'],
      'POST /api/leads/:id/rejection/close': () => ['quotes.customer'],
      'POST /api/quotes/:qid/order': () => ['orders.create'],
      'PATCH /api/orders/:id': (_u, b) => { const k = Object.keys(b); const r: string[] = [];
        if (k.some((x) => PAY.includes(x))) r.push('orders.payment'); if (k.some((x) => INR.includes(x))) r.push('prices.inr');
        if (k.some((x) => !PAY.includes(x))) r.push('orders.production'); return r; },
      'PATCH /api/shipments/:id': () => ['orders.production'],
      'GET /api/customers': () => ['customers.view'],
      'GET /api/customers/:id': () => ['customers.view'],
      'POST /api/customers': () => ['customers.edit'],
      'PATCH /api/customers/:id': () => ['customers.edit'],
      'POST /api/customers/:id/merge': () => ['customers.edit'],
      'DELETE /api/customers/:id': () => ['customers.edit'],
      'GET /api/leads/:id/customer': () => ['customers.view'],
      'POST /api/leads/:id/customer': () => ['customers.edit'],
      'GET /api/suppliers': () => ['suppliers.view'],
      'GET /api/suppliers/:id': () => ['suppliers.view'],
      'POST /api/suppliers': () => ['suppliers.edit'],
      'PATCH /api/suppliers/:id': () => ['suppliers.edit'],
      'DELETE /api/suppliers/:id': () => ['suppliers.edit'],
      'GET /api/sla/report': () => ['reports.view'],
      'PUT /api/settings/sla': () => ['settings.sla'],
      'DELETE /api/records/leads/:id': () => ['leads.delete'],
      'POST /api/leads/bulk-delete': () => ['leads.delete'],
      'GET /api/export/:kind': () => ['data.export'],
    };
    api.addHook('preHandler', async (req) => {
      const g = req.user && GATES[`${req.method} ${req.routeOptions.url}`];
      if (g) for (const k of g(req.user!, (req.body && typeof req.body === 'object' ? req.body : {}) as Rec)) need(req.user!, k);
    });
    // Without `prices.inr` the INR selling side (customer quote, agreed price, advance) is removed from quote/order responses.
    const INR_KEYS = new Set(['clientPrice', 'clientCurrency', 'clientNotes', 'cq', 'cqTotals', 'pdfToken', 'pdfUrl', 'agreedPrice', 'advance', 'total']);
    const stripInr = (v: unknown): unknown => Array.isArray(v) ? v.map(stripInr) : v && typeof v === 'object' && !(v instanceof Buffer)
      ? Object.fromEntries(Object.entries(v).filter(([k]) => !INR_KEYS.has(k)).map(([k, x]) => [k, stripInr(x)])) : v;
    api.addHook('preSerialization', async (req, _reply, payload) => {
      const u = req.user; if (!u || u.role === 'SUPER_ADMIN' || !sides(u.role).india || can(u, 'prices.inr')) return payload;
      return /^\/api\/(quotes|orders|leads\/[^/]+\/quotes)/.test(req.url) ? stripInr(payload) : payload;
    });
    // Live data: after any successful write, tell every open stream what changed (type + ids only; clients refetch through role-filtered endpoints).
    api.addHook('onResponse', async (req, reply) => {
      if (req.method === 'GET' || reply.statusCode >= 400) return;
      const path = req.url.split('?')[0]; let m: RegExpMatchArray | null; let type = '', id: string | null = null, leadId: string | null = null;
      if (/^\/api\/leads\/[^/]+\/chat(\/|$)/.test(path)) return; // staff chat is announced by the chat routes themselves; it does not change the lead (announcing it too fed the chat reload loop)
      if ((m = path.match(/^\/api\/(?:records\/leads|leads)\/([^/]+)(\/quotes)?/))) { type = m[2] ? 'quote' : 'lead'; id = m[1]; leadId = m[1]; }
      else if (path === '/api/records/leads') { type = 'lead'; }
      else if ((m = path.match(/^\/api\/quotes\/([^/]+)(\/order)?/))) { type = m[2] ? 'order' : 'quote'; id = m[1]; leadId = (await quotes.get(m[1]))?.leadId ?? null; }
      else if ((m = path.match(/^\/api\/orders\/([^/]+)/))) { type = 'order'; id = m[1]; leadId = (await orders.get(m[1]))?.leadId ?? null; }
      else if ((m = path.match(/^\/api\/shipments\/([^/]+)/))) { type = 'shipment'; id = m[1]; leadId = (await ships.get(m[1]))?.leadId ?? null; }
      else if (path.startsWith('/api/suppliers')) type = 'supplier';
      else if (path.startsWith('/api/customers')) type = 'customer';
      else return;
      await liveData({ type, id, leadId, ...(req.method === 'DELETE' && /^\/api\/(?:records\/leads|leads)\/[^/]+$/.test(path) ? { deleted: true } : {}), at: Date.now() });
    });
    api.get('/api/me', async (req) => me(req.user!));
    // Per-user UI language (devices also keep their own choice).
    api.patch<{ Body: { language?: string } }>('/api/me', async (req, reply) => {
      try { return me(await o.users.setLanguage(req.user!.id, String(req.body?.language ?? ''))); }
      catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
    });
    api.post<{ Body: { currentPassword: string; newPassword: string } }>('/api/me/password', async (req, reply) => {
      if (!(await o.users.verify(req.user!.email, req.body?.currentPassword ?? ''))) return reply.code(400).send({ error: 'Current password is wrong' });
      try { await o.users.setPassword(req.user!.id, String(req.body.newPassword ?? '')); } catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
      // All other sessions are revoked (token version bumped); this device gets a fresh token.
      const nu = o.users.byId(req.user!.id)!;
      const rq = (req.body ?? {}) as { refresh?: boolean; device?: string };
      return { token: sign(nu), ...(rq.refresh ? { refreshToken: await issueRefresh(nu, rq.device) } : {}) };
    });
    api.post('/api/me/avatar', async (req) => { await avatars.set(req.user!.id, await readImage(req)); return me(req.user!); });
    api.delete('/api/me/avatar', async (req) => { await avatars.remove(req.user!.id); return me(req.user!); });
    // Names + pictures of active staff, to show avatars next to names (timeline, notifications…).
    api.get('/api/people', async () => { const a = avatars.urls(); return { data: o.users.list().filter((u) => u.active).map((u) => ({ id: u.id, name: u.name, avatarUrl: a.get(u.id) ?? null })) }; });

    // ---- Enquiry attachments: only for a lead the user can read. Never a public URL. ----
    const attLead = async (req: FastifyRequest<{ Params: { id: string } }>) => {
      // Product photos/documents: any side that can read the lead (China only sees China-assigned leads).
      const role = req.user!.role;
      const r = await leadDb.get(req.params.id);
      if (!r || !readFilter('lead', r, await ctxOf(role))) throw Object.assign(new Error('Not found'), { status: 404 });
      const sc = await scope(req.user!); if (sc && !sc.has(String(r.id))) throw Object.assign(new Error('Not found'), { status: 404 });
      return String(r.id);
    };

    // ---- Native India↔China staff chat (inboxes, custom roles, quote references) ----
    const chatStore = new ChatStore(o.db, perms, uploads, assign);
    const canReadLead = async (u: User, leadId: string) => {
      const r = await leadDb.get(leadId);
      if (!r || !readFilter('lead', r, await ctxOf(u.role))) return false;
      const sc = await scope(u); if (sc && !sc.has(String(r.id))) return false;
      return true;
    };
    // ---- Email channel (team inboxes). Disabled unless EMAIL_CHANNEL_ENABLED + provider are configured. ----
    const emailConfig = baseEmailConfig;
    baseEmailSender = o.emailSender ?? senderFromConfig(emailConfig);
    const email = new EmailChannel({
      db: o.db, uploads, config: emailConfig, sender: baseEmailSender,
      live: liveData, userById: (id) => o.users.byId(id) ?? undefined, staffUsers: () => o.users.list(), now: o.now,
      notify: async (side, conversationId, recipients, byName, preview) => {
        if (!recipients.length) return;
        await assign.notify(recipients, {
          leadId: null, leadRef: side === 'SUPPLIER' ? 'Supplier email' : 'Support', product: null, kind: 'CHAT_MESSAGE',
          office: side === 'SUPPLIER' ? 'CHINA' : 'INDIA', byName, detail: preview.slice(0, 140), conversationId,
        });
      },
    });
    registerStaffChat(api, {
      chat: chatStore, roles: customRoles, quotes, leads: leadDb, uploads, assign, users: o.users, perms,
      attLead, need, liveData, canReadLead, readMultipart, stripImageMetadata, names: userNames, email,
      // A staff reply on a customer's own support chat → the customer's bell / app inbox for EVERY message (so the sound and badge never miss one);
      // only the email and app-push rows are throttled to one per chat per 15 minutes.
      onSupportReply: async (conv, preview, messageId) => {
        const r = await o.db.get("SELECT customer_id FROM chat_conversations WHERE id = ? AND kind = 'CUSTOMER_SUPPORT'", conv.id); if (!r?.customer_id) return;
        const text = String(preview ?? '').replace(/\s+/g, ' ').trim();
        await notifyCustomer(r.customer_id, 'SUPPORT_REPLY', { reference: 'Support', label: text.length > 56 ? `${text.slice(0, 55)}…` : text || 'Attachment' },
          `chat:${conv.id}:${Math.floor(Date.now() / 900_000)}`, { kind: 'support', id: conv.id }, `chat:${conv.id}:${messageId ?? randomUUID()}`);
      },
    });
    registerPublicEmail(app, email);
    registerStaffEmail(api, email, {
      linkSupplierLead: async (u, conversationId, leadId) => {
        const conv = await chatStore.get(conversationId);
        if (!conv || conv.kind !== 'SUPPLIER_EMAIL' || !canAccessSupplierEmail(u) || !(await chatStore.canAccessId(u, conv.id, null))) {
          throw Object.assign(new Error('Not found'), { status: 404 });
        }
        if (leadId && !(await canReadLead(u, leadId))) throw Object.assign(new Error('Not found'), { status: 404 });
        await o.db.run('UPDATE chat_conversations SET linked_lead_id = ? WHERE id = ?', leadId, conv.id);
        liveData({ type: 'chat', sub: 'link', conversationId: conv.id, kind: 'SUPPLIER_EMAIL', leadId: null });
      },
    });
    app.decorate('emailChannel', email);
    emailChannel = email; integrations.reapply('support_email'); // saved Integrations settings, if any, take over from env
    const emailTick = o.emailTickMs ?? 300_000;
    if (emailTick > 0) { // always on: a no-op while the channel is off, so saving settings later needs no restart
      const t = setInterval(() => { email.unreadDigest().catch((e) => app.log.warn(e, 'chat email digest failed')); }, emailTick);
      t.unref?.(); app.addHook('onClose', async () => clearInterval(t));
    }
    const supportStore = new SupportStore(o.db, o.bus, chatStore);
    // Who is alerted about website / portal / partner-site support chats: every active user who may work the Customer
    // support desk (India roles, Marketplace Team, super admin with chat access; never China or suppliers). This used to be
    // "members of the support inbox", and membership is only created when someone first opens chat, so staff who had never
    // opened chat were never notified.
    const supportStaffIds = async () => o.users.list()
      .filter((u) => u.active && canAccessSupportInbox(u) && chatStore.supportDesk(u))
      .map((u) => u.id);
    // Who can make the desk show "Online": active India side / Marketplace / super admin users who may work the Customer support desk
    // (never China or suppliers), whether or not they have opened the chat yet.
    const presence = new Presence(o.bus, async () => o.users.list().filter((u) => u.active && chatStore.supportDesk(u)).map((u) => u.id));
    // Staff Online/Offline flips and customers coming/going are pushed over the live streams the moment they happen.
    presence.onChange = (online) => { void liveData({ type: 'presence', online }); };
    presence.start();
    const customerPresence = new CustomerPresence(o.bus, o.db);
    customerPresence.onChange = (customerId, online) => { void liveData({ type: 'cpresence', customerId, online }); };
    customerPresence.start();
    app.addHook('onClose', async () => { presence.stop(); customerPresence.stop(); });
    const supportDeps = {
      presence, customerPresence,
      support: supportStore, chat: chatStore, uploads, assign, jwtSecret: o.jwtSecret, liveData,
      readMultipart, stripImageMetadata, names: userNames, lookupProduct, createSupportLead,
      customerOwnsLead, customerOwnsOrder,
      leadRefOf: async (id: string) => ((await leadDb.get(id))?.leadRef as string | undefined) ?? null,
      onLive: onLiveData,
      supportStaffIds,
      customerFor: async (u: User, ref: { leadId?: string; customerId?: string }) => {
        if (ref.leadId && !(await canReadLead(u, ref.leadId))) return null;
        const cid = ref.leadId ? await customers.customerOf(ref.leadId) : ref.customerId;
        const c = cid ? await customers.get(cid) : null;
        return c ? { id: c.id, name: String(c.name ?? ''), email: (c.email as string | null) ?? null, phone: (c.phone as string | null) ?? null } : null;
      },
      onCustomerSeen: async (customerUserId: string, conversationId: string) => {
        const n = await o.db.run("UPDATE customer_notifications SET read_at = now() WHERE customer_user_id = ? AND target_kind = 'support' AND target_id = ? AND read_at IS NULL", customerUserId, conversationId);
        if (n > 0) notifier.onInApp?.(customerUserId); // refresh the bell count in the portal's other tabs
      },
      onStaffMessage: async (conv: { id: string; customerId: string }, preview: string, messageId?: string) => {
        const text = String(preview ?? '').replace(/\s+/g, ' ').trim();
        await notifyCustomer(conv.customerId, 'SUPPORT_REPLY', { reference: 'Support', label: text.length > 56 ? `${text.slice(0, 55)}…` : text || 'Message' },
          `chat:${conv.id}:${Math.floor(Date.now() / 900_000)}`, { kind: 'support', id: conv.id }, `chat:${conv.id}:${messageId ?? randomUUID()}`);
      },
    };
    registerStaffSupport(api, supportDeps);
    registerPublicSupport(app, supportDeps);
    registerEmbedSupport(app, supportDeps, parseEmbedOrigins(o.supportEmbedOrigins ?? process.env.SUPPORT_EMBED_ORIGINS ?? DEFAULT_EMBED_ORIGINS));
    // Embeddable widget for partner sites (loaded with <script src>; API calls are CORS-checked separately).
    const embedJs = new URL('../assets/embed/support-chat.js', import.meta.url);
    app.get('/embed/support-chat.js', async (_req, reply) => {
      if (!existsSync(embedJs)) return reply.code(404).send({ error: 'Not found' });
      return reply.header('content-type', 'application/javascript; charset=utf-8')
        .header('cache-control', 'public, max-age=300')
        .header('cross-origin-resource-policy', 'cross-origin')
        .send(createReadStream(embedJs));
    });
        const hideInvoice = (u: User) => sides(u.role).china && !fullView(u.role);
    api.get<{ Params: { id: string } }>('/api/leads/:id/attachments', async (req) => {
      const list = uploads.list(await attLead(req));
      return { data: hideInvoice(req.user!) ? list.filter((a) => a.kind !== 'INVOICE') : list };
    });
    const sendFile = (req: FastifyRequest, reply: any, f: { meta: { mime: string; name: string }; path: string; size: number }, name = f.meta.name) => {
      const inline = /^image\/(jpeg|png|webp)$|^application\/pdf$|^video\//.test(f.meta.mime);
      reply.header('content-type', f.meta.mime).header('cache-control', 'private, no-store').header('accept-ranges', 'bytes')
        .header('content-security-policy', "default-src 'none'; sandbox")
        .header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`);
      // HTTP Range so videos can be played/seeked without downloading the whole file first. Original bytes, never re-encoded.
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
      if (m && (m[1] || m[2])) {
        let start = m[1] ? Number(m[1]) : Math.max(0, f.size - Number(m[2])), end = m[1] && m[2] ? Math.min(Number(m[2]), f.size - 1) : f.size - 1;
        if (start >= f.size || start > end) return reply.code(416).header('content-range', `bytes */${f.size}`).send();
        return reply.code(206).header('content-range', `bytes ${start}-${end}/${f.size}`).header('content-length', end - start + 1)
          .send(createReadStream(f.path, { start, end }));
      }
      return reply.header('content-length', f.size).send(createReadStream(f.path));
    };
    api.get<{ Params: { id: string; fid: string } }>('/api/leads/:id/attachments/:fid', async (req, reply) => {
      const f = uploads.file(await attLead(req), req.params.fid);
      if (!f) return reply.code(404).send({ error: 'Not found' });
      if (hideInvoice(req.user!) && f.meta.kind === 'INVOICE') return reply.code(404).send({ error: 'Not found' });
      return sendFile(req, reply, f);
    });
    // India side (and super admin) attach product photos/videos to a lead from the web or Android app.
    const attWrite = async (req: FastifyRequest<{ Params: { id: string } }>) => {
      if (!sides(req.user!.role).india) throw new Forbidden('Only the India office can change lead files');
      return attLead(req);
    };
    const syncCount = (leadId: string, list: Parameters<typeof mediaSync>[1]) => mediaSync(leadId, list);
    api.post<{ Params: { id: string } }>('/api/leads/:id/attachments', async (req, reply) => {
      const id = await attWrite(req);
      if (!req.isMultipart()) return reply.code(400).send({ error: 'multipart/form-data expected' });
      const m = await readMultipart(req, MAX_STAFF_FILES);
      if (m.err) return reply.code(m.err.status).send({ error: m.err.error, code: m.err.code });
      if (uploads.list(id).length + m.files.length > 30) { uploads.discard(m.files); return reply.code(413).send({ error: 'Up to 30 files per lead', code: 'count' }); }
      const list = uploads.commit(id, m.files, req.user!.id);
      await syncCount(id, list);
      await ev(id, 'MEDIA_ADDED', req.user!, { count: m.files.length });
      return reply.code(201).send({ data: list });
    });
    api.delete<{ Params: { id: string; fid: string } }>('/api/leads/:id/attachments/:fid', async (req, reply) => {
      // Any signed-in user who can see this lead may delete its media (attLead 404s otherwise).
      const id = await attLead(req), u = req.user!;
      const meta = uploads.list(id).find((f) => f.id === req.params.fid); if (!meta) return reply.code(404).send({ error: 'Not found' });
      const rest = uploads.remove(id, req.params.fid)!;
      await syncCount(id, rest);
      await ev(id, 'MEDIA_REMOVED', u, { name: meta.name });
      return { data: rest };
    });

    // ---- Supplier quotes on a lead (China writes; India reads a redacted view + adds its selling price) ----
    const qKey = (id: string) => `q_${id.replace(/-/g, '')}`.slice(0, 64);
    const quoteOf = async (req: FastifyRequest<{ Params: { qid: string } }>) => {
      const q = await quotes.get(req.params.qid);
      if (!q) throw Object.assign(new Error('Not found'), { status: 404 });
      await attLead({ ...req, params: { id: q.leadId } } as any); // 404 unless this user can read the lead
      return q;
    };
    const canEditQuote = (role: Role, uid: string, q: Quote) => role === 'SUPER_ADMIN' || role === 'CHINA_ADMIN' || (role === 'CHINA_STAFF' && q.createdBy === uid);
    /** China + super admin: everything. India: no supplier id/identity/contact, neutral file names. */
    const viewQuote = async (u: { role: Role; id: string }, q: Quote, i: number, ref: string | null) => {
      const role = u.role;
      const s = viewSides(role), names = userNames();
      const files = uploads.list(qKey(q.id));
      const packing = quoteCarton(q);
      const base = { id: q.id, leadId: q.leadId, product: q.product, unitPrice: q.unitPrice, currency: q.currency, moq: q.moq, leadTime: q.leadTime,
        validity: q.validity, notes: q.notes, createdAt: q.createdAt, updatedAt: q.updatedAt,
        shipCost: q.shipCost, shipCurrency: q.shipCurrency, shipTerm: q.shipTerm, shipMode: q.shipMode, shipPort: q.shipPort, shipTransit: q.shipTransit,
        cartonLengthCm: q.cartonLengthCm, cartonWidthCm: q.cartonWidthCm, cartonHeightCm: q.cartonHeightCm,
        cartonUnits: q.cartonUnits, cartonGrossKg: q.cartonGrossKg, cartonNetKg: q.cartonNetKg, packing,
        status: q.status, sentAt: q.sentAt, decidedAt: q.decidedAt, rejectReason: q.rejectReason, revision: q.revision,
        revRequest: q.revRequest ? { note: q.revRequest.note, at: q.revRequest.at, byName: (q.revRequest.by && names.get(q.revRequest.by)) || null } : null, orderId: (await orders.byQuote(q.id))?.id ?? null };
      const client = { clientPrice: q.clientPrice, clientCurrency: q.clientCurrency, clientNotes: q.clientNotes, cq: q.cq, cqTotals: q.cq ? cqTotals(q.cq) : null,
        pdfUrl: q.pdfToken ? `/api/public/cq/${q.pdfToken}.pdf` : null };
      if (s.china) {
        const sup = q.supplierId ? await quotes.supplier(q.supplierId) : null;
        return { ...base, ...(s.india ? client : {}), supplierId: q.supplierId, supplier: sup, createdBy: q.createdBy, createdByName: names.get(q.createdBy) ?? null, canEdit: canEditQuote(role, u.id, q), files };
      }
      return { ...base, ...client, label: `${ref ?? 'Quote'}-Q${i + 1}`,
        files: files.map((f, k) => ({ ...f, name: `${ref ?? 'quote'}-Q${i + 1}-${k + 1}${(/\.[A-Za-z0-9]{1,5}$/.exec(f.name)?.[0] ?? '').toLowerCase()}` })) };
    };
    const leadRefOf = async (id: string) => ((await leadDb.get(id))?.leadRef as string | undefined) ?? null;
    const chinaOnly = (role: Role) => { if (!sides(role).china) throw new Forbidden('Only the China office can do this'); };
    /** Read-only gate: the China office, super admin and the Marketplace Team (full read view). */
    const chinaView = (role: Role) => { if (!viewSides(role).china) throw new Forbidden('Only the China office can do this'); };
    api.get<{ Params: { id: string } }>('/api/leads/:id/quotes', async (req) => {
      need(req.user!, 'quotes.view');
      const id = await attLead(req), ref = await leadRefOf(id);
      return { data: await Promise.all((await quotes.list(id)).map((q, i) => viewQuote(req.user!, q, i, ref))) };
    });
    api.post<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/leads/:id/quotes', async (req, reply) => {
      chinaOnly(req.user!.role);
      const id = await attLead(req);
      if ((await quotes.count(id)) >= 50) return reply.code(413).send({ error: 'Up to 50 quotes per lead' });
      let body = { ...(req.body ?? {}) } as Record<string, unknown>;
      if (body.newSupplier && typeof body.newSupplier === 'object') body.supplierId = (await quotes.addSupplier(body.newSupplier as any, req.user!.id)).id;
      const q = await quotes.create(id, body, req.user!.id);
      const list = await quotes.list(id);
      await ev(id, 'QUOTE_ADDED', req.user!, { n: list.findIndex((x) => x.id === q.id) + 1, supplier: q.supplierId ? (await quotes.supplier(q.supplierId))?.name ?? null : null });
      await syncFromSourcing(id, req.user!.id, { quoteId: q.id });
      return reply.code(201).send({ data: await viewQuote(req.user!, q, list.findIndex((x) => x.id === q.id), await leadRefOf(id)) });
    });
    api.patch<{ Params: { qid: string }; Body: Record<string, unknown> }>('/api/quotes/:qid', async (req) => {
      const q = await quoteOf(req), role = req.user!.role, s = sides(role), b = { ...(req.body ?? {}) };
      const clientKeys = ['clientPrice', 'clientCurrency', 'clientNotes'];
      let n = q;
      if (clientKeys.some((k) => k in b)) {
        if (!s.india) throw new Forbidden('Only the India office sets the customer price');
        n = await quotes.setClient(q.id, Object.fromEntries(clientKeys.filter((k) => k in b).map((k) => [k, b[k]])));
      }
      const chinaKeys = Object.keys(b).filter((k) => !clientKeys.includes(k));
      if (chinaKeys.length) {
        if (!canEditQuote(role, req.user!.id, q)) throw new Forbidden('Only the China staff who added this quote (or a China admin) can edit it');
        if (b.newSupplier && typeof b.newSupplier === 'object') b.supplierId = (await quotes.addSupplier(b.newSupplier as any, req.user!.id)).id;
        delete b.newSupplier; for (const k of clientKeys) delete b[k];
        n = await quotes.update(q.id, b);
      }
      const list = await quotes.list(q.leadId), qn = list.findIndex((x) => x.id === n.id) + 1;
      if (chinaKeys.length) await ev(q.leadId, 'QUOTE_EDITED', req.user!, { n: qn });
      if (chinaKeys.length) await syncFromSourcing(q.leadId, req.user!.id, { quoteId: n.id });
      if (clientKeys.some((k) => k in (req.body ?? {}))) await ev(q.leadId, 'CQ_PREPARED', req.user!, { n: qn, edit: true }, 'INDIA');
      return { data: await viewQuote(req.user!, n, list.findIndex((x) => x.id === n.id), await leadRefOf(q.leadId)) };
    });
    api.delete<{ Params: { qid: string } }>('/api/quotes/:qid', async (req, reply) => {
      const q = await quoteOf(req);
      if (!canEditQuote(req.user!.role, req.user!.id, q)) throw new Forbidden('Only the China staff who added this quote (or a China admin) can delete it');
      await quotes.remove(q.id); uploads.removeAll(qKey(q.id)); await mediaSync(qKey(q.id), []); { const x = await orders.byQuote(q.id); if (x) await ships.removeOrder(x.id); } await orders.removeQuote(q.id);
      return reply.code(204).send();
    });
    api.post<{ Params: { qid: string } }>('/api/quotes/:qid/files', async (req, reply) => {
      const q = await quoteOf(req);
      if (!canEditQuote(req.user!.role, req.user!.id, q)) throw new Forbidden('Only the China staff who added this quote (or a China admin) can add files');
      if (!req.isMultipart()) return reply.code(400).send({ error: 'multipart/form-data expected' });
      const m = await readMultipart(req, MAX_STAFF_FILES);
      if (m.err) return reply.code(m.err.status).send({ error: m.err.error, code: m.err.code });
      if (uploads.list(qKey(q.id)).length + m.files.length > 30) { uploads.discard(m.files); return reply.code(413).send({ error: 'Up to 30 files per quote', code: 'count' }); }
      await stripImageMetadata(m.files);
      await mediaSync(qKey(q.id), uploads.commit(qKey(q.id), m.files, req.user!.id));
      await syncFromSourcing(q.leadId, req.user!.id, { quoteId: q.id });
      const list = await quotes.list(q.leadId);
      return reply.code(201).send({ data: await viewQuote(req.user!, q, list.findIndex((x) => x.id === q.id), await leadRefOf(q.leadId)) });
    });
    api.get<{ Params: { qid: string; fid: string } }>('/api/quotes/:qid/files/:fid', async (req, reply) => {
      const q = await quoteOf(req);
      const all = uploads.list(qKey(q.id)), k = all.findIndex((a) => a.id === req.params.fid);
      const f = uploads.file(qKey(q.id), req.params.fid);
      if (!f) return reply.code(404).send({ error: 'Not found' });
      if (viewSides(req.user!.role).china) return sendFile(req, reply, f);
      const ref = await leadRefOf(q.leadId), i = (await quotes.list(q.leadId)).findIndex((x) => x.id === q.id);
      return sendFile(req, reply, f, `${ref ?? 'quote'}-Q${i + 1}-${k + 1}${(/\.[A-Za-z0-9]{1,5}$/.exec(f.meta.name)?.[0] ?? '').toLowerCase()}`);
    });
    api.delete<{ Params: { qid: string; fid: string } }>('/api/quotes/:qid/files/:fid', async (req, reply) => {
      const q = await quoteOf(req);
      if (!canEditQuote(req.user!.role, req.user!.id, q)) throw new Forbidden('Only the China staff who added this quote (or a China admin) can delete files');
      const u = req.user!, meta = uploads.list(qKey(q.id)).find((f) => f.id === req.params.fid); if (!meta) return reply.code(404).send({ error: 'Not found' });
      const rest = uploads.remove(qKey(q.id), req.params.fid)!;
      await mediaSync(qKey(q.id), rest);
      await ev(q.leadId, 'MEDIA_REMOVED', u, { quote: true });
      await syncFromSourcing(q.leadId, req.user!.id, { quoteId: q.id });
      return reply.code(204).send();
    });
    api.patch<{ Params: { qid: string }; Body: { order?: string[]; cover?: string | null } }>('/api/quotes/:qid/files', async (req, reply) => {
      const q = await quoteOf(req);
      if (!canEditQuote(req.user!.role, req.user!.id, q)) throw new Forbidden('Only the China staff who added this quote (or a China admin) can reorder files');
      const b = req.body ?? {};
      if (!Array.isArray(b.order) && b.cover === undefined) return reply.code(400).send({ error: 'order or cover is required' });
      await mediaSync(qKey(q.id), uploads.reorder(qKey(q.id), { order: Array.isArray(b.order) ? b.order.map(String) : undefined, cover: b.cover === undefined ? undefined : (b.cover ? String(b.cover) : null) }));
      await syncFromSourcing(q.leadId, req.user!.id, { quoteId: q.id });
      const list = await quotes.list(q.leadId);
      return { data: await viewQuote(req.user!, q, list.findIndex((x) => x.id === q.id), await leadRefOf(q.leadId)) };
    });
    // ---- All quotes across leads (role-filtered) ----
    const readableLeads = async (u: User) => {
      const [rows, ctx, sc] = await Promise.all([leadDb.list(), ctxOf(u.role), scope(u)]);
      const all = await assign.all(), names = userNames(), m = new Map<string, Rec>();
      for (const r of rows) { const f = readFilter('lead', r, ctx); if (f && (!sc || sc.has(String(f.id)))) m.set(String(f.id), await decorate(f, all.get(String(f.id)), names)); }
      return m;
    };
    const quoteRow = async (u: { role: Role; id: string }, q: Quote, lead: Rec, keepFiles = false) => {
      const i = (await quotes.list(q.leadId)).findIndex((x) => x.id === q.id);
      const v: any = await viewQuote(u, q, i, (lead.leadRef as string) ?? null);
      if (!keepFiles) delete v.files; // the all-quotes list omits files; single-quote responses keep them (the lead panel renders them)
      return { ...v, label: `${lead.leadRef ?? 'Quote'}-Q${i + 1}`, leadRef: lead.leadRef ?? null, leadStatus: lead.status ?? null, ownerOffice: lead.ownerOffice,
        assignedTo: lead.assignedTo ?? null, assignedToName: lead.assignedToName ?? null, raisedBy: lead.raisedBy ?? null };
    };
    api.get<{ Querystring: { status?: string; office?: string; mine?: string } }>('/api/quotes', async (req) => {
      need(req.user!, 'quotes.view');
      const u = req.user!, leads = await readableLeads(u), q = req.query ?? {};
      let rows = await Promise.all((await quotes.all()).filter((x) => leads.has(x.leadId)).map((x) => quoteRow(u, x, leads.get(x.leadId)!)));
      if (q.status) rows = rows.filter((r) => r.status === String(q.status).toUpperCase());
      if (q.office) rows = rows.filter((r) => r.ownerOffice === String(q.office).toUpperCase());
      if (q.mine === '1' || q.mine === 'true') rows = rows.filter((r) => r.assignedTo === u.id || r.raisedBy === u.id || (r as any).createdBy === u.id);
      return { data: rows };
    });
    const indiaOnly = (role: Role) => { if (!sides(role).india) throw new Forbidden('Only the India office can do this'); };
    const leadOf = async (id: string) => { const l = await leadDb.get(id); if (!l) throw Object.assign(new Error('Not found'), { status: 404 }); return l; };
    const refresh = async (u: User, q: Quote) => { const l = await leadOf(q.leadId); return quoteRow(u, (await quotes.get(q.id))!, await decorate(l, await assign.get(q.leadId), userNames()), true); };
    /** Notify about a lead-level event (quote decided, order created/updated). */
    const tell = async (recips: (string | null | undefined)[], lead: Rec, kind: 'QUOTE_ACCEPTED' | 'QUOTE_REJECTED' | 'QUOTE_REVERTED' | 'ORDER_NEW' | 'ORDER_UPDATE' | 'SHIPMENT_UPDATE' | 'ORDER_SHIPPED' | 'LEAD_CLOSED', office: Office, actor: { id: string; name: string }) => {
      const ids = [...new Set(recips.filter((x): x is string => !!x && x !== actor.id && !!o.users.byId(x)?.active))];
      if (ids.length) await assign.notify(ids, { leadId: String(lead.id), leadRef: (lead.leadRef as string) ?? null, product: (lead.productInterest as string) ?? null, kind, office, byName: actor.name });
    };
    /** India side of a lead: its raiser/assignee, else India admins + super admin. China side: who quoted, else China assignee, else China admins. */
    const indiaPeople = async (leadId: string) => { const a = await assign.get(leadId); const p = [a?.ownerOffice === 'INDIA' ? a?.assignedTo : null, a?.raisedBy].filter(Boolean) as string[]; return p.length ? p : queueWatchers('INDIA'); };
    const chinaPeople = async (q: Quote) => { const a = await assign.get(q.leadId); const p = [q.createdBy, a?.ownerOffice === 'CHINA' ? a?.assignedTo : null].filter((x) => x && officeOf(o.users.byId(x)?.role as Role) === 'CHINA') as string[]; return p.length ? p : queueWatchers('CHINA'); };
    api.put<{ Params: { qid: string }; Body: Record<string, unknown> }>('/api/quotes/:qid/customer', async (req) => {
      indiaOnly(req.user!.role); const q = await quoteOf(req);
      const n = await quotes.setCustomer(q.id, req.body ?? {});
      await ev(q.leadId, 'CQ_PREPARED', req.user!, { n: (await quotes.list(q.leadId)).findIndex((x) => x.id === q.id) + 1, edit: !!q.cq }, 'INDIA');
      return { data: await refresh(req.user!, n) };
    });
    api.post<{ Params: { qid: string } }>('/api/quotes/:qid/pdf', async (req) => {
      indiaOnly(req.user!.role); const q = await quoteOf(req);
      if (!q.cq) throw bad('Prepare the customer quote first');
      if (!q.pdfToken) await quotes.setToken(q.id, randomBytes(32).toString('base64url'));
      return { data: await refresh(req.user!, q) };
    });
    /**
     * The one customer-decision flow for a quote, used by India staff and by the customer portal.
     * `actor` is the staff user (null for a customer); `by` names who decided (notifications, rejection record).
     */
    const applyQuoteStatus = async (actor: User | null, by: { id: string; name: string }, q: Quote, b: Rec & { status?: string; reason?: string }) => {
      const st = String(b.status ?? '').toUpperCase() as Quote['status'];
      if (!QUOTE_STATUSES.includes(st)) throw bad('status must be DRAFT, SENT, ACCEPTED or REJECTED');
      if (st !== 'DRAFT' && !q.cq) throw bad('Prepare the customer quote first');
      if (q.status === 'ACCEPTED' && st !== 'ACCEPTED') throw new Forbidden('An accepted quote can only be reverted by the super admin (Revert acceptance)');
      const rcode = String((b as Rec).reasonCode ?? (st === 'REJECTED' && String(b.reason ?? '').trim() ? 'OTHER' : '')).toUpperCase();
      if (st === 'REJECTED' && !REJECT_REASONS.includes(rcode as any)) throw bad('A reason is required when the customer rejects');
      if (st === 'REJECTED' && rcode === 'OTHER' && !String(b.reason ?? '').trim()) throw bad('A reason is required when the customer rejects');
      if (st === 'DRAFT' && (await orders.byQuote(q.id))) throw bad('This quote already has an order');
      const prevLeadStatus = (await leadOf(q.leadId)).status ?? null;
      await quotes.setStatus(q.id, st, st === 'REJECTED' ? (String(b.reason ?? '').trim() || rcode) : b.reason);
      const lead = await leadOf(q.leadId), qn = (await quotes.list(q.leadId)).findIndex((x) => x.id === q.id) + 1;
      if (st !== q.status && st !== 'DRAFT') {
        await ev(q.leadId, st === 'SENT' ? 'CQ_SENT' : st === 'ACCEPTED' ? 'CQ_ACCEPTED' : 'CQ_REJECTED', actor, { n: qn, ...(actor ? {} : { byCustomer: true }), ...(st === 'REJECTED' ? { reasonCode: rcode, reason: String(b.reason ?? '').trim().slice(0, 500) } : {}), ...(st === 'ACCEPTED' ? { quoteId: q.id, prevLeadStatus, prevQuoteStatus: q.status } : {}) });
        await stopClock(q.leadId, 'INDIA'); // sending (or closing) the customer quote is India's next action
      }
      if (st === 'ACCEPTED') {
        const p = await rejects.pending(q.leadId); if (p) await rejects.resolve(p.id, 'REVISE', by.id, {});
        const patch: Rec = { status: 'WON' };
        await leadDb.update(q.leadId, patch); Object.assign(lead, patch);
        await tell(await chinaPeople(q), lead, 'QUOTE_ACCEPTED', 'CHINA', by);
        if (!actor) await tell(await indiaPeople(q.leadId), lead, 'QUOTE_ACCEPTED', 'INDIA', by); // India reviews and creates the order (never automatic)
      }
      if (st === 'REJECTED') {
        // Not LOST yet: back to the India owner (raiser) with "Rejected – action needed".
        await rejects.add(q.leadId, q.id, rcode, b.reason, by.id);
        await handoff(lead, actor, 'INDIA', undefined);
        await tell(await chinaPeople(q), lead, 'QUOTE_REJECTED', 'CHINA', by);
        if (!actor) await tell(await indiaPeople(q.leadId), lead, 'QUOTE_REJECTED', 'INDIA', by);
      }
      return quotes.get(q.id);
    };
    api.post<{ Params: { qid: string }; Body: { status?: string; reason?: string } }>('/api/quotes/:qid/status', async (req) => {
      const u = req.user!; indiaOnly(u.role); const q = await quoteOf(req);
      await applyQuoteStatus(u, u, q, req.body ?? {});
      return { data: await refresh(u, q) };
    });
    // ---- Super admin: undo a customer acceptance recorded by mistake ----
    /** Order "progress" that makes a revert destructive: any payment, production past NEW, or shipment past PENDING. */
    const orderProgress = async (ord: Order) => {
      const shp = await ships.byOrder(ord.id), why: string[] = [];
      if (ord.paymentStatus !== 'PENDING' || Number(ord.advance ?? 0) > 0) why.push('payment');
      if (ord.production && ord.production !== 'NEW') why.push('production');
      if (shp && shp.status && shp.status !== 'PENDING') why.push('shipment');
      if (ord.closedAt) why.push('closed');
      return why;
    };
    api.get<{ Params: { qid: string } }>('/api/quotes/:qid/revert-acceptance', async (req) => {
      if (req.user!.role !== 'SUPER_ADMIN') throw new Forbidden('Only the super admin can revert an acceptance');
      const q = await quoteOf(req); const ord = await orders.byQuote(q.id);
      return { data: { status: q.status, canRevert: q.status === 'ACCEPTED', order: ord ? { id: ord.id, progress: await orderProgress(ord) } : null } };
    });
    api.post<{ Params: { qid: string }; Body: { reason?: string; to?: string; cancelOrder?: boolean; force?: boolean } }>('/api/quotes/:qid/revert-acceptance', async (req) => {
      const u = req.user!; if (u.role !== 'SUPER_ADMIN') throw new Forbidden('Only the super admin can revert an acceptance');
      const q = await quoteOf(req), b = req.body ?? {};
      if (q.status !== 'ACCEPTED') throw bad('Only an accepted quote can be reverted', 409);
      const reason = String(b.reason ?? '').trim();
      if (reason.length < 3) throw bad('A reason is required to revert an acceptance');
      const to = String(b.to ?? 'SENT').toUpperCase();
      if (!['SENT', 'DRAFT'].includes(to)) throw bad('to must be SENT or DRAFT');
      const ord = await orders.byQuote(q.id);
      let orderRemoved: string | null = null;
      if (ord) {
        const progress = await orderProgress(ord);
        if (!b.cancelOrder) throw bad(`An order was already created from this quote${progress.length ? ` (has ${progress.join(', ')})` : ''}. Cancel the order to revert.`, 409);
        if (progress.length && !b.force) throw bad(`The order already has ${progress.join(', ')}. Use force to cancel it anyway — this deletes the order and its shipment.`, 409);
        await ships.removeOrder(ord.id); await orders.removeQuote(q.id); orderRemoved = ord.id;
        await ev(q.leadId, 'ORDER_CANCELLED', u, { orderId: ord.id, forced: !!progress.length, progress, reason: reason.slice(0, 500) });
      }
      const evs = await wf.events(q.leadId);
      const acc = [...evs].reverse().find((e) => e.kind === 'CQ_ACCEPTED' && (!e.data.quoteId || e.data.quoteId === q.id));
      const lead = await leadOf(q.leadId);
      const prevLead = (acc?.data.prevLeadStatus as string | undefined) && acc!.data.prevLeadStatus !== 'WON' ? String(acc!.data.prevLeadStatus) : 'QUOTED';
      await quotes.setStatus(q.id, to as Quote['status'], null as any);
      if (lead.status === 'WON') { const patch: Rec = { status: prevLead }; await leadDb.update(q.leadId, patch); Object.assign(lead, patch); }
      const qn = (await quotes.list(q.leadId)).findIndex((x) => x.id === q.id) + 1;
      await ev(q.leadId, 'CQ_REVERTED', u, { n: qn, to, reason: reason.slice(0, 500), leadStatus: lead.status ?? null, orderRemoved });
      const recips = [...await indiaPeople(q.leadId), ...await chinaPeople(q)];
      await tell(recips, lead, 'QUOTE_REVERTED', 'INDIA', u);
      if (orderRemoved) await liveData({ type: 'order', id: orderRemoved, leadId: q.leadId, deleted: true, at: Date.now() });
      await liveData({ type: 'lead', id: q.leadId, leadId: q.leadId, at: Date.now() });
      return { data: await refresh(u, (await quotes.get(q.id))!) };
    });
    // ---- Send-back loop: China asks India for missing lead details; India asks China to revise a quote. ----
    // Notes are free text, shown to both offices on the timeline: nothing strips customer/supplier names typed into them.
    const noteOf = (b: Rec | undefined, required = true) => {
      const t = typeof b?.note === 'string' ? b.note.trim().slice(0, 2000) : '';
      if (required && !t) throw bad('A note is required');
      return t || null;
    };
    const sbOut = async (u: User, lead: Rec) => decorate(readFilter('lead', lead, await ctxOf(u.role))!, await assign.get(String(lead.id)), userNames());
    const activeChina = (id: string | null | undefined) => { const x = id ? o.users.byId(id) : null; return x && x.active && officeOf(x.role) === 'CHINA' ? x.id : null; };
    api.post<{ Params: { id: string }; Body: Rec }>('/api/leads/:id/send-back', async (req) => {
      const u = req.user!; chinaOnly(u.role);
      const id = await attLead(req), lead = await leadOf(id), a = await assign.get(id), note = noteOf(req.body)!;
      if ((a?.ownerOffice ?? (lead.assignedOffice === 'CHINA' ? 'CHINA' : 'INDIA')) !== 'CHINA') throw bad('Only a lead China is holding can be sent back', 409);
      const from = activeChina(a?.assignedTo) ?? activeChina(u.id);
      await ev(id, 'SENT_BACK', u, { to: 'INDIA', note });
      await handoff(lead, u, 'INDIA', undefined, { kind: 'SENT_BACK', detail: note.slice(0, 120) });
      await wf.setSendBack(id, { side: 'INDIA', note, by: u.id, quoteId: null, from });
      await liveData({ type: 'lead', id, leadId: id, at: Date.now() });
      return { data: await sbOut(u, lead) };
    });
    api.post<{ Params: { id: string }; Body: Rec }>('/api/leads/:id/resend', async (req) => {
      const u = req.user!; indiaOnly(u.role);
      const id = await attLead(req), lead = await leadOf(id), sb = (await wf.meta(id)).sendBack, note = noteOf(req.body)!;
      if (sb?.side !== 'INDIA' || sb.quoteId) throw bad('This lead has no open request from China', 409);
      await ev(id, 'BACK_ANSWERED', u, { to: 'CHINA', note });
      await handoff(lead, u, 'CHINA', activeChina(sb.from), { kind: 'INFO_PROVIDED', detail: note.slice(0, 120) });
      return { data: await sbOut(u, lead) };
    });
    api.post<{ Params: { qid: string }; Body: Rec }>('/api/quotes/:qid/send-back', async (req) => {
      const u = req.user!; indiaOnly(u.role); need(u, 'quotes.view');
      const q = await quoteOf(req), note = noteOf(req.body)!, lead = await leadOf(q.leadId);
      if (q.status === 'ACCEPTED' || (await orders.byQuote(q.id))) throw bad('An accepted quote cannot be sent back', 409);
      const n = (await quotes.list(q.leadId)).findIndex((x) => x.id === q.id) + 1;
      await quotes.requestRevision(q.id, note, u.id);
      await ev(q.leadId, 'SENT_BACK', u, { to: 'CHINA', n, rev: q.revision, note });
      if (lead.assignedOffice !== 'CHINA') { await leadDb.update(q.leadId, { assignedOffice: 'CHINA' }); lead.assignedOffice = 'CHINA'; }
      const a = await assign.get(q.leadId);
      await handoff(lead, u, 'CHINA', activeChina(q.createdBy) ?? activeChina(a?.ownerOffice === 'CHINA' ? a?.assignedTo : null), { kind: 'REVISE_REQUESTED', detail: `Q${n}: ${note}`.slice(0, 120) });
      await wf.setSendBack(q.leadId, { side: 'CHINA', note, by: u.id, quoteId: q.id, from: a?.raisedBy ?? u.id });
      await liveData({ type: 'lead', id: q.leadId, leadId: q.leadId, at: Date.now() });
      return { data: await refresh(u, q) };
    });
    api.post<{ Params: { qid: string }; Body: Rec }>('/api/quotes/:qid/resubmit', async (req) => {
      const u = req.user!; chinaOnly(u.role);
      const q = await quoteOf(req), note = noteOf(req.body, false), lead = await leadOf(q.leadId);
      if (!canEditQuote(u.role, u.id, q) && activeChina(u.id) !== (await assign.get(q.leadId))?.assignedTo) throw new Forbidden('Only the China staff working this quote can resubmit it');
      if (!q.revRequest) throw bad('No revision was requested on this quote', 409);
      const n = (await quotes.list(q.leadId)).findIndex((x) => x.id === q.id) + 1, nq = await quotes.revised(q.id);
      await ev(q.leadId, 'QUOTE_REVISED', u, { to: 'INDIA', n, rev: nq.revision, note });
      const sb = (await wf.meta(q.leadId)).sendBack;
      if (sb?.quoteId === q.id) await wf.setSendBack(q.leadId, null);
      const back = sb?.quoteId === q.id && sb.from && indiaOwner(o.users.byId(sb.from)) ? sb.from : undefined;
      await handoff(lead, u, 'INDIA', back, { kind: 'QUOTE_REVISED', detail: `Q${n} rev ${nq.revision}${note ? ': ' + note : ''}`.slice(0, 120) });
      await syncFromSourcing(q.leadId, u.id, { quoteId: nq.id, force: true });
      return { data: await refresh(u, nq) };
    });
    // ---- Customer rejection follow-up (India): request a revised quote from China, or close as LOST ----
    const rejLead = async (u: User, id: string) => {
      if (!sides(u.role).india) throw new Forbidden('Only the India office handles customer rejections');
      const lead = await leadOf(id);
      const p = await rejects.pending(id); if (!p) throw bad('This lead has no open customer rejection');
      return { lead, p };
    };
    api.post<{ Params: { id: string }; Body: Rec }>('/api/leads/:id/rejection/revise', async (req) => {
      const u = req.user!, { lead, p } = await rejLead(u, req.params.id), b = req.body ?? {};
      await rejects.resolve(p.id, 'REVISE', u.id, { targetPrice: b.targetPrice, targetCurrency: b.targetCurrency, notes: b.notes });
      const q = await quotes.get(p.quoteId), maker = q?.createdBy ? o.users.byId(q.createdBy) : null;
      const to = maker && maker.active && officeOf(maker.role) === 'CHINA' ? maker.id : null;
      const patch: Rec = { assignedOffice: 'CHINA', status: 'SOURCING' };
      await leadDb.update(String(lead.id), patch); Object.assign(lead, patch);
      await ev(String(lead.id), 'REVISE_REQUESTED', u, { reasonCode: p.reasonCode, reason: p.reasonText ?? null, targetPrice: b.targetPrice ?? null, targetCurrency: b.targetCurrency ?? null, notes: b.notes ?? null });
      await handoff(lead, u, 'CHINA', to);
      const recips = (to ? [to] : queueWatchers('CHINA')).filter((x) => x !== u.id);
      await assign.notify(recips, { leadId: String(lead.id), leadRef: (lead.leadRef as string) ?? null, product: (lead.productInterest as string) ?? null, kind: 'REVISE_REQUESTED', office: 'CHINA', byName: u.name });
      return { data: await decorate(readFilter('lead', lead, await ctxOf(u.role))!, await assign.get(String(lead.id)), userNames()) };
    });
    api.post<{ Params: { id: string }; Body: Rec }>('/api/leads/:id/rejection/close', async (req) => {
      const u = req.user!, { lead, p } = await rejLead(u, req.params.id);
      await rejects.resolve(p.id, 'CLOSED', u.id, { notes: (req.body ?? {}).notes });
      const patch: Rec = { status: 'LOST', winLossReason: [p.reasonCode, p.reasonText].filter(Boolean).join(': ').slice(0, 500) };
      await leadDb.update(String(lead.id), patch); Object.assign(lead, patch);
      await ev(String(lead.id), 'LEAD_CLOSED', u, { reasonCode: p.reasonCode, reason: p.reasonText ?? null }); await stopClock(String(lead.id));
      const q = await quotes.get(p.quoteId); if (q) await tell(await chinaPeople(q), lead, 'LEAD_CLOSED', 'CHINA', u);
      return { data: await decorate(readFilter('lead', lead, await ctxOf(u.role))!, await assign.get(String(lead.id)), userNames()) };
    });
    // Public, unguessable link (32 random bytes) so the customer can open the PDF from WhatsApp/email.
    app.get<{ Params: { token: string }; Querystring: { dl?: string } }>('/api/public/cq/:token', async (req, reply) => {
      const q = await quotes.byToken(req.params.token.replace(/\.pdf$/, ''));
      if (!q?.cq) return reply.code(404).send({ error: 'Not found' });
      const { pdf, label } = await renderCq(q);
      return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `${req.query?.dl ? 'attachment' : 'inline'}; filename="Quotation-${label}.pdf"`)
        .header('Cache-Control', 'private, no-store').header('X-Robots-Tag', 'noindex').send(pdf);
    });
    /**
     * Renders the customer quote PDF. Generated per request (never stored), so the manufacturer-share state is always current:
     * `includeSupplier` is true for the customer's own views (portal / bearer link) and, for staff, only for the super admin and
     * Marketplace Team. Even then the supplier block only appears when sharing is ON, with exactly the ticked fields.
     */
    async function renderCq(q: NonNullable<Awaited<ReturnType<typeof quotes.get>>>, includeSupplier = true) {
      const lead = (await leadDb.get(q.leadId)) as any;
      const i = (await quotes.list(q.leadId)).findIndex((x) => x.id === q.id), ref = lead?.leadRef ?? 'SE', label = `${ref}-Q${i + 1}`;
      const photoPaths: string[] = [];
      for (const f of uploads.list(qKey(q.id))) if (/^image\//.test(f.mime)) { const p = uploads.file(qKey(q.id), f.id)?.path; if (p) photoPaths.push(p); }
      // Catalogue product linked to the request (supplier_id is never read here).
      let description: string | null = null, category: string | null = null, hsCode: string | null = null, moq = q.moq, leadTime = q.leadTime;
      let specs: { k: string; v: string }[] = [];
      const lp = await o.db.get<{ catalog_product_id: string | null }>('SELECT catalog_product_id FROM leads WHERE id = ?', q.leadId);
      if (lp?.catalog_product_id) {
        const pr = await o.db.get<any>('SELECT p.id, p.title, p.summary, p.specs, p.moq, p.unit, p.lead_time, c.name AS category FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ? AND p.deleted_at IS NULL', lp.catalog_product_id);
        if (pr) {
          description = pr.summary ? String(pr.summary).trim() : null; category = pr.category ?? null;
          moq = moq || (pr.moq ? `${pr.moq}${pr.unit ? ' ' + pr.unit : ''}` : null); leadTime = leadTime || pr.lead_time || null;
          let raw = pr.specs; if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { raw = null; } }
          if (raw && typeof raw === 'object') for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
            const val = String(v ?? '').trim(); if (!val) continue;
            if (/^(hs[\s_-]?code|hsn([\s_-]?code)?|hs)$/i.test(k.trim())) hsCode = val; else specs.push({ k: k.replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase()), v: val });
          }
          specs = specs.slice(0, 20);
          const imgs = await o.db.all<{ file_id: string; kind: string; group_id: string | null; sort: number }>('SELECT file_id, kind, group_id, sort FROM product_images WHERE product_id = ? ORDER BY is_cover DESC, sort, created_at', pr.id);
          const rank: Record<string, number> = { GALLERY: 0, CARD: 1, ORIGINAL: 2 }, best = new Map<string, { file_id: string; kind: string }>(), order: string[] = [];
          for (const im of imgs) { const g = im.group_id ?? im.file_id; if (!best.has(g)) order.push(g); const cur = best.get(g); if (!cur || (rank[im.kind] ?? 9) < (rank[cur.kind] ?? 9)) best.set(g, im); }
          const prod: string[] = [];
          for (const g of order) { const p = uploads.file(ownerKey('p', pr.id), best.get(g)!.file_id)?.path; if (p) prod.push(p); }
          photoPaths.unshift(...prod.slice(0, 4));
        }
      }
      const share = includeSupplier ? await mfrShares.customerView(q.leadId) : null;
      const asg = await assign.get(q.leadId);
      const amId = asg?.ownerOffice === 'INDIA' && asg.assignedTo ? asg.assignedTo : asg?.raisedBy ?? null, am = amId ? o.users.byId(amId) : null;
      const pdf = await customerQuotePdf({ ref, label, product: q.product, customer: lead?.clientName ?? null, cq: q.cq!, moq, leadTime,
        date: new Date(q.sentAt ?? q.updatedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }), photos: photoPaths,
        description, category, specs, hsCode, requestedQty: lead?.quantity ? `${lead.quantity}${lead.unit ? ' ' + lead.unit : ''}` : null,
        manufacturer: share ? share.details.map((d) => ({ label: d.label, value: d.value })) : null, manufacturerSharedAt: share?.sharedAt ?? null,
        accountManager: am && am.active !== false && !isChinaRole(am.role) ? { name: am.name, email: am.email ?? null } : null });
      return { pdf, label };
    }
    /** Staff preview/download of the same PDF. India sees the product, price and contacts; the supplier block only for super admin / Marketplace Team. China is refused. */
    api.get<{ Params: { qid: string }; Querystring: { dl?: string } }>('/api/quotes/:qid/pdf', async (req, reply) => {
      const u = req.user!; if (!viewSides(u.role).india) throw new Forbidden('Only the India office can see the customer quote');
      const q = await quoteOf(req); if (!q.cq) throw bad('Prepare the customer quote first');
      const { pdf, label } = await renderCq(q, fullView(u.role));
      return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `${req.query?.dl ? 'attachment' : 'inline'}; filename="Quotation-${label}.pdf"`)
        .header('Cache-Control', 'private, no-store').header('X-Robots-Tag', 'noindex').send(pdf);
    });

    // ---- Orders (v1) ----
    const viewOrder = async (u: User, ord: Order, lead: Rec | null) => {
      const s = viewSides(u.role), q = await quotes.get(ord.quoteId), shp = await ships.byOrder(ord.id);
      const base = { id: ord.id, leadId: ord.leadId, quoteId: ord.quoteId, leadRef: ord.leadRef, product: ord.product, qty: ord.qty, expectedShip: ord.expectedShip,
        production: ord.production, tracking: ord.tracking, container: ord.container, etd: ord.etd, eta: ord.eta, indiaStatus: ord.indiaStatus,
        createdAt: ord.createdAt, updatedAt: ord.updatedAt, leadStatus: lead?.status ?? null, shipmentId: shp?.id ?? null, shipmentRef: shp?.ref ?? null, closed: !!ord.closedAt, closedAt: ord.closedAt };
      const india = { agreedPrice: ord.agreedPrice, advance: ord.advance, paymentStatus: ord.paymentStatus, paymentPending: ord.paymentStatus !== 'PAID', total: ord.qty * ord.agreedPrice,
        customer: lead?.clientName ?? null, assignedToName: (lead as any)?.assignedToName ?? null };
      const china = { supplier: q?.supplierId ? await quotes.supplier(q.supplierId) : null, unitPrice: q?.unitPrice ?? null, currency: q?.currency ?? null,
        shipCost: q?.shipCost ?? null, shipCurrency: q?.shipCurrency ?? null };
      if (s.superAdmin) return { ...base, ...india, ...china };
      return s.india ? { ...base, ...india } : { ...base, ...china };
    };
    const orderOf = async (u: User, id: string) => {
      const ord = await orders.get(id); if (!ord) throw Object.assign(new Error('Not found'), { status: 404 });
      const lead = (await readableLeads(u)).get(ord.leadId);
      if (!lead && !(viewSides(u.role).china && can(u, 'leads.all'))) throw Object.assign(new Error('Not found'), { status: 404 });
      return { ord, lead: lead ?? null };
    };
    api.post<{ Params: { qid: string }; Body: Record<string, unknown> }>('/api/quotes/:qid/order', async (req, reply) => {
      const u = req.user!; indiaOnly(u.role); const q = await quoteOf(req);
      const lead = await leadOf(q.leadId), b = req.body ?? {};
      let ord;
      try {
        ord = await o.db.tx(async (t) => {
          const row = await t.get<{ status: string }>('SELECT status FROM quotes WHERE id = ? FOR UPDATE', q.id);
          if (!row) throw bad('Quote not found', 404);
          if (row.status !== 'ACCEPTED') throw bad('Only an accepted quote can become an order');
          if (await orders.byQuote(q.id, t)) throw bad('This quote already has an order', 409);
          return orders.create({ leadId: q.leadId, quoteId: q.id, leadRef: (lead.leadRef as string) ?? null, product: q.product },
            { qty: q.cq?.qty, agreedPrice: q.cq?.unitPrice, ...b }, u.id, t);
        });
      } catch (e: any) {
        if (e?.code === '23505' || /unique|duplicate key/i.test(String(e?.message ?? e))) throw bad('This quote already has an order', 409);
        throw e;
      }
      await shipFor(ord);
      await tell(await chinaPeople(q), lead, 'ORDER_NEW', 'CHINA', u);
      await ev(q.leadId, 'ORDER_CREATED', u, { qty: ord.qty });
      return reply.code(201).send({ data: await viewOrder(u, ord, await decorate(lead, await assign.get(q.leadId), userNames())) });
    });
    api.get('/api/orders', async (req) => {
      const u = req.user!, leads = await readableLeads(u), china = viewSides(u.role).china && can(u, 'leads.all');
      return { data: await Promise.all((await orders.all()).filter((x) => china || leads.has(x.leadId)).map((x) => viewOrder(u, x, leads.get(x.leadId) ?? null))) };
    });
    api.get<{ Params: { id: string } }>('/api/orders/:id', async (req) => { const { ord, lead } = await orderOf(req.user!, req.params.id); return { data: await viewOrder(req.user!, ord, lead) }; });
    /**
     * The one gated order/shipment workflow (used by Orders, Shipping and lead status changes):
     *  China: NEW > DEPOSIT_PAID > IN_PRODUCTION > READY > SHIPPED (needs tracking or container no + ETD; cannot be undone).
     *  India (only after SHIPPED): IN_TRANSIT > CUSTOMS > OUT_FOR_DELIVERY > DELIVERED.
     * Marking SHIPPED moves the lead to SHIPPING, the shipment to IN_TRANSIT with China's data, and notifies India (real-time).
     */
    const IND_TO_SHIP: Record<string, string> = { IN_TRANSIT: 'IN_TRANSIT', CUSTOMS: 'CUSTOMS', OUT_FOR_DELIVERY: 'OUT_FOR_DELIVERY', DELIVERED: 'DELIVERED' };
    const SHIP_TO_IND: Record<string, string> = { IN_TRANSIT: 'IN_TRANSIT', ARRIVED: 'IN_TRANSIT', CUSTOMS: 'CUSTOMS', CLEARED: 'CUSTOMS', OUT_FOR_DELIVERY: 'OUT_FOR_DELIVERY', DELIVERED: 'DELIVERED' };
    const setLeadStatus = async (leadId: string, lead: Rec | null, ls: string) => {
      if (lead?.status === ls) return;
      try { await leadDb.update(leadId, { status: ls }); if (lead) lead.status = ls; }
      catch (e) { app.log.error({ err: e, leadId, ls }, 'lead status sync failed'); }
    };
    /** Delivered = done: once every shipped order of a lead is delivered, the lead closes as Completed, its SLA stops, and India + super admins are told. */
    const completeIfDelivered = async (leadId: string, lead: Rec | null, u: User | null) => {
      const l = lead ?? (await leadDb.get(leadId)); if (!l || ['COMPLETED', 'LOST', 'CLOSED'].includes(String(l.status))) return false;
      const os = await orders.byLead(leadId); if (!os.length || os.some((x) => x.indiaStatus !== 'DELIVERED')) return false;
      await setLeadStatus(leadId, l, 'COMPLETED'); await stopClock(leadId); await orders.setClosed(leadId, true);
      const unpaid = os.filter((x) => x.paymentStatus !== 'PAID').length;
      if (!(await wf.events(leadId)).some((e) => e.kind === 'COMPLETED')) await ev(leadId, 'COMPLETED', u, { from: 'DELIVERED', orders: os.length, unpaid });
      for (const x of os) await liveData({ type: 'order', id: x.id, leadId, closed: true, at: Date.now() });
      const supers = o.users.list().filter((x) => x.active && x.role === 'SUPER_ADMIN').map((x) => x.id);
      const rs = [...new Set([...(await indiaPeople(leadId)), ...supers].filter((x) => x && x !== u?.id && !!o.users.byId(x)?.active))];
      if (rs.length) await assign.notify(rs, { leadId, leadRef: (l.leadRef as string) ?? null, product: (l.productInterest as string) ?? null, kind: 'LEAD_COMPLETED', office: 'INDIA', byName: u?.name ?? null, detail: 'DELIVERED' });
      await liveData({ type: 'lead', id: leadId, leadId, completed: true, at: Date.now() });
      return true;
    };
    // One-off: leads already delivered before auto-close existed are closed as Completed now.
    const cbf = setTimeout(() => { void (async () => {
      if (!(await wf.once('delivered-close-v2'))) return;
      let n = 0;
      for (const l of await leadDb.list()) {
        const id = String(l.id);
        if (String(l.status) === 'DELIVERED' && !(await orders.byLead(id)).length) { await setLeadStatus(id, l, 'COMPLETED'); await stopClock(id); await ev(id, 'COMPLETED', null, { from: 'DELIVERED', backfill: true }); n++; continue; }
        if (await completeIfDelivered(id, l, null)) n++;
      }
      app.log.info({ n }, 'delivered-close backfill');
    })().catch((e) => app.log.warn(e, 'delivered-close backfill failed')); }, 8000);
    cbf.unref?.(); app.addHook('onClose', async () => clearTimeout(cbf));
    const applyOrder = async (u: User, ord: Order, lead: Rec | null, b: Rec, shipExtra: Rec = {}) => {
      const has = (k: string) => k in b, val = (k: string) => (has(k) ? (b[k] == null ? '' : String(b[k]).trim()) : ((ord as any)[k] ?? ''));
      if (ord.closedAt) throw bad('This order is delivered and closed; the super admin can reopen it', 409);
      const shipped = ord.production === 'SHIPPED';
      if (has('production')) {
        const p = String(b.production ?? '').toUpperCase();
        if (shipped && p !== 'SHIPPED') throw bad('This order is already shipped; production status can no longer change', 409);
        if (!shipped && p === 'SHIPPED') {
          if (!val('tracking') && !val('container')) throw bad('Add the tracking or container number before marking Shipped', 409);
          if (!val('etd')) throw bad('Add the ETD before marking Shipped', 409);
        }
      }
      const willShip = shipped || String(b.production ?? '').toUpperCase() === 'SHIPPED';
      if (has('indiaStatus') && String(b.indiaStatus ?? 'NONE').toUpperCase() !== 'NONE' && !willShip) throw bad('Transit and delivery unlock after China marks the order Shipped', 409);
      if (shipped && has('indiaStatus') && String(b.indiaStatus ?? '').toUpperCase() === 'NONE' && ord.indiaStatus !== 'NONE') throw bad('Shipment status cannot be reset', 409);
      const n = await orders.update(ord.id, b);
      const sh = await shipFor(n), sp: Rec = { ...shipExtra };
      for (const k of ['tracking', 'container', 'etd', 'eta'] as const) if (k in b) sp[k] = n[k];
      const newlyShipped = !shipped && n.production === 'SHIPPED';
      if (newlyShipped && shipRank(sh.status) < shipRank('IN_TRANSIT')) sp.status = 'IN_TRANSIT';
      if (has('indiaStatus') && n.indiaStatus !== ord.indiaStatus && IND_TO_SHIP[n.indiaStatus] && SHIP_TO_IND[String(sp.status ?? sh.status)] !== n.indiaStatus) sp.status = IND_TO_SHIP[n.indiaStatus];
      const nsh = Object.keys(sp).length ? await ships.update(sh.id, sp) : sh;
      // Timeline: shipped is its own milestone; other field changes are logged (payment/price ones India-only).
      const diff = (ks: string[]) => Object.fromEntries(ks.filter((k) => k in b && String((n as any)[k] ?? '') !== String((ord as any)[k] ?? '')).map((k) => [k, (n as any)[k]]));
      if (newlyShipped) { await ev(n.leadId, 'SHIPPED', u, { tracking: n.tracking, container: n.container, etd: n.etd, eta: n.eta }); await stopClock(n.leadId, 'CHINA'); }
      else { const pub = diff([...CHINA_KEYS, 'expectedShip']); if (Object.keys(pub).length) await ev(n.leadId, 'ORDER_UPDATE', u, { fields: pub }); }
      const indChanged = n.indiaStatus !== ord.indiaStatus && !!n.indiaStatus && n.indiaStatus !== 'NONE';
      const shipSt = indChanged ? n.indiaStatus : nsh.status, shipMoved = !newlyShipped && (nsh.status !== sh.status || indChanged);
      if (shipMoved) await ev(n.leadId, 'SHIPMENT_UPDATE', u, { status: shipSt });
      const priv = diff(['qty', 'agreedPrice', 'advance', 'paymentStatus']); if (Object.keys(priv).length) await ev(n.leadId, 'ORDER_UPDATE', u, { fields: priv }, 'INDIA');
      if (n.indiaStatus === 'DELIVERED' && ord.indiaStatus !== 'DELIVERED') await stopClock(n.leadId);
      if (newlyShipped) await setLeadStatus(n.leadId, lead, 'SHIPPING');
      if (n.indiaStatus === 'DELIVERED' && ord.indiaStatus !== 'DELIVERED') await setLeadStatus(n.leadId, lead, 'DELIVERED');
      if (n.indiaStatus === 'DELIVERED' && ord.indiaStatus !== 'DELIVERED') await completeIfDelivered(n.leadId, lead, u);
      const q = await quotes.get(n.quoteId), l = lead ?? (await leadOf(n.leadId));
      const changed = (keys: string[]) => Object.keys(b).some((k) => keys.includes(k) && String(b[k] ?? '') !== String((ord as any)[k] ?? '')) || Object.keys(shipExtra).some((k) => keys.includes(k));
      // Real-time notification for every status/payment change to India owner, China side and super admins (never the actor).
      const supers = o.users.list().filter((x) => x.active && x.role === 'SUPER_ADMIN').map((x) => x.id);
      const china = q ? await chinaPeople(q) : [], india = await indiaPeople(n.leadId);
      const notifyAll = async (ids: string[], kind: NotifKind, detail: string) => {
        const rs = [...new Set(ids.filter((x) => x && x !== u.id && !!o.users.byId(x)?.active))];
        if (rs.length) await assign.notify(rs, { leadId: n.leadId, leadRef: (l.leadRef as string) ?? null, product: (l.productInterest as string) ?? null, kind, office: officeOf(u.role) ?? 'INDIA', byName: u.name, detail });
      };
      if (newlyShipped) await notifyAll([...india, ...china, ...supers], 'ORDER_SHIPPED', 'SHIPPED');
      else if (n.production !== ord.production) await notifyAll([...india, ...china, ...supers], 'ORDER_UPDATE', `production:${n.production}`);
      if (shipMoved) await notifyAll([...india, ...china, ...supers], 'SHIPMENT_UPDATE', `ship:${shipSt}`);
      if (n.paymentStatus !== ord.paymentStatus) await notifyAll([...india, ...supers], 'ORDER_UPDATE', `payment:${n.paymentStatus}`);
      else if (!newlyShipped && n.production === ord.production && !shipMoved) {
        if (changed([...CHINA_KEYS, ...SHIP_CHINA_KEYS]) && officeOf(u.role) !== 'INDIA') await tell(india, l, 'ORDER_UPDATE', 'INDIA', u);
        if (changed(['qty', 'agreedPrice', 'advance'])) await notifyAll([...india, ...supers], 'ORDER_UPDATE', 'details');
      }
      return { n, sh: nsh };
    };
    api.patch<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/orders/:id', async (req) => {
      const u = req.user!, s = sides(u.role), b = req.body ?? {}, { ord, lead } = await orderOf(u, req.params.id);
      const bad1 = Object.keys(b).find((k) => !(INDIA_KEYS.includes(k) && s.india) && !(CHINA_KEYS.includes(k) && s.china));
      if (bad1) throw new Forbidden(INDIA_KEYS.includes(bad1) ? 'Only the India office updates this' : CHINA_KEYS.includes(bad1) ? 'Only the China office updates production and tracking' : `Unknown field ${bad1}`);
      const { n } = await applyOrder(u, ord, lead, b);
      return { data: await viewOrder(u, n, lead) };
    });
    // ---- Shipments (one per order). China: no customer; India: no supplier. ----
    const viewShip = async (u: User, sh: Shipment, lead: Rec | null) => {
      const s = viewSides(u.role), ord = await orders.get(sh.orderId), q = ord ? await quotes.get(ord.quoteId) : null;
      const base = { ...sh, leadRef: (lead?.leadRef as string) ?? ord?.leadRef ?? null, product: ord?.product ?? null, qty: ord?.qty ?? null, leadStatus: lead?.status ?? null,
        production: ord?.production ?? null, expectedShip: ord?.expectedShip ?? null, closed: !!ord?.closedAt, closedAt: ord?.closedAt ?? null };
      const payPending = ord ? ord.paymentStatus !== 'PAID' : false;
      const india = { paymentPending: payPending, customer: (lead?.clientName as string) ?? null, deliveryCity: (lead?.deliveryCity as string) ?? null };
      const china = { supplier: q?.supplierId ? (await quotes.supplier(q.supplierId))?.name ?? null : null };
      if (s.superAdmin) return { ...base, ...india, ...china };
      if (!s.india) delete (base as any).customsNote;
      return s.india ? { ...base, ...india } : { ...base, ...china };
    };
    const shipOf = async (u: User, id: string) => {
      const sh = await ships.get(id); if (!sh) throw Object.assign(new Error('Not found'), { status: 404 });
      const lead = (await readableLeads(u)).get(sh.leadId);
      if (!lead && !(viewSides(u.role).china && can(u, 'leads.all'))) throw Object.assign(new Error('Not found'), { status: 404 });
      return { sh, lead: lead ?? null };
    };
    api.get('/api/shipments', async (req) => {
      const u = req.user!, leads = await readableLeads(u), china = viewSides(u.role).china && can(u, 'leads.all');
      return { data: await Promise.all((await ships.all()).filter((x) => china || leads.has(x.leadId)).map((x) => viewShip(u, x, leads.get(x.leadId) ?? null))) };
    });
    api.get<{ Params: { id: string } }>('/api/shipments/:id', async (req) => { const { sh, lead } = await shipOf(req.user!, req.params.id); return { data: await viewShip(req.user!, sh, lead) }; });
    api.patch<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/shipments/:id', async (req) => {
      const u = req.user!, s = sides(u.role), b = { ...(req.body ?? {}) }, { sh, lead } = await shipOf(u, req.params.id);
      if ((await orders.get(sh.orderId))?.closedAt) throw bad('This shipment is delivered and closed; the super admin can reopen it', 409);
      for (const k of Object.keys(b)) {
        if (k === 'status') {
          const st = String(b.status ?? '').toUpperCase();
          if (!s.superAdmin && !((s.china && CHINA_SHIP_STATUS.includes(st)) || (s.india && INDIA_SHIP_STATUS.includes(st))))
            throw new Forbidden(s.china ? 'China updates booking and transit; India updates customs and delivery' : 'India updates customs and delivery; China updates booking and transit');
        } else if (SHIP_CHINA_KEYS.includes(k)) { if (!s.china) throw new Forbidden('Only the China office updates shipping details'); }
        else if (SHIP_INDIA_KEYS.includes(k)) { if (!s.india) throw new Forbidden('Only the India office updates customs and delivery'); }
        else throw bad(`Unknown field ${k}`);
      }
      // Status + tracking route through the gated order workflow; the rest is shipment-only detail.
      const ord = await orders.get(sh.orderId); if (!ord) throw bad('Order not found', 404);
      const op: Rec = {}, extra: Rec = {};
      for (const k of Object.keys(b)) if (['tracking', 'container', 'etd', 'eta'].includes(k)) op[k] = b[k]; else if (k !== 'status') extra[k] = b[k];
      if ('status' in b) {
        const st = String(b.status ?? '').toUpperCase(), shipped = ord.production === 'SHIPPED';
        if (s.china && !s.superAdmin && CHINA_SHIP_STATUS.includes(st) && st !== 'IN_TRANSIT' && shipped) throw bad('Already shipped; India now updates transit and delivery', 409);
        if (st === 'IN_TRANSIT' && !shipped && (s.china || s.superAdmin)) op.production = 'SHIPPED';
        else if (INDIA_SHIP_STATUS.includes(st) && (s.india || s.superAdmin)) {
          if (!shipped) throw bad('Transit and delivery unlock after China marks the order Shipped', 409);
          if (SHIP_TO_IND[st] !== ord.indiaStatus) op.indiaStatus = SHIP_TO_IND[st];
          extra.status = st;
        } else extra.status = st;
      }
      const { sh: n } = await applyOrder(u, ord, lead, op, extra);
      return { data: await viewShip(u, n, lead) };
    });
    // Permanently remove a lead with its quotes, orders, shipments, files, assignment and notifications (`leads.delete`).
    // An order still in progress blocks the delete (409 ORDER_IN_PROGRESS); only a super admin may override with ?force=1. Every delete is audited.
    const activeOrders = async (id: string) => (await orders.byLead(id)).filter((x) => x.indiaStatus !== 'DELIVERED');
    const purgeLead = async (u: { id: string; name?: string | null; role: string }, id: string, force: boolean) => {
      const lead = await leadDb.get(id); if (!lead) return { id, status: 404 as const, error: 'Not found' };
      const all = await orders.byLead(id), act = await activeOrders(id);
      if (act.length && !(force && u.role === 'SUPER_ADMIN'))
        return { id, status: 409 as const, code: 'ORDER_IN_PROGRESS', leadRef: (lead.leadRef as string) ?? null, activeOrders: act.length,
          error: `Lead ${(lead.leadRef as string) ?? id} has ${act.length} order(s) in progress` + (u.role === 'SUPER_ADMIN' ? ' — confirm to delete anyway' : ' — only a super admin can delete it') };
      for (const q of await quotes.list(id)) { uploads.removeAll(qKey(q.id)); await mediaSync(qKey(q.id), []); }
      await quotes.removeLead(id); await rejects.forgetLead(id); await ships.removeLead(id); await orders.removeLead(id); uploads.removeAll(id); await o.db.run('DELETE FROM lead_media WHERE owner_key = ?', id);
      await assign.forgetLead(id); await wf.forgetLead(id);
      await leadDb.remove(id);
      await o.db.run('INSERT INTO lead_delete_audit (lead_id, lead_ref, product, client_name, had_orders, active_orders, forced, deleted_by, deleted_by_name) VALUES (?,?,?,?,?,?,?,?,?)',
        id, (lead.leadRef as string) ?? null, (lead.productInterest as string) ?? null, (lead.clientName as string) ?? null, all.length, act.length, act.length > 0, u.id, u.name ?? null);
      return { id, status: 204 as const, leadRef: (lead.leadRef as string) ?? null };
    };
    api.delete<{ Params: { id: string }; Querystring: { force?: string } }>('/api/records/leads/:id', async (req, reply) => {
      const id = await attLead(req);
      const r = await purgeLead(req.user! as any, id, req.query?.force === '1' || req.query?.force === 'true');
      if (r.status !== 204) return reply.code(r.status).send(r);
      return reply.code(204).send();
    });
    api.post<{ Body: { ids?: string[]; force?: boolean } }>('/api/leads/bulk-delete', async (req, reply) => {
      const u = req.user!; if (u.role !== 'SUPER_ADMIN') return reply.code(403).send({ error: 'Super admin only' });
      const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body!.ids.map(String))].slice(0, 500) : [];
      if (!ids.length) return reply.code(400).send({ error: 'ids required' });
      const results = []; for (const id of ids) results.push(await purgeLead(u as any, id, req.body?.force === true));
      const deleted = results.filter((r) => r.status === 204).map((r) => r.id);
      for (const id of deleted) await liveData({ type: 'lead', id, leadId: id, deleted: true, at: Date.now() });
      return { deleted, failed: results.filter((r) => r.status !== 204) };
    });
    api.get<{ Querystring: { limit?: string } }>('/api/leads/delete-audit', async (req, reply) => {
      if (req.user!.role !== 'SUPER_ADMIN') return reply.code(403).send({ error: 'Super admin only' });
      return { data: await o.db.all('SELECT * FROM lead_delete_audit ORDER BY deleted_at DESC, id DESC LIMIT ?', Math.min(500, Number(req.query?.limit) || 100)) };
    });
    // ---- Supplier directory (China + super admin). India never sees supplier identity. ----
    /** Per-supplier activity: quotes given, how many were accepted, orders placed, last quote date. */
    const supplierStats = async () => {
      const rs = await o.db.all(`SELECT q.supplier_id AS id, COUNT(*)::int AS quotes, COUNT(*) FILTER (WHERE q.status = 'ACCEPTED')::int AS accepted,
        COUNT(DISTINCT q.lead_id)::int AS leads, COUNT(o.id)::int AS orders, MAX(q.created_at) AS last_quote_at
        FROM quotes q LEFT JOIN orders o ON o.quote_id = q.id WHERE q.supplier_id IS NOT NULL GROUP BY q.supplier_id`);
      return new Map(rs.map((r) => [r.id as string, { quotes: r.quotes, accepted: r.accepted, leads: r.leads, orders: r.orders, lastQuoteAt: r.last_quote_at ?? null }]));
    };
    const noStats = { quotes: 0, accepted: 0, leads: 0, orders: 0, lastQuoteAt: null };
    api.get<{ Querystring: { q?: string } }>('/api/suppliers', async (req) => {
      chinaView(req.user!.role);
      const term = String(req.query?.q ?? '').trim().toLowerCase(), names = userNames(), st = await supplierStats();
      const list = (await quotes.suppliers()).filter((x) => !term || [x.name, x.contact, x.phone, x.wechat, x.city, x.notes].some((v) => v && v.toLowerCase().includes(term)));
      return { data: list.map((x) => ({ ...x, createdByName: (x.createdBy && names.get(x.createdBy)) || null, ...(st.get(x.id) ?? noStats) })) };
    });
    api.get<{ Params: { id: string } }>('/api/suppliers/:id', async (req, reply) => {
      chinaView(req.user!.role);
      const sup = await quotes.supplier(req.params.id); if (!sup) return reply.code(404).send({ error: 'Not found' });
      const names = userNames(), st = (await supplierStats()).get(sup.id) ?? noStats, s = viewSides(req.user!.role);
      const qs = await quotes.bySupplier(sup.id);
      const rows = await Promise.all(qs.map(async (q) => {
        const lead = await leadDb.get(q.leadId), ord = await orders.byQuote(q.id);
        return { id: q.id, leadId: q.leadId, leadRef: (lead?.leadRef as string) ?? null, leadStatus: (lead?.status as string) ?? null, product: q.product,
          unitPrice: q.unitPrice, currency: q.currency, moq: q.moq, leadTime: q.leadTime, status: q.status, createdAt: q.createdAt, createdByName: names.get(q.createdBy) ?? null,
          order: ord ? { id: ord.id, qty: ord.qty, production: ord.production, indiaStatus: ord.indiaStatus, createdAt: ord.createdAt, ...(s.india ? { agreedPrice: ord.agreedPrice } : {}) } : null };
      }));
      return { data: { ...sup, createdByName: (sup.createdBy && names.get(sup.createdBy)) || null, ...st, quotes: rows } };
    });
    api.post<{ Body: Record<string, unknown> }>('/api/suppliers', async (req, reply) => { chinaOnly(req.user!.role); return reply.code(201).send({ data: await quotes.addSupplier(req.body ?? {}, req.user!.id) }); });
    api.patch<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/suppliers/:id', async (req, reply) => {
      chinaOnly(req.user!.role);
      const sup = await quotes.updateSupplier(req.params.id, req.body ?? {});
      return sup ? { data: sup } : reply.code(404).send({ error: 'Not found' });
    });
    api.delete<{ Params: { id: string } }>('/api/suppliers/:id', async (req, reply) => {
      const role = req.user!.role; if (role !== 'SUPER_ADMIN' && role !== 'CHINA_ADMIN' && !can(req.user!, 'suppliers.edit')) throw new Forbidden('Only a China admin can delete suppliers');
      await quotes.deleteSupplier(req.params.id); return reply.code(204).send();
    });

    // ---- Customer directory (India + super admin; customers.view / customers.edit). China never sees customers. ----
    const custOnly = (role: Role) => { if (!sides(role).india) throw new Forbidden('Only the India office can see customers'); };
    /** Read-only gate: India, super admin and the Marketplace Team (full read view). Writes keep custOnly. */
    const custView = (role: Role) => { if (!viewSides(role).india) throw new Forbidden('Only the India office can see customers'); };
    let syncing: Promise<number> | null = null;
    const custSync = () => (syncing ??= customers.sync().finally(() => { syncing = null; }));
    void custSync().catch((e) => app.log.error(e)); // back-fill existing leads on boot
    api.get<{ Querystring: { q?: string } }>('/api/customers', async (req) => {
      custView(req.user!.role); await custSync();
      const term = String(req.query?.q ?? '').trim().toLowerCase(), st = await customers.stats(), names = userNames();
      const list = (await customers.list()).filter((x) => !term || [x.name, x.company, x.phone, x.whatsapp, x.email, x.city, x.state, x.gst, x.notes, ...x.tags].some((v) => v && v.toLowerCase().includes(term)));
      return { data: list.map((x) => ({ ...x, createdByName: (x.createdBy && names.get(x.createdBy)) || null, ...(st.get(x.id) ?? NO_STATS)
        , ...(can(req.user!, 'prices.inr') ? {} : { orderTotal: null, paid: null, due: null }) })) };
    });
    api.get<{ Params: { id: string } }>('/api/customers/:id', async (req, reply) => {
      const u = req.user!; custView(u.role);
      const c = await customers.get(req.params.id); if (!c) return reply.code(404).send({ error: 'Not found' });
      const names = userNames(), st = (await customers.stats(c.id)).get(c.id) ?? NO_STATS, inr = can(u, 'prices.inr');
      const leadRows = await o.db.all('SELECT id FROM leads WHERE customer_id = ? ORDER BY created_at DESC', c.id);
      const leads: Rec[] = [], quoteRows: Rec[] = [], orderRows: Rec[] = [], shipRows: Rec[] = [];
      for (const { id } of leadRows) {
        const l = await leadDb.get(id); if (!l) continue;
        const a = await assign.get(id), m = await wf.meta(id);
        leads.push({ id, leadRef: l.leadRef, product: l.productInterest, quantity: l.quantity, unit: l.unit, status: m?.closedAt ? 'CLOSED' : l.status, createdAt: l.createdAt,
          ownerName: (a?.assignedTo && names.get(a.assignedTo)) || (a?.raisedBy && names.get(a.raisedBy)) || null });
        for (const q of await quotes.list(id)) if (q.cq) quoteRows.push({ id: q.id, leadId: id, leadRef: l.leadRef, product: q.product, status: q.status, updatedAt: q.updatedAt,
          ...(inr ? { qty: q.cq.qty, unitPrice: q.cq.unitPrice, currency: 'INR', total: cqTotals(q.cq).total } : {}) });
        for (const x of await orders.byLead(id)) {
          orderRows.push({ id: x.id, leadId: id, leadRef: l.leadRef, product: x.product, qty: x.qty, paymentStatus: x.paymentStatus, production: x.production, indiaStatus: x.indiaStatus, createdAt: x.createdAt,
            ...(inr ? { agreedPrice: x.agreedPrice, advance: x.advance, total: x.qty * x.agreedPrice } : {}) });
          const sh = await ships.byOrder(x.id); if (sh) shipRows.push({ id: sh.id, leadId: id, leadRef: l.leadRef, ref: sh.ref, status: sh.status, mode: sh.mode, etd: sh.etd, eta: sh.eta, deliveredAt: sh.deliveredAt });
        }
      }
      return { data: { ...c, createdByName: (c.createdBy && names.get(c.createdBy)) || null, ...st, ...(inr ? {} : { orderTotal: null, paid: null, due: null }),
        leads, quotes: quoteRows, orders: orderRows, shipments: shipRows } };
    });
    const custErr = (e: unknown) => { if (e instanceof BadCustomer) throw bad(e.message); throw e; };
    api.post<{ Body: Record<string, unknown> }>('/api/customers', async (req, reply) => { custOnly(req.user!.role);
      return reply.code(201).send({ data: await customers.add(req.body ?? {}, req.user!.id).catch(custErr) }); });
    api.patch<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/customers/:id', async (req, reply) => {
      custOnly(req.user!.role);
      const c = await customers.update(req.params.id, req.body ?? {}).catch(custErr);
      return c ? { data: c } : reply.code(404).send({ error: 'Not found' });
    });
    api.post<{ Params: { id: string }; Body: { from?: string[] } }>('/api/customers/:id/merge', async (req, reply) => {
      custOnly(req.user!.role);
      const from = Array.isArray(req.body?.from) ? req.body!.from.map(String) : [];
      if (!from.length) throw bad('Pick customers to merge');
      const c = await customers.merge(req.params.id, from).catch(custErr);
      return c ? { data: c } : reply.code(404).send({ error: 'Not found' });
    });
    api.delete<{ Params: { id: string } }>('/api/customers/:id', async (req, reply) => {
      const role = req.user!.role; custOnly(role);
      if (role !== 'SUPER_ADMIN' && role !== 'INDIA_ADMIN') throw new Forbidden('Only an India admin can delete customers');
      if (await customers.leadCount(req.params.id)) throw bad('This customer has leads, merge it into another customer instead', 409);
      if (await o.db.get('SELECT 1 FROM shipping_requests WHERE customer_id = ? LIMIT 1', req.params.id)) throw bad('This customer has shipping requests, merge it into another customer instead', 409);
      return (await customers.remove(req.params.id)) ? reply.code(204).send() : reply.code(404).send({ error: 'Not found' });
    });
    /** The directory customer a lead is linked to (India + super admin), with its totals; null when unlinked. */
    api.get<{ Params: { id: string } }>('/api/leads/:id/customer', async (req, reply) => {
      const u = req.user!; custView(u.role);
      const lead = await leadDb.get(req.params.id); if (!lead) return reply.code(404).send({ error: 'Not found' });
      const cid = await customers.customerOf(req.params.id); const c = cid ? await customers.get(cid) : null;
      if (!c) return { data: null };
      const st = (await customers.stats(c.id)).get(c.id) ?? NO_STATS;
      return { data: { ...c, ...st, ...(can(u, 'prices.inr') ? {} : { orderTotal: null, paid: null, due: null }) } };
    });
    /** Re-link a lead to another customer (India side). */
    api.post<{ Params: { id: string }; Body: { customerId?: string } }>('/api/leads/:id/customer', async (req, reply) => {
      custOnly(req.user!.role);
      const lead = await leadDb.get(req.params.id); if (!lead) return reply.code(404).send({ error: 'Not found' });
      const c = await customers.get(String(req.body?.customerId ?? '')); if (!c) throw bad('Unknown customer');
      await customers.link(req.params.id, c.id); return { data: { leadId: req.params.id, customerId: c.id } };
    });

    // ---- Generic filtered records API (used by mobile and web) ----
    const objOf = (plural: string): ObjectName => {
      // Only leads live in this API now (Source Easy's own database); the old Twenty objects are gone.
      const obj = PLURAL_TO_OBJECT[plural];
      if (obj !== 'lead') throw Object.assign(new Error('Unknown object'), { status: 404 });
      return obj;
    };
    api.get<{ Params: { plural: string }; Querystring: Record<string, string> }>('/api/records/:plural', async (req) => {
      const obj = objOf(req.params.plural), role = req.user!.role;
      if (!canRead(role, obj)) throw new Forbidden(`${role} may not read ${obj}`);
      const filter: Record<string, string> = {};
      const q = { ...(req.query ?? {}) };
      let mine: string | undefined;
      if (obj === 'lead' && q.assignedTo) { mine = q.assignedTo === 'me' ? req.user!.id : String(q.assignedTo); delete q.assignedTo; }
      for (const [k, v] of Object.entries(q)) {
        if (!FILTERABLE[obj]?.includes(k)) throw Object.assign(new Error(`Cannot filter ${obj} by ${k}`), { status: 400 });
        filter[k] = String(v);
      }
      const [rows, ctx] = await Promise.all([leadDb.list(filter), ctxOf(role)]);
      let data = rows.map((r) => readFilter(obj, r, ctx)).filter((r): r is Rec => !!r);
      if (obj === 'lead') {
        const all = await assign.all(), names = userNames();
        data = await Promise.all(data.map((r) => decorate(r, all.get(String(r.id)), names)));
        if (mine) data = data.filter((r) => r.assignedTo === mine);
        const sc = await scope(req.user!); if (sc) data = data.filter((r) => sc.has(String(r.id)));
      }
      data = data.sort((a, b) => Number(!!b.priority) - Number(!!a.priority) || String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
      return { data };
    });
    api.get<{ Params: { plural: string; id: string } }>('/api/records/:plural/:id', async (req, reply) => {
      const obj = objOf(req.params.plural), role = req.user!.role;
      if (!canRead(role, obj)) throw new Forbidden(`${role} may not read ${obj}`);
      const r = await leadDb.get(req.params.id);
      let f = r && readFilter(obj, r, await ctxOf(role));
      if (f) { const sc = await scope(req.user!); if (sc && !sc.has(String(f.id))) f = null; }
      if (f) f = await decorate(f, await assign.get(String(f.id)), userNames());
      return f ? { data: f } : reply.code(404).send({ error: 'Not found' });
    });
    api.post<{ Params: { plural: string }; Body: Rec }>('/api/records/:plural', async (req, reply) => {
      const obj = objOf(req.params.plural);
      const body = { ...(req.body ?? {}) }, to = obj === 'lead' ? takeAssignee(body) : undefined;
      // Picking an existing customer (India side): fills empty contact fields from the customer, then links the lead.
      const pickedId = obj === 'lead' && typeof body.customerId === 'string' ? body.customerId : null; delete body.customerId;
      const picked = pickedId && sides(req.user!.role).india && can(req.user!, 'customers.view') ? await customers.get(pickedId) : null;
      if (picked) {
        body.clientName ||= picked.company ?? picked.name; body.contactName ||= picked.name;
        if (!(body.contactPhone as Rec)?.primaryPhoneNumber && typeof body.contactPhone !== 'string' && picked.phone) body.contactPhone = { primaryPhoneNumber: picked.phone };
        if (!(body.contactEmail as Rec)?.primaryEmail && typeof body.contactEmail !== 'string' && picked.email) body.contactEmail = { primaryEmail: picked.email };
        body.deliveryCity ||= picked.city;
      }
      const data = { ...writeCheck(req.user!.role, obj, 'create', body) };
      // The reference is always assigned here (incl. offline mobile leads when they sync), never by the client.
      if (obj === 'lead') { data.assignedOffice ??= CHINA_LEAD_STATUSES.includes(String(data.status)) ? 'CHINA' : 'INDIA'; data.office ??= 'INDIA'; }
      const leadRef = await nextRef();
      data.leadRef = leadRef;
      const r = await leadDb.create(data);
      if (picked) await customers.link(String(r.id), picked.id);
      void custSync().catch(() => undefined);
      {
        const actor = req.user!, office: Office = data.assignedOffice === 'CHINA' ? 'CHINA' : 'INDIA';
        await assign.set(String(r.id), { raisedBy: officeOf(actor.role) === 'CHINA' ? null : actor.id });
        await ev(String(r.id), 'CREATED', actor, { channel: data.sourceChannel ?? null });
        if (data.summary) await ev(String(r.id), 'SUMMARY', actor);
        // India staff creating an India lead own it unless they pick someone else.
        await handoff({ ...data, id: r.id }, actor, office, to !== undefined ? to : office === 'INDIA' && officeOf(actor.role) === 'INDIA' ? actor.id : undefined);
      }
      return reply.code(201).send({ data: { id: r.id, leadRef } });
    });
    api.patch<{ Params: { plural: string; id: string }; Body: Rec }>('/api/records/:plural/:id', async (req, reply) => {
      const obj = objOf(req.params.plural), role = req.user!.role;
      const existing = await leadDb.get(req.params.id);
      if (!existing || !readFilter(obj, existing, await ctxOf(role))) return reply.code(404).send({ error: 'Not found' });
      if (obj === 'lead' && (await wf.meta(String(existing.id))).closedAt && role !== 'SUPER_ADMIN') throw new Forbidden('This lead is closed permanently');
      const body = { ...(req.body ?? {}) }, to = obj === 'lead' ? takeAssignee(body) : undefined;
      const data = Object.keys(body).length || to === undefined ? { ...writeCheck(role, obj, 'update', body, existing) } : {};
      // Handing a lead to China = assignedOffice CHINA. Moving it to a China stage (board drag, status change) implies that,
      // otherwise China would never see it (China only reads assignedOffice=CHINA leads).
      let deliverOrders: Order[] = [];
      if (obj === 'lead' && 'status' in data && data.status !== existing.status) { // board drag / status dropdown follow the shipping gates
        const os = await orders.byLead(String(existing.id)), shippedOs = os.filter((x) => x.production === 'SHIPPED');
        if (data.status === 'SHIPPING' && !shippedOs.length) throw bad('A lead moves to Shipping when China marks its order Shipped (with tracking/container no + ETD)', 409);
        if (data.status === 'DELIVERED') {
          if (!shippedOs.length) throw bad('Delivered unlocks after China marks the order Shipped', 409);
          if (!sides(role).india) throw new Forbidden('Only the India office marks an order delivered');
          deliverOrders = shippedOs.filter((x) => x.indiaStatus !== 'DELIVERED');
        }
        if (shippedOs.length && !['SHIPPING', 'DELIVERED', 'WON', 'LOST', 'COMPLETED'].includes(String(data.status))) throw bad('This lead has a shipped order and cannot go back to an earlier stage', 409);
      }
      if (obj === 'lead' && !('assignedOffice' in data) && existing.assignedOffice !== 'CHINA' && CHINA_LEAD_STATUSES.includes(String(data.status))) data.assignedOffice = 'CHINA';
      let target: Office | null = null;
      const a = obj === 'lead' ? await assign.get(String(existing.id)) : null;
      if (obj === 'lead') {
        const toChina = data.assignedOffice === 'CHINA' && existing.assignedOffice !== 'CHINA';
        const quotedByChina = data.status === 'QUOTED' && existing.status !== 'QUOTED' && (a?.ownerOffice ?? 'CHINA') === 'CHINA' && officeOf(role) === 'CHINA';
        target = toChina ? 'CHINA' : quotedByChina ? 'INDIA' : to !== undefined ? (a?.ownerOffice ?? ({ ...existing, ...data }.assignedOffice === 'CHINA' ? 'CHINA' : 'INDIA')) : null;
        if (target && to !== undefined) assertAssign(req.user!, existing, target, to);
      }
      const r = Object.keys(data).length ? await leadDb.update(req.params.id, data) : { id: req.params.id };
      if (obj === 'lead') {
        const id = String(existing.id);
        if ('status' in data && data.status !== existing.status) {
          await ev(id, 'STATUS', req.user!, { from: existing.status ?? null, to: data.status });
          if (['WON', 'LOST', 'DELIVERED', 'COMPLETED'].includes(String(data.status))) await stopClock(id);
          if (data.status === 'QUOTED' && officeOf(role) === 'CHINA') await syncFromSourcing(id, req.user!.id, { force: true });
        }
        if ('summary' in data && data.summary !== existing.summary) await ev(id, 'SUMMARY', req.user!);
      }
      if (target) await handoff({ ...existing, ...data }, req.user!, target, to);
      for (const x of deliverOrders) await applyOrder(req.user!, x, { ...existing, ...data }, { indiaStatus: 'DELIVERED' });
      if (obj === 'lead' && data.status === 'DELIVERED') await completeIfDelivered(String(existing.id), null, req.user!);
      return { data: { id: r.id ?? req.params.id } };
    });

    /** Who may hand a lead to `office`/`to`: any staff may send to the other office (member or queue); within an office only admins reassign others, staff may take it themselves. */
    const assertAssign = (actor: User, lead: Rec, office: Office, to: string | null) => {
      const s = sides(actor.role), mine = officeOf(actor.role);
      if (s.superAdmin) return;
      if (!s.india && lead.assignedOffice !== 'CHINA') throw new Forbidden('Lead is not assigned to China');
      if (office !== mine) return;
      if (s.admin || to === actor.id) return;
      throw new Forbidden('Only office admins can reassign within the office');
    };
    // Explicit send/return/reassign: { office: 'CHINA'|'INDIA', assignedTo?: userId|null, raisedBy?: userId (India admin/super admin, e.g. public enquiries) }
    api.post<{ Params: { id: string }; Body: { office?: string; assignedTo?: string | null; raisedBy?: string | null } }>('/api/leads/:id/assign', async (req, reply) => {
      const actor = req.user!, b = req.body ?? {};
      const lead = await leadDb.get(req.params.id);
      if (!lead || !readFilter('lead', lead, await ctxOf(actor.role))) return reply.code(404).send({ error: 'Not found' });
      const office = b.office === 'CHINA' || b.office === 'INDIA' ? b.office : ((await assign.get(String(lead.id)))?.ownerOffice ?? (lead.assignedOffice === 'CHINA' ? 'CHINA' : 'INDIA'));
      const to = 'assignedTo' in b ? (b.assignedTo ? String(b.assignedTo) : null) : undefined;
      assertAssign(actor, lead, office, to ?? null);
      if ('raisedBy' in b) {
        if (!(actor.role === 'SUPER_ADMIN' || actor.role === 'INDIA_ADMIN')) throw new Forbidden('Only India admins can set who raised a lead');
        const u = b.raisedBy ? o.users.byId(String(b.raisedBy)) : null;
        if (b.raisedBy && !indiaOwner(u)) return reply.code(400).send({ error: 'raisedBy must be an active India staff member' });
        await assign.set(String(lead.id), { raisedBy: u?.id ?? null });
      }
      if (office === 'CHINA' && lead.assignedOffice !== 'CHINA') {
        if (!sides(actor.role).india) throw new Forbidden('Only India can send a lead to China');
        const patch: Rec = { assignedOffice: 'CHINA', ...(CHINA_LEAD_STATUSES.includes(String(lead.status)) ? {} : { status: 'ASSIGNED' }) };
        await leadDb.update(String(lead.id), patch); Object.assign(lead, patch);
      }
      if (b.office || to !== undefined) await handoff(lead, actor, office, to);
      if (office === 'INDIA' && officeOf(actor.role) === 'CHINA') await syncFromSourcing(String(lead.id), actor.id, { force: true });
      const f = readFilter('lead', lead, await ctxOf(actor.role))!;
      return { data: await decorate(f, await assign.get(String(lead.id)), userNames()) };
    });
    // India owner of a lead (public enquiries): India staff take an unowned lead themselves; India admin / super admin assign or reassign any India member.
    // The owner becomes the raiser (return-to-raiser, rejections), the India assignee + SLA holder while India holds it, and gets a bell notification.
    api.post<{ Params: { id: string }; Body: { userId?: string } }>('/api/leads/:id/india-owner', async (req, reply) => {
      const actor = req.user!, lead = await leadDb.get(req.params.id);
      if (!lead || !readFilter('lead', lead, await ctxOf(actor.role))) return reply.code(404).send({ error: 'Not found' });
      const admin = actor.role === 'SUPER_ADMIN' || actor.role === 'INDIA_ADMIN';
      if (!admin && officeOf(actor.role) !== 'INDIA') throw new Forbidden('Only India staff can take a lead');
      const to = String(req.body?.userId || actor.id), u = o.users.byId(to);
      if (!indiaOwner(u)) return reply.code(400).send({ error: 'Owner must be an active India staff member' });
      if (!admin && to !== actor.id) throw new Forbidden('Only India admins can assign other India staff');
      const id = String(lead.id), prev = await assign.get(id);
      if (!admin && !noIndiaOwner(lead, prev)) return reply.code(409).send({ error: 'This lead already has an India owner', code: 'taken' });
      if (!admin) { // atomic claim: two staff tapping at once, only one wins
        const n = await o.db.run("UPDATE leads SET raised_by = ?, assigned_at = COALESCE(assigned_at, ?) WHERE id = ? AND raised_by IS NULL", to, new Date().toISOString(), id);
        if (!n) return reply.code(409).send({ error: 'This lead already has an India owner', code: 'taken' });
      }
      await assign.set(id, { raisedBy: to });
      const office: Office = (await assign.get(id))?.ownerOffice ?? (lead.assignedOffice === 'CHINA' ? 'CHINA' : 'INDIA');
      if (office === 'INDIA') await handoff(lead, actor, 'INDIA', to);
      else {
        await ev(id, 'REASSIGNED', actor, { office: 'INDIA', to: u!.name, raiser: true });
        if (to !== actor.id) await assign.notify([to], { leadId: id, leadRef: (lead.leadRef as string) ?? null, product: (lead.productInterest as string) ?? null, kind: 'ASSIGNED', office: 'INDIA', byName: actor.name });
      }
      await liveData({ type: 'lead', id, leadId: id, at: Date.now() });
      return { data: await decorate(readFilter('lead', lead, await ctxOf(actor.role))!, await assign.get(id), userNames()) };
    });
    // Active members of an office, for the assignee picker (id, name, role only).
    api.get<{ Querystring: { office?: string } }>('/api/staff', async (req) => {
      const office = req.query?.office === 'CHINA' ? 'CHINA' : 'INDIA';
      const a = avatars.urls();
      return { data: staffOf(office).map((u) => ({ id: u.id, name: u.name, role: u.role, avatarUrl: a.get(u.id) ?? null })) };
    });
    // ---- Timeline, priority, SLA ----
    api.get<{ Params: { id: string } }>('/api/leads/:id/timeline', async (req) => {
      const id = await attLead(req), lead = (await leadDb.get(id))!, a = await assign.get(id);
      let events = await wf.events(id);
      if (!events.some((e) => e.kind === 'CREATED')) // older leads: synthesise the creation step
        events = [{ id: `created-${id}`, leadId: id, at: new Date(String(lead.createdAt ?? Date.now())).toISOString(), kind: 'CREATED', actorId: a?.raisedBy ?? null,
          actorName: (a?.raisedBy && o.users.byId(a.raisedBy)?.name) || null, actorOffice: a?.raisedBy ? 'INDIA' : null, data: { channel: lead.sourceChannel ?? null }, vis: 'ALL' }, ...events];
      return { data: { events: events.map((e) => viewEvent(req.user!.role, e)).filter(Boolean), progress: await stageOf(lead, a?.ownerOffice ?? null),
        priority: await wf.priority(id), sla: await slaView(id, userNames()), settings: await wf.sla() } };
    });
    // ---- Lost leads: reopen, copy to a new lead, close permanently, follow-up reminder (India office + super admin) ----
    const lostLead = async (req: FastifyRequest<{ Params: { id: string } }>) => {
      const u = req.user!; if (!sides(u.role).india) throw new Forbidden('Only the India office or the super admin can do this');
      const lead = await leadDb.get(req.params.id); if (!lead) throw bad('Not found', 404);
      return { u, lead, id: String(lead.id), meta: await wf.meta(String(lead.id)) };
    };
    const fuDate = (v: unknown) => { if (v == null || v === '') return null; const d = String(v).slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw bad('Follow-up date must be YYYY-MM-DD'); return d; };
    const leadOut = async (u: User, id: string) => { const r = await leadDb.get(id); const f = r && readFilter('lead', r, await ctxOf(u.role)); return f ? decorate(f, await assign.get(id), userNames()) : null; };
    api.post<{ Params: { id: string }; Body: Rec }>('/api/leads/:id/reopen', async (req) => {
      const { u, lead, id, meta } = await lostLead(req), b = req.body ?? {};
      if (meta.closedAt && u.role !== 'SUPER_ADMIN') throw new Forbidden('This lead was closed permanently; only the super admin can reopen it');
      if (lead.status === 'COMPLETED' && u.role !== 'SUPER_ADMIN') throw new Forbidden('Only the super admin can reopen a completed lead');
      if (!meta.closedAt && lead.status !== 'LOST' && lead.status !== 'COMPLETED') throw bad('Only lost, completed or closed leads can be reopened', 409);
      const to: Office = String(b.office ?? 'INDIA').toUpperCase() === 'CHINA' ? 'CHINA' : 'INDIA';
      if (meta.closedAt) await wf.reopenLead(id);
      const wasDone = lead.status === 'COMPLETED', shippedAny = wasDone && (await orders.byLead(id)).some((x) => x.production === 'SHIPPED');
      // A completed lead with shipped orders reopens back into Shipping (its orders/shipments reopen too); others restart.
      const ns = shippedAny ? 'SHIPPING' : to === 'CHINA' ? 'ASSIGNED' : 'NEW';
      if (wasDone) await orders.setClosed(id, false);
      await leadDb.update(id, shippedAny ? { status: ns } : { status: ns, assignedOffice: to });
      await ev(id, 'REOPENED', u, { office: to, orders: wasDone || undefined });
      if (wasDone) { for (const x of await orders.byLead(id)) await liveData({ type: 'order', id: x.id, leadId: id, closed: false, at: Date.now() }); await liveData({ type: 'lead', id, leadId: id, at: Date.now() }); }
      if (shippedAny) return { data: await leadOut(u, id) };
      await handoff({ ...lead, status: to === 'CHINA' ? 'ASSIGNED' : 'NEW' }, u, to, b.assignedTo === undefined ? undefined : (b.assignedTo as string | null));
      return { data: await leadOut(u, id) };
    });
    api.post<{ Params: { id: string } }>('/api/leads/:id/copy', async (req, reply) => {
      const { u, lead, id } = await lostLead(req);
      const keep = ['clientName', 'contactPhone', 'contactEmail', 'contactName', 'productInterest', 'quantity', 'unit', 'targetPrice', 'deliveryCity', 'referenceUrl', 'enquiryMessage', 'summary', 'sourceChannel'];
      const data: Rec = { status: 'NEW', assignedOffice: 'INDIA', office: 'INDIA' };
      for (const k of keep) if (lead[k] != null && lead[k] !== '') data[k] = lead[k];
      data.leadRef = await nextRef();
      const r = await leadDb.create(data); const nid = String(r.id);
      // Media: copy every file of the old lead.
      const files = uploads.list(id).map((a) => uploads.read(id, a.id)).filter(Boolean).map((x) => ({ name: x!.meta.name, mime: x!.meta.mime, data: x!.data }));
      if (files.length) { uploads.save(nid, files); await mediaSync(nid, uploads.list(nid)); }
      await assign.set(nid, { raisedBy: u.role === 'SUPER_ADMIN' ? (await assign.get(id))?.raisedBy ?? u.id : u.id });
      await wf.linkFrom(nid, id, (lead.leadRef as string) ?? null);
      await ev(nid, 'CREATED_FROM', u, { ref: lead.leadRef ?? null }); await ev(id, 'COPIED_TO', u, { ref: data.leadRef });
      if (await wf.priority(id)) await wf.setPriority(nid, true);
      await handoff({ ...data, id: nid }, u, 'INDIA', u.role === 'SUPER_ADMIN' ? undefined : u.id);
      return reply.code(201).send({ data: await leadOut(u, nid) });
    });
    api.post<{ Params: { id: string }; Body: Rec }>('/api/leads/:id/close-permanent', async (req) => {
      const { u, lead, id, meta } = await lostLead(req), b = req.body ?? {};
      if (meta.closedAt) throw bad('Already closed', 409);
      if (!['LOST', 'NEW', 'ASSIGNED', 'SOURCING', 'QUOTED', 'APPROVED'].includes(String(lead.status))) throw bad('Leads with an order cannot be closed', 409);
      const fu = fuDate(b.followUp);
      if (lead.status !== 'LOST') await leadDb.update(id, { status: 'LOST', ...(b.reason ? { winLossReason: String(b.reason).slice(0, 500) } : {}) });
      await wf.closeLead(id, u.id); await stopClock(id);
      await ev(id, 'CLOSED_PERMANENT', u, { reason: b.reason ? String(b.reason).slice(0, 300) : null, followUp: fu });
      if (fu) await wf.setFollowUp(id, fu, u.id);
      return { data: await leadOut(u, id) };
    });
    api.post<{ Params: { id: string }; Body: Rec }>('/api/leads/:id/follow-up', async (req) => {
      const { u, id } = await lostLead(req), fu = fuDate((req.body ?? {}).date);
      await wf.setFollowUp(id, fu, u.id); await ev(id, 'FOLLOW_UP_SET', u, { date: fu });
      return { data: await leadOut(u, id) };
    });
    api.post<{ Params: { id: string }; Body: { priority?: boolean } }>('/api/leads/:id/priority', async (req) => {
      const u = req.user!;
      if (!sides(u.role).india) throw new Forbidden('Only the India office or the super admin can set priority');
      const id = await attLead(req), on = !!req.body?.priority;
      if ((await wf.priority(id)) !== on) {
        const c = await wf.setPriority(id, on);
        await ev(id, 'PRIORITY', u, { on, ...(c ? { dueAt: c.dueAt } : {}) });
        const a = await assign.get(id), who = c?.assignee ?? (a?.assignedTo || null);
        const lead = (await leadDb.get(id))!;
        const recips = (who ? [who] : c ? queueWatchers(c.office) : []).filter((x) => x !== u.id);
        if (recips.length) await assign.notify(recips, { leadId: id, leadRef: (lead.leadRef as string) ?? null, product: (lead.productInterest as string) ?? null, kind: 'PRIORITY', office: c?.office ?? a?.ownerOffice ?? 'INDIA', byName: u.name });
      }
      return { data: { priority: await wf.priority(id), sla: await slaView(id, userNames()) } };
    });
    api.get('/api/settings/sla', async () => ({ data: await wf.sla() }));
    api.put<{ Body: { normalMinutes?: number; priorityMinutes?: number; warnMinutes?: number } }>('/api/settings/sla', async (req) => {
      return { data: await wf.setSla(req.body ?? {}) };
    });
    api.get<{ Querystring: { days?: string } }>('/api/sla/report', async (req) => {
      const u = req.user!;
      const days = Math.min(365, Math.max(1, Number(req.query?.days) || 30)), now = (o.now ?? Date.now)();
      const since = new Date(now - days * 864e5).toISOString(), names = userNames();
      const done = (await wf.runs(since)).map((r) => ({ ...r, open: false }));
      const open = (await wf.clocks()).map((c) => ({ ...c, endedAt: null, open: true, breached: c.breached || new Date(now).toISOString() > c.dueAt }));
      const all = [...done, ...open];
      const office = (['INDIA', 'CHINA'] as Office[]).map((of) => {
        const rs = all.filter((r) => r.office === of), closed = rs.filter((r) => !r.open);
        const onTime = closed.filter((r) => !r.breached).length;
        return { office: of, total: closed.length, onTime, breached: rs.filter((r) => r.breached).length, running: rs.filter((r) => r.open).length,
          onTimePct: closed.length ? Math.round((onTime / closed.length) * 100) : null };
      });
      const m = new Map<string, { id: string | null; name: string | null; office: Office; total: number; breached: number }>();
      for (const r of all) {
        const k = `${r.office}:${r.assignee ?? ''}`;
        const x = m.get(k) ?? { id: r.assignee, name: (r.assignee && names.get(r.assignee)) || null, office: r.office, total: 0, breached: 0 };
        x.total++; if (r.breached) x.breached++; m.set(k, x);
      }
      return { data: { days, office, members: [...m.values()].sort((a, b) => b.breached - a.breached || b.total - a.total), settings: await wf.sla() } };
    });
    api.get('/api/notifications', async (req) => assign.list(req.user!.id));
    // Mobile push device tokens (FCM). Registering a token moves it to the signed-in user.
    api.post<{ Body: { token?: string; platform?: string } }>('/api/devices', async (req, reply) => {
      const t = String(req.body?.token ?? '');
      if (!t || t.length > 4096) return reply.code(400).send({ error: 'token required' });
      await push.register(req.user!.id, t, String(req.body?.platform ?? 'android'));
      return { ok: true, push: push.enabled };
    });
    api.delete<{ Body: { token?: string } | null }>('/api/devices', async (req) => { await push.unregister(req.user!.id, req.body?.token ? String(req.body.token) : undefined); return { ok: true }; });
    // Real-time stream (Server-Sent Events). Sends `notification` events with the same privacy-safe payload as the list.
    api.get('/api/notifications/stream', async (req, reply) => {
      const uid = req.user!.id, unread0 = await assign.unreadOf(uid);
      const tokenV = req.headers.authorization ? (jwt.decode(req.headers.authorization.slice(7)) as { v?: number } | null)?.v : undefined;
      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      const send = (ev: string, data: unknown) => res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
      res.write('retry: 3000\n\n');
      send('hello', { unread: unread0 });
      const off = assign.subscribe(uid, (n, unread) => send('notification', { notification: n, unread }));
      const offData = onLiveData((d) => {
        if (d?.type === 'customer-notif') return; // customer inbox signal: portal streams only
        // Customer online / last seen is customer identity: only the Customer support desk (never China) receives it.
        if (d?.type === 'cpresence' && (isChinaRole(req.user!.role) || !canAccessSupportInbox(req.user!))) return;
        // Desk conversations: customer support never reaches China; supplier email only reaches China and super admin.
        if (d?.type === 'chat' && (d.kind === 'CUSTOMER_SUPPORT' || d.kind === 'SUPPLIER_EMAIL') && !canAccessDeskKind(req.user!, d.kind)) return;
        // Internal channels/DMs: only members (plus channel managers / super admin) receive the event.
        if (d?.type === 'chat' && (d.kind === 'CHANNEL' || d.kind === 'DM')) {
          const ids = Array.isArray(d.memberIds) ? d.memberIds.map(String) : [];
          const u = req.user!;
          const allowed = ids.includes(u.id) || u.role === 'SUPER_ADMIN' || perms.can(u, 'chat.view_all')
            || (d.kind === 'CHANNEL' && perms.can(u, 'chat.manage_channels'));
          if (!allowed) return;
        }
        send('change', d);
      });
      // Presence for the customer support desk: an open staff stream = connected (TTL in Redis, so a dropped phone/tab expires on its own).
      const beat = () => { void presence.touch(uid).catch(() => undefined); };
      beat();
      const ping = setInterval(() => { res.write(': ping\n\n'); beat(); }, 25000);
      // Revocation (password/role change, disabled or removed user) arrives on Redis `se:revoke`: end this stream.
      const revoke = () => {
        const u = o.users.byId(uid);
        if (!u || !u.active || o.users.tokenVersion(uid) !== tokenV) { try { send('revoked', {}); } catch { /* closed */ } res.end(); close(); }
      };
      let set = revokeSubs.get(uid); if (!set) revokeSubs.set(uid, (set = new Set())); set.add(revoke);
      const close = () => { clearInterval(ping); off(); offData(); set!.delete(revoke); if (!set!.size) revokeSubs.delete(uid); };
      req.raw.on('close', close); res.on('error', close);
    });
    api.post<{ Params: { id: string } }>('/api/notifications/:id/read', async (req) => ({ ok: await assign.markRead(req.user!.id, req.params.id) }));
    api.post('/api/notifications/read-all', async (req) => ({ ok: await assign.markRead(req.user!.id) }));

    // ---- Super admin ----
    api.get('/api/backups', async (req) => {
      if (req.user!.role !== 'SUPER_ADMIN') throw new Forbidden('Super admin only');
      return { data: o.backupLinks ?? [] };
    });

    // ---- User management (admins manage their own side) ----
    const assertManage = (actor: User, role: Role) => {
      if (!manageable(actor).includes(role)) throw new Forbidden(`${actor.role} cannot manage ${role} users`);
    };
    api.get('/api/users', async (req) => {
      const allowed = manageable(req.user!);
      if (!allowed.length) throw new Forbidden('Admins only');
      const a = avatars.urls();
      return { data: o.users.list().filter((u) => allowed.includes(u.role)).map((u) => ({ ...u, avatarUrl: a.get(u.id) ?? null })) };
    });
    api.post<{ Params: { id: string } }>('/api/users/:id/avatar', async (req) => {
      if (req.user!.role !== 'SUPER_ADMIN') throw new Forbidden('Super admin only');
      if (!o.users.byId(req.params.id)) throw Object.assign(new Error('Not found'), { status: 404 });
      await avatars.set(req.params.id, await readImage(req)); return { data: { avatarUrl: avatarOf(req.params.id) } };
    });
    api.delete<{ Params: { id: string } }>('/api/users/:id/avatar', async (req) => {
      if (req.user!.role !== 'SUPER_ADMIN') throw new Forbidden('Super admin only');
      await avatars.remove(req.params.id); return { data: { avatarUrl: null } };
    });
    api.post<{ Body: { email: string; name: string; role: Role; password: string; chatwootAgentId?: number } }>('/api/users', async (req, reply) => {
      const b = req.body ?? ({} as never);
      if (!isRole(b.role)) return reply.code(400).send({ error: 'Invalid role' });
      assertManage(req.user!, b.role);
      let u: User;
      try { u = await o.users.create(b.email ?? '', b.name ?? '', b.role, b.password ?? ''); }
      catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
      return reply.code(201).send({ data: u });
    });
    // Losing the last active super admin would lock everyone out of user management.
    const lastSuper = (t: User, next: { role?: Role; active?: boolean } | 'delete') =>
      t.role === 'SUPER_ADMIN' && t.active && (next === 'delete' || (next.role && next.role !== 'SUPER_ADMIN') || next.active === false) &&
      o.users.activeSuperAdmins() <= 1;
    api.patch<{ Params: { id: string }; Body: { name?: string; email?: string; role?: Role; active?: boolean } }>('/api/users/:id', async (req, reply) => {
      const t = o.users.byId(req.params.id);
      if (!t) return reply.code(404).send({ error: 'Not found' });
      const b = req.body ?? {};
      assertManage(req.user!, t.role);
      if (b.role) { if (!isRole(b.role)) return reply.code(400).send({ error: 'Invalid role' }); assertManage(req.user!, b.role); }
      if (b.email !== undefined && b.email.trim().toLowerCase() !== t.email && req.user!.role !== 'SUPER_ADMIN') throw new Forbidden('Only the super admin can change a login email');
      if (t.id === req.user!.id && ((b.role && b.role !== t.role) || b.active === false)) throw new Forbidden('You cannot change your own role or disable yourself');
      if (lastSuper(t, b)) return reply.code(409).send({ error: 'This is the last active super admin', code: 'last_super_admin' });
      let u: User | null;
      try { u = await o.users.update(t.id, { name: b.name, email: b.email, role: b.role, active: b.active }); } catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
      return { data: u };
    });
    // Hard delete (super admin only). Leads/quotes keep their references; only the login goes.
    api.delete<{ Params: { id: string } }>('/api/users/:id', async (req, reply) => {
      if (req.user!.role !== 'SUPER_ADMIN') throw new Forbidden('Only the super admin can remove staff');
      const t = o.users.byId(req.params.id);
      if (!t) return reply.code(404).send({ error: 'Not found' });
      if (t.id === req.user!.id) throw new Forbidden('You cannot remove yourself');
      if (lastSuper(t, 'delete')) return reply.code(409).send({ error: 'This is the last active super admin', code: 'last_super_admin' });
      await o.users.remove(t.id); await avatars.remove(t.id);
      await assign.forgetUser(t.id); await perms.forgetUser(t.id);
      return reply.code(204).send();
    });
    api.post<{ Params: { id: string }; Body: { password: string } }>('/api/users/:id/password', async (req, reply) => {
      const t = o.users.byId(req.params.id);
      if (!t) return reply.code(404).send({ error: 'Not found' });
      assertManage(req.user!, t.role);
      try { await o.users.setPassword(t.id, req.body?.password ?? ''); } catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
      return { ok: true };
    });

    // ---- Per-user permissions (super admin sets; the user and their managers can read) ----
    api.get('/api/permissions/catalog', async () => ({ data: PERMISSIONS }));
    api.get<{ Params: { id: string } }>('/api/users/:id/permissions', async (req) => {
      const u = req.user!, t = o.users.byId(req.params.id);
      if (!t) throw Object.assign(new Error('Not found'), { status: 404 });
      if (u.id !== t.id && !manageable(u).includes(t.role)) throw new Forbidden('Not allowed');
      const names = userNames();
      return { data: { userId: t.id, role: t.role, editable: u.role === 'SUPER_ADMIN' && t.role !== 'SUPER_ADMIN', permissions: perms.matrix(t),
        audit: (await perms.audit(t.id, 50)).map((a) => ({ ...a, changedByName: (a.changedBy && names.get(a.changedBy)) || null })) } };
    });
    api.put<{ Params: { id: string }; Body: { permissions?: Record<string, boolean | null> } }>('/api/users/:id/permissions', async (req) => {
      const u = req.user!; if (u.role !== 'SUPER_ADMIN') throw new Forbidden('Only the super admin can change permissions');
      const t = o.users.byId(req.params.id); if (!t) throw Object.assign(new Error('Not found'), { status: 404 });
      const ch = req.body?.permissions; if (!ch || typeof ch !== 'object') throw bad('permissions object required');
      const changed = await perms.set(t, ch, u.id);
      return { data: { changed, permissions: perms.matrix(t) } };
    });
    api.get<{ Querystring: { limit?: string } }>('/api/permissions/audit', async (req) => {
      if (req.user!.role !== 'SUPER_ADMIN') throw new Forbidden('Super admin only');
      const names = userNames();
      return { data: (await perms.audit(undefined, Math.min(500, Number(req.query?.limit) || 100))).map((a) => ({ ...a, userName: names.get(a.userId) ?? null, changedByName: (a.changedBy && names.get(a.changedBy)) || null })) };
    });
    // ---- CSV export: re-reads the same role/permission-filtered endpoints as the app, so nothing hidden can leak. ----
    const EXPORTS: Record<string, string> = { leads: '/api/records/leads', quotes: '/api/quotes', orders: '/api/orders', shipments: '/api/shipments' };
    const cell = (v: unknown): string => { if (v == null) return ''; const x = typeof v === 'object' ? ((v as any).primaryEmail ?? (v as any).primaryPhoneNumber ?? (v as any).primaryLinkUrl ?? ((v as any).amountMicros != null ? `${(v as any).amountMicros / 1e6} ${(v as any).currencyCode ?? ''}`.trim() : JSON.stringify(v))) : String(v);
      return /[",\n\r]/.test(x) || /^[=+\-@]/.test(x) ? `"${(/^[=+\-@]/.test(x) ? "'" : '') + x.replace(/"/g, '""')}"` : x; };
    // ======================= Customer portal =======================
    // ---- Staff: manual provisioning (India admin / super admin with portal.logins.manage) ----
    const portalAdmin = (u: User) => {
      if (u.role !== 'SUPER_ADMIN' && u.role !== 'INDIA_ADMIN') throw new Forbidden('Only an India admin or the super admin can manage customer logins');
      need(u, 'portal.logins.manage');
    };
    const portalErr = (e: unknown) => { if (e instanceof PortalError) throw Object.assign(new Error(e.message), { status: e.status, appCode: e.code }); if (e instanceof BadCustomer) throw bad(e.message); throw e; };
    const staffActor = (u: User) => ({ id: u.id, kind: 'STAFF' as const });
    /**
     * "Customer registrations" queue (self-registrations + enquiry login requests). Viewing: super admin, Marketplace Team, and
     * India roles that can already see customers (read-only). Deciding (approve / reject / note / reset / send): super admin and
     * Marketplace Team only. China roles never see it. Temporary passwords are returned exactly once and never logged or audited.
     */
    const regDecider = (u: User) => u.role === 'SUPER_ADMIN' || u.role === 'MARKETPLACE_TEAM';
    const regView = (u: User) => { if (regDecider(u)) return; if (!viewSides(u.role).india || sides(u.role).china || !can(u, 'customers.view')) throw new Forbidden('You cannot see customer registrations'); };
    const regDecide = (u: User) => { if (!regDecider(u)) throw new Forbidden('Only the Marketplace Team or the super admin can approve customer registrations'); };
    const loginUrl = () => `${(process.env.APP_URL || 'https://sourceeasy.in').replace(/\/+$/, '')}/portal`;
    const loginEmail = (r: { name: string; email: string | null; phone: string }, pw: string) => ({
      to: r.email ?? '', subject: 'Your Source Easy customer login',
      text: `Dear ${r.name},\n\nThank you for registering with Source Easy. Your account is verified.\n\nSign in at ${loginUrl()} (or in the Source Easy customer app)\nLogin: ${r.email || r.phone} (or your mobile number ${r.phone})\nTemporary password: ${pw}\n\nYou will be asked to set your own password the first time you sign in.\n\nRegards,\nSource Easy\n+91 72995 41489 · fortuneengineering05@gmail.com`,
    });
    const canEmail = () => !!notifier.email?.enabled;
    const regOut = async (r: NonNullable<Awaited<ReturnType<typeof portal.requestById>>>, u: User, names = userNames()) => {
      const lead = r.leadId ? await leadDb.get(r.leadId) : null;
      const viaLead = r.leadId ? await customers.customerOf(r.leadId) : null;
      // Only a SUGGESTION from typed contact details; approval needs an explicit, verified choice.
      const suggested = r.customerId ?? viaLead ?? (await customers.match(r.phone, r.email, r.company));
      const c = suggested ? await customers.get(suggested) : null;
      const phoneMatches = !!c && !!phoneKey(c.phone) && phoneKey(c.phone) === phoneKey(r.phone);
      const otherLeads = c ? Math.max(0, (await customers.leadCount(c.id)) - (viaLead === c.id ? 1 : 0)) : 0;
      const login = r.status === 'APPROVED' && r.customerId ? await portal.byCustomer(r.customerId) : null;
      const existing = login ?? (await portal.byPhone(r.phone)) ?? (c ? await portal.byCustomer(c.id) : null);
      return { ...r, leadRef: (lead?.leadRef as string) ?? null, product: (lead?.productInterest as string) ?? null,
        decidedByName: (r.decidedBy && names.get(r.decidedBy)) || null, noteByName: (r.noteBy && names.get(r.noteBy)) || null,
        customer: c ? { id: c.id, name: c.name, company: c.company, phone: c.phone } : null, hasLogin: !!existing,
        login: login ? { active: login.active, mustChangePassword: login.mustChangePassword, lastLoginAt: login.lastLoginAt } : null,
        match: c ? { verified: false, phoneMatches, otherLeads } : null, canDecide: regDecider(u) };
    };
    api.get<{ Querystring: { status?: string } }>('/api/portal-admin/login-requests', async (req, reply) => {
      const u = req.user!; regView(u); await custSync();
      const st = ['PENDING', 'APPROVED', 'REJECTED'].includes(String(req.query?.status)) ? String(req.query!.status) : undefined, names = userNames();
      const out = [];
      for (const r of await portal.requests(st)) out.push(await regOut(r, u, names));
      return reply.header('x-can-decide', regDecider(u) ? '1' : '0').header('x-can-email', canEmail() ? '1' : '0').send({ data: out, canDecide: regDecider(u), canEmail: canEmail() });
    });
    /**
     * Approve: the approver says explicitly WHICH customer this person is (`customerId`, after calling the number) or creates a new
     * one (`createNew`). A different phone on the chosen customer needs `confirmMismatch`. An enquiry lead becomes visible in the
     * portal only with `shareEnquiry`. Returns the temporary password ONCE plus a ready-to-send email text.
     */
    api.post<{ Params: { id: string }; Body: { customerId?: string; createNew?: boolean; confirmMismatch?: boolean; shareEnquiry?: boolean; note?: string } }>('/api/portal-admin/login-requests/:id/approve', async (req) => {
      const u = req.user!; regDecide(u); const b = req.body ?? {};
      const r = await portal.requestById(req.params.id); if (!r) throw Object.assign(new Error('Not found'), { status: 404 });
      if (r.status !== 'PENDING') throw bad('This request was already handled', 409);
      if (!b.customerId && b.createNew !== true) throw Object.assign(new Error('Choose the verified customer for this login, or create a new customer'), { status: 400, appCode: 'customer_required' });
      let cid: string | null = b.customerId ? String(b.customerId) : null;
      if (cid) {
        const c = await customers.get(cid); if (!c) throw bad('Unknown customer');
        if (phoneKey(c.phone) && phoneKey(c.phone) !== phoneKey(r.phone) && b.confirmMismatch !== true)
          throw Object.assign(new Error('The requested phone differs from this customer\'s phone; confirm you verified this person'), { status: 409, appCode: 'phone_mismatch' });
      }
      const note = String(b.note ?? '').trim().slice(0, 500);
      const pw = tempPassword();
      const login = await o.db.tx(async (t) => {
        if (!cid) cid = (await customers.add({ name: r.name, company: r.company, phone: r.phone, email: r.email, city: r.city, gst: r.gst, tags: r.source === 'REGISTER' ? ['self-registered'] : [] }, u.id, t).catch(custErr)).id;
        const l = await portal.create(cid!, { name: r.name, phone: r.phone, email: r.email }, pw, u.id, t);
        // A registered email becomes a login ID too (the team verified the person by phone; the password goes to this email).
        if (r.source === 'REGISTER' && r.email) await t.run('UPDATE customer_users SET email_verified_at = now(), self_registered = true WHERE id = ?', l.id);
        await portal.decide(r.id, 'APPROVED', u.id, { customerId: cid }, t);
        if (note) await t.run('UPDATE portal_login_requests SET note = ?, note_by = ?, note_at = now() WHERE id = ?', note, u.id, r.id);
        await portal.audit(staffActor(u), 'LOGIN_ISSUED', cid, { requestId: r.id, source: r.source, verified: b.createNew === true ? 'new' : 'existing', mismatchConfirmed: !!b.confirmMismatch }, t);
        if (b.shareEnquiry === true && r.leadId) {
          await customers.link(r.leadId, cid!, t);
          await t.run('UPDATE leads SET portal_customer_id = ?, portal_shared_by = ?, portal_shared_at = now() WHERE id = ?', cid, u.id, r.leadId);
          await portal.audit(staffActor(u), 'LEAD_SHARED', cid, { leadId: r.leadId }, t);
        }
        return l;
      }).catch((e) => { if (/unique|duplicate/i.test(String(e?.message))) throw bad('This email or mobile number already has a portal login', 409); return portalErr(e); });
      // Shown once to the approver; only the bcrypt hash is stored.
      return { data: { login: loginView(login), tempPassword: pw, email: loginEmail(r, pw), canEmail: canEmail(), request: await regOut((await portal.requestById(r.id))!, u) } };
    });
    api.post<{ Params: { id: string }; Body: { reason?: string } }>('/api/portal-admin/login-requests/:id/reject', async (req) => {
      const u = req.user!; regDecide(u);
      const reason = String(req.body?.reason ?? '').trim().slice(0, 500); if (!reason) throw bad('A reason is required');
      const r = await portal.requestById(req.params.id); if (!r) throw Object.assign(new Error('Not found'), { status: 404 });
      await portal.decide(r.id, 'REJECTED', u.id, { reason }).catch(portalErr);
      await portal.audit(staffActor(u), 'LOGIN_REJECTED', r.id, { reason });
      return { data: await regOut((await portal.requestById(r.id))!, u) };
    });
    api.post<{ Params: { id: string }; Body: { note?: string } }>('/api/portal-admin/login-requests/:id/note', async (req) => {
      const u = req.user!; regDecide(u);
      const r = await portal.requestById(req.params.id); if (!r) throw Object.assign(new Error('Not found'), { status: 404 });
      const note = String(req.body?.note ?? '').trim().slice(0, 500);
      await portal.setNote(r.id, note, u.id);
      await portal.audit(staffActor(u), 'REGISTRATION_NOTE', r.id, { note });
      return { data: await regOut((await portal.requestById(r.id))!, u) };
    });
    /** New temporary password for an approved registration (customer forgot / never received it). Shown once, like approval. */
    api.post<{ Params: { id: string } }>('/api/portal-admin/login-requests/:id/reset-password', async (req) => {
      const u = req.user!; regDecide(u);
      const r = await portal.requestById(req.params.id); if (!r) throw Object.assign(new Error('Not found'), { status: 404 });
      const l = r.status === 'APPROVED' && r.customerId ? await portal.byCustomer(r.customerId) : null;
      if (!l) throw bad('This registration has no login to reset', 409);
      const pw = tempPassword();
      const nl = (await portal.setPassword(l.id, pw, true))!;
      await portal.audit(staffActor(u), 'PASSWORD_RESET', r.customerId, { requestId: r.id });
      return { data: { login: loginView(nl), tempPassword: pw, email: loginEmail({ name: r.name, email: nl.email ?? r.email, phone: nl.phone }, pw), canEmail: canEmail(), request: await regOut((await portal.requestById(r.id))!, u) } };
    });
    /**
     * Optional "Send by email" (only when email is configured, only on click). The approver's screen sends back the password it
     * was just shown; it is accepted only if it still matches the stored hash of an unchanged temporary password.
     */
    api.post<{ Params: { id: string }; Body: { password?: string } }>('/api/portal-admin/login-requests/:id/send-login-email', async (req) => {
      const u = req.user!; regDecide(u);
      if (!canEmail()) throw bad('Email is not configured. Copy the text and send it yourself.', 409);
      const r = await portal.requestById(req.params.id); if (!r) throw Object.assign(new Error('Not found'), { status: 404 });
      const l = r.status === 'APPROVED' && r.customerId ? await portal.byCustomer(r.customerId) : null;
      const pw = String(req.body?.password ?? '').slice(0, 200), to = l?.email ?? r.email;
      if (!l || !to || !l.mustChangePassword || !pw || !(await portal.checkPassword(l.id, pw))) throw bad('This temporary password is no longer valid. Reset the password to get a new one.', 409);
      const m = loginEmail({ name: r.name, email: to, phone: l.phone }, pw);
      // Sent only on this click; marked sensitive so no local copy keeps the password (the mail host's Sent folder does).
      await notifier.email.send({ to, subject: m.subject, text: m.text, html: loginEmailHtml({ name: r.name, loginUrl: loginUrl(), login: to || l.phone, phone: l.phone, password: pw }), sensitive: true });
      await portal.audit(staffActor(u), 'LOGIN_EMAILED', r.customerId, { requestId: r.id });
      return { data: { sent: true } };
    });
    const custOf = async (id: string) => { const c = await customers.get(id); if (!c) throw Object.assign(new Error('Not found'), { status: 404 }); return c; };
    api.get<{ Params: { id: string } }>('/api/customers/:id/portal-login', async (req) => {
      const u = req.user!; custOnly(u.role); const c = await custOf(req.params.id);
      const l = await portal.byCustomer(c.id), names = userNames();
      const audit = (u.role === 'SUPER_ADMIN' || (u.role === 'INDIA_ADMIN' && can(u, 'portal.logins.manage')))
        ? (await portal.auditFor(c.id)).map((a) => ({ at: a.at, action: a.action, by: a.actor_kind === 'STAFF' ? (names.get(a.actor_id) ?? null) : a.actor_kind === 'CUSTOMER' ? 'Customer' : null })) : [];
      return { data: { login: loginView(l), audit } };
    });
    /** Leads linked to this customer (internal CRM link) and whether each is shared to their portal. */
    api.get<{ Params: { id: string } }>('/api/customers/:id/portal-leads', async (req) => {
      const u = req.user!; custOnly(u.role); const c = await custOf(req.params.id);
      const rs = await o.db.all(`SELECT id, lead_ref, product_interest, source_channel, created_at, portal_customer_id, portal_shared_at FROM leads WHERE customer_id = ? ORDER BY created_at DESC LIMIT 200`, c.id);
      return { data: rs.map((r: any) => ({ id: r.id, leadRef: r.lead_ref, product: r.product_interest, sourceChannel: r.source_channel, createdAt: r.created_at,
        shared: r.portal_customer_id === c.id, sharedAt: r.portal_customer_id === c.id ? r.portal_shared_at : null })) };
    });
    // ---- Manufacturer details reveal (super admin / Marketplace Team; audit-logged; revocable; off by default) ----
    registerManufacturerShare(api, {
      db: o.db, attLead, names: userNames,
      notifyCustomer: async (leadId) => {
        const r = await o.db.get('SELECT customer_id, lead_ref FROM leads WHERE id = ? AND portal_customer_id = customer_id', leadId); if (!r) return;
        await notifyCustomer(r.customer_id, 'MANUFACTURER_SHARED', { reference: r.lead_ref, label: r.lead_ref }, `${leadId}:MFR:${Date.now()}`, { kind: 'request', id: leadId });
      },
      live: async (leadId) => { await liveData({ type: 'lead', id: leadId, leadId, at: Date.now() }); },
    });
    /** Verified share / unshare of one lead with the customer it is linked to (India admin / super admin). */
    api.post<{ Params: { id: string }; Body: { shared?: boolean } }>('/api/leads/:id/portal-share', async (req) => {
      const u = req.user!; portalAdmin(u);
      const r = await o.db.get('SELECT id, customer_id FROM leads WHERE id = ?', req.params.id); if (!r) throw Object.assign(new Error('Not found'), { status: 404 });
      if (!r.customer_id) throw bad('Link this lead to a customer first');
      const on = req.body?.shared === true;
      await o.db.run('UPDATE leads SET portal_customer_id = ?, portal_shared_by = ?, portal_shared_at = ? WHERE id = ?', on ? r.customer_id : null, on ? u.id : null, on ? new Date().toISOString() : null, r.id);
      await portal.audit(staffActor(u), on ? 'LEAD_SHARED' : 'LEAD_UNSHARED', r.customer_id, { leadId: r.id });
      await liveData({ type: 'lead', id: r.id, leadId: r.id, at: Date.now() });
      return { data: { leadId: r.id, customerId: r.customer_id, shared: on } };
    });
    api.post<{ Params: { id: string }; Body: { phone?: string; name?: string; email?: string } }>('/api/customers/:id/portal-login', async (req, reply) => {
      const u = req.user!; portalAdmin(u); const c = await custOf(req.params.id), b = req.body ?? {};
      const phone = String(b.phone ?? c.phone ?? '').trim(); if (!phoneKey(phone)) throw bad('A mobile number is required for a portal login');
      const pw = tempPassword();
      const login = await portal.create(c.id, { name: String(b.name ?? c.name), phone, email: b.email ?? c.email }, pw, u.id).catch(portalErr);
      await portal.audit(staffActor(u), 'LOGIN_ISSUED', c.id, {});
      return reply.code(201).send({ data: { login: loginView(login), tempPassword: pw } });
    });
    api.post<{ Params: { id: string } }>('/api/customers/:id/portal-login/reset', async (req) => {
      const u = req.user!; portalAdmin(u); const c = await custOf(req.params.id);
      const l = await portal.byCustomer(c.id); if (!l) throw Object.assign(new Error('This customer has no portal login'), { status: 404 });
      const pw = tempPassword(); const nl = await portal.setPassword(l.id, pw, true);
      await portal.audit(staffActor(u), 'PASSWORD_RESET', c.id, {});
      return { data: { login: loginView(nl), tempPassword: pw } };
    });
    api.post<{ Params: { id: string }; Body: { active?: boolean } }>('/api/customers/:id/portal-login/active', async (req) => {
      const u = req.user!; portalAdmin(u); const c = await custOf(req.params.id);
      const l = await portal.byCustomer(c.id); if (!l) throw Object.assign(new Error('This customer has no portal login'), { status: 404 });
      if (typeof req.body?.active !== 'boolean') throw bad('active must be true or false');
      const nl = await portal.setActive(l.id, req.body.active);
      await portal.audit(staffActor(u), req.body.active ? 'LOGIN_ENABLED' : 'LOGIN_DISABLED', c.id, {});
      return { data: { login: loginView(nl) } };
    });

    // ---- Customer realm (/api/portal/*): every read is scoped to the signed-in customer's own records ----
    const me2 = async (c: CustomerUser) => { const cust = await customers.get(c.customerId);
      return { name: c.name, phone: c.phone, email: c.email, mustChangePassword: c.mustChangePassword, company: cust?.company ?? null, city: cust?.city ?? null }; };
    api.get('/api/portal/me', async (req) => ({ data: await me2(req.customer!) }));
    // Server-side sign-out: revokes every portal session of this login (token version bump) and drops its push devices.
    api.post('/api/portal/me/logout', async (req) => {
      const c = req.customer!; await portal.revokeSessions(c.id);
      await portal.audit({ id: c.id, kind: 'CUSTOMER' }, 'LOGGED_OUT', c.customerId, {});
      return { ok: true };
    });
    api.post<{ Body: { currentPassword?: string; newPassword?: string } }>('/api/portal/me/password', async (req, reply) => {
      const c = req.customer!, cur = String(req.body?.currentPassword ?? ''), nw = String(req.body?.newPassword ?? '');
      // Current-password guesses with a stolen session: 5 failures per login per 15 min → 429 (cleared on success).
      const pwKey = `se:ppw:${c.id}`;
      if (Number((await o.bus.get(pwKey)) ?? 0) >= 5) return reply.code(429).send({ error: 'Too many attempts, try again in a few minutes' });
      if (!(await portal.checkPassword(c.id, cur))) { await o.bus.incr(pwKey, 900); return reply.code(400).send({ error: 'Current password is wrong' }); }
      if (nw.length < PORTAL_MIN_PASSWORD) return reply.code(400).send({ error: `Use at least ${PORTAL_MIN_PASSWORD} characters` });
      if (nw === cur) return reply.code(400).send({ error: 'Choose a new password' });
      await o.bus.del(pwKey);
      const nc = (await portal.setPassword(c.id, nw, false))!;
      await portal.audit({ id: c.id, kind: 'CUSTOMER' }, 'PASSWORD_CHANGED', c.customerId, {});
      return { token: portal.sign(nc, c.session ?? 'web'), data: await me2(nc) };
    });
    const notFound = () => Object.assign(new Error('Not found'), { status: 404 });
    // Ownership: explicitly granted to this customer (portal submission or verified staff share) AND still linked to them. Never from contact matches.
    const OWN = 'customer_id = ? AND portal_customer_id = customer_id';
    const ownLeadIds = async (c: CustomerUser) => (await o.db.all<{ id: string }>(`SELECT id FROM leads WHERE ${OWN} ORDER BY created_at DESC, id`, c.customerId)).map((r) => r.id);
    const isOwnLead = async (c: CustomerUser, id: string) => !!(await o.db.get(`SELECT 1 FROM leads WHERE id = ? AND ${OWN}`, String(id), c.customerId));
    const ownLead = async (c: CustomerUser, id: string) => {
      const r = await o.db.get(`SELECT id FROM leads WHERE id = ? AND ${OWN}`, String(id), c.customerId); if (!r) throw notFound();
      const l = await leadDb.get(r.id); if (!l) throw notFound(); return l;
    };
    const PUBLISHED = new Set(['SENT', 'ACCEPTED', 'REJECTED']);
    /** Customer-safe DTO (an allowlist): never supplier, China staff, internal notes, cost prices, SLA or assignment. */
    const portalRequest = async (l: Rec, full: boolean) => {
      const id = String(l.id), a = await assign.get(id), meta = await wf.meta(id);
      const st = await stageOf(l, (a?.ownerOffice as Office) ?? null), cs = customerStage(st.stage, st.lost || !!meta?.closedAt || String(l.status) === 'CLOSED');
      const qs = await quotes.list(id), ref = (l.leadRef as string) ?? null;
      const ords = await orders.byLead(id);
      const sh0 = ords[0] ? await ships.byOrder(ords[0].id) : null;
      const evs = full ? await wf.customerEvents(id) : [];
      const workflow = sourcingFlow({ createdAt: l.createdAt, quotes: qs, orders: ords, shipment: sh0, lost: st.lost, events: evs });
      const base = { id, type: 'SOURCING' as const, reference: ref, product: l.productInterest ?? null, quantity: l.quantity ?? null, unit: l.unit ?? null,
        createdAt: l.createdAt, stage: cs.stage, stageIndex: cs.index, closed: cs.closed, quotesWaiting: qs.filter((q) => q.status === 'SENT' && q.cq).length, workflow };
      if (!full) return base;
      const tp = l.targetPrice as { amountMicros?: number | null; currencyCode?: string } | undefined;
      const quoteRows = [];
      for (const [i, q] of qs.entries()) {
        if (!PUBLISHED.has(q.status) || !q.cq) continue;
        quoteRows.push({ id: q.id, label: `${ref ?? 'Quote'}-Q${i + 1}`, product: q.product, status: q.status, sentAt: q.sentAt, decidedAt: q.decidedAt,
          qty: q.cq.qty ?? null, unitPrice: q.cq.unitPrice ?? null, currency: 'INR', total: cqTotals(q.cq).total, moq: q.moq, leadTime: q.leadTime, validity: q.validity,
          pdfUrl: `/api/portal/quotes/${q.id}/pdf`, canDecide: q.status === 'SENT' });
      }
      const orderRows = [];
      for (const x of await orders.byLead(id)) {
        const sh = await ships.byOrder(x.id);
        orderRows.push({ id: x.id, product: x.product, qty: x.qty, value: x.qty * x.agreedPrice, currency: 'INR', paymentStatus: x.paymentStatus, createdAt: x.createdAt,
          shipment: sh ? { reference: sh.ref, status: sh.status, mode: sh.mode, etd: sh.etd, eta: sh.eta, tracking: sh.tracking, container: sh.container, deliveredAt: sh.deliveredAt } : null });
      }
      const mine = new Set((await o.db.all<{ file_id: string }>('SELECT file_id FROM portal_files WHERE lead_id = ?', id)).map((r) => r.file_id));
      return { ...base, deliveryCity: l.deliveryCity ?? null, message: l.enquiryMessage ?? null,
        targetPrice: tp?.amountMicros != null ? { amount: tp.amountMicros / 1e6, currency: tp.currencyCode || 'INR' } : null,
        files: uploads.list(id).filter((f) => mine.has(f.id)).map((f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size, createdAt: f.createdAt })),
        quotes: quoteRows, orders: orderRows, timeline: evs,
        // Only when the super admin / Marketplace Team switched it on for this request (exactly the chosen fields).
        manufacturer: await mfrShares.customerView(id) };
    };
    api.get('/api/portal/requests', async (req) => {
      const c = req.customer!, out = [];
      for (const id of await ownLeadIds(c)) { const l = await leadDb.get(id); if (l) out.push(await portalRequest(l, false)); }
      return { data: out };
    });
    api.get<{ Params: { id: string } }>('/api/portal/requests/:id', async (req) => ({ data: await portalRequest(await ownLead(req.customer!, req.params.id), true) }));
    api.get<{ Params: { id: string; fid: string } }>('/api/portal/requests/:id/files/:fid', async (req, reply) => {
      const l = await ownLead(req.customer!, req.params.id), id = String(l.id);
      if (!(await o.db.get('SELECT 1 FROM portal_files WHERE lead_id = ? AND file_id = ?', id, req.params.fid))) throw notFound();
      const f = uploads.file(id, req.params.fid); if (!f) throw notFound();
      return reply.header('content-type', f.meta.mime).header('content-disposition', `inline; filename="${f.meta.name.replace(/[^\w.\- ]/g, '_')}"`)
        .header('cache-control', 'private, no-store').header('x-content-type-options', 'nosniff').send(createReadStream(f.path));
    });
    api.post('/api/portal/requests', async (req, reply) => {
      const c = req.customer!;
      const b: Record<string, string> = {}; let files: Staged[] = [];
      if (req.isMultipart()) { const m = await readMultipart(req, MAX_FILES); if (m.err) return reply.code(m.err.status).send({ error: m.err.error, code: m.err.code }); Object.assign(b, m.fields); files = m.files; }
      else Object.assign(b, Object.fromEntries(Object.entries((req.body ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')])));
      const reject = (code: number, body: unknown) => { uploads.discard(files); return reply.code(code).send(body); };
      const str = (k: string, max = 200) => (b[k] ?? '').trim().slice(0, max);
      const dayKey = `se:preq:${c.id}:${new Date().toISOString().slice(0, 10)}`;
      if (Number((await o.bus.get(dayKey)) ?? 0) >= 20) return reject(429, { error: 'Too many requests today, please contact Source Easy' });
      const product = str('product', 1000); if (!product) return reject(400, { error: 'Describe the product you need', code: 'required' });
      const ref = str('referenceUrl', 500); if (ref && !/^https?:\/\/[^\s]+$/i.test(ref)) return reject(400, { error: 'Reference link must start with http:// or https://', code: 'url' });
      const currency = ['USD', 'CNY', 'INR'].includes(str('currency', 3)) ? str('currency', 3) : 'INR';
      const price = Number(str('targetPrice', 20)), qty = Number(str('quantity', 12)), unit = UNITS.includes(str('unit', 12)) ? str('unit', 12) : 'pcs';
      await o.bus.incr(dayKey, 86400);
      const cust = await customers.get(c.customerId); if (!cust) return reject(404, { error: 'Not found' });
      const leadRef = await nextRef(), city = str('deliveryCity', 120) || cust.city || '', msg = str('message', 2000);
      const digits = String(c.phone).replace(/[^\d+]/g, '');
      const lead = await leadDb.create({
        name: `${cust.company || cust.name} — ${product}`.slice(0, 200), clientName: cust.company || cust.name, contactName: c.name, productInterest: product,
        ...(qty > 0 ? { quantity: qty, unit } : {}), ...(price > 0 ? { targetPrice: { amountMicros: Math.round(price * 1e6), currencyCode: currency } } : {}),
        contactPhone: { primaryPhoneNumber: digits }, ...(c.email || cust.email ? { contactEmail: { primaryEmail: c.email || cust.email } } : {}),
        ...(city ? { deliveryCity: city } : {}), ...(ref ? { referenceUrl: { primaryLinkUrl: ref } } : {}), ...(msg ? { enquiryMessage: msg } : {}),
        leadRef, attachmentCount: files.length, sourceChannel: 'PORTAL', status: 'NEW', assignedOffice: 'INDIA', office: 'INDIA',
      });
      const lid = String(lead.id);
      await o.db.run('UPDATE leads SET customer_id = ?, portal_customer_id = ?, portal_user_id = ?, portal_shared_at = now() WHERE id = ?', c.customerId, c.customerId, c.id, lid); // owner from the token only
      if (files.length) {
        const list = uploads.commit(lid, files); await mediaSync(lid, list);
        for (const f of list) await o.db.run('INSERT INTO portal_files (lead_id, file_id) VALUES (?,?) ON CONFLICT DO NOTHING', lid, f.id);
      } else uploads.discard(files);
      await ev(lid, 'CREATED', null, { channel: 'PORTAL', files: files.length });
      await handoff({ ...lead, leadRef, productInterest: product }, null, 'INDIA', null);
      const admins = new Set(queueWatchers('INDIA'));
      const staff = o.users.list().filter((u) => u.active && officeOf(u.role) === 'INDIA' && !admins.has(u.id)).map((u) => u.id);
      if (staff.length) await assign.notify(staff, { leadId: lid, leadRef, product, kind: 'PORTAL_REQUEST', office: 'INDIA', byName: null });
      await liveData({ type: 'lead', id: lid, leadId: lid, created: true, at: Date.now() });
      await portal.audit({ id: c.id, kind: 'CUSTOMER' }, 'REQUEST_CREATED', c.customerId, { leadRef });
      return reply.code(201).send({ data: await portalRequest((await leadDb.get(lid))!, true) });
    });
    api.post('/api/portal/catalog/enquire', async (req, reply) => {
      const c = req.customer!;
      const b = (req.body ?? {}) as Rec;
      const productId = String(b.productId ?? '').trim();
      if (!productId) return reply.code(400).send({ error: 'Choose a product', code: 'product' });
      const product = await new CatalogStore(o.db).get(productId);
      if (!product || product.status !== 'PUBLISHED') return reply.code(404).send({ error: 'Product not found' });
      const cust = await customers.get(c.customerId);
      const qty = Number(b.quantity ?? 0);
      try {
        const out = await createCatalogEnquiry({
          product: { id: product.id, title: product.title, slug: product.slug },
          name: c.name, phone: String(c.phone ?? ''), phoneCode: '+91',
          email: c.email || cust?.email || undefined, company: cust?.company || c.name,
          quantity: qty > 0 ? qty : undefined, unit: String(b.unit ?? 'pcs'),
          message: String(b.message ?? '').slice(0, 2000) || undefined,
          city: String(b.city ?? cust?.city ?? '') || undefined, customerId: c.customerId,
        });
        await o.db.run('UPDATE leads SET customer_id = ?, portal_customer_id = ?, portal_user_id = ?, portal_shared_at = now() WHERE id = ?', c.customerId, c.customerId, c.id, out.leadId);
        await recordEnquiryEvent(o.db, product.id, out.leadId, req, c.customerId);
        await portal.audit({ id: c.id, kind: 'CUSTOMER' }, 'CATALOG_ENQUIRY', c.customerId, { leadRef: out.leadRef, productId: product.id });
        return reply.code(201).send({ data: { leadRef: out.leadRef, leadId: out.leadId } });
      } catch (e) {
        const err = e as { status?: number; appCode?: string; message?: string };
        return reply.code(err.status ?? 400).send({ error: err.message ?? 'Could not send enquiry', code: err.appCode });
      }
    });
    const ownQuote = async (c: CustomerUser, qid: string) => {
      const q = await quotes.get(String(qid)); if (!q) throw notFound();
      await ownLead(c, q.leadId); if (!PUBLISHED.has(q.status) || !q.cq) throw notFound();
      return q;
    };
    registerPortalCatalog(api, catalogDeps);
    registerPortalSupport(api, supportDeps);
    registerPortalPremium(api, premiumDeps, premiumPay, { registration: () => true });
    /** Customer app: silent renewal of a long-lived app session (same kind; revoked sessions fail in portalAuth). */
    api.post('/api/portal/me/renew', async (req) => ({ token: portal.sign(req.customer!, req.customer!.session ?? 'web') }));

    api.post<{ Params: { qid: string } }>('/api/portal/quotes/:qid/accept', async (req) => {
      const c = req.customer!, q = await ownQuote(c, req.params.qid);
      if (q.status !== 'SENT' || !(await quotes.claimSent(q.id, 'ACCEPTED'))) throw bad('This quote was already decided', 409);
      // The claim makes the decision atomic; if validation in applyQuoteStatus fails, hand the quote back to SENT.
      try { await applyQuoteStatus(null, { id: `customer:${c.id}`, name: c.name }, q, { status: 'ACCEPTED' }); } catch (e) { await quotes.unclaim(q.id, 'ACCEPTED'); throw e; }
      await portal.audit({ id: c.id, kind: 'CUSTOMER' }, 'QUOTE_ACCEPTED', c.customerId, { quoteId: q.id });
      await liveData({ type: 'quote', id: q.id, leadId: q.leadId, at: Date.now() });
      return { data: await portalRequest((await leadDb.get(q.leadId))!, true) };
    });
    api.post<{ Params: { qid: string }; Body: { reasonCode?: string; reason?: string } }>('/api/portal/quotes/:qid/reject', async (req) => {
      const c = req.customer!, q = await ownQuote(c, req.params.qid);
      if (q.status !== 'SENT' || !(await quotes.claimSent(q.id, 'REJECTED'))) throw bad('This quote was already decided', 409);
      // The claim makes the decision atomic; if validation in applyQuoteStatus fails, hand the quote back to SENT.
      try { await applyQuoteStatus(null, { id: `customer:${c.id}`, name: c.name }, q, { status: 'REJECTED', reasonCode: String(req.body?.reasonCode ?? 'OTHER'), reason: String(req.body?.reason ?? '').slice(0, 500) }); } catch (e) { await quotes.unclaim(q.id, 'REJECTED'); throw e; }
      await portal.audit({ id: c.id, kind: 'CUSTOMER' }, 'QUOTE_REJECTED', c.customerId, { quoteId: q.id });
      await liveData({ type: 'quote', id: q.id, leadId: q.leadId, at: Date.now() });
      return { data: await portalRequest((await leadDb.get(q.leadId))!, true) };
    });
    // The customer quote PDF through the authenticated portal (no public bearer link is minted for portal users).
    api.get<{ Params: { qid: string } }>('/api/portal/quotes/:qid/pdf', async (req, reply) => {
      const q = await ownQuote(req.customer!, req.params.qid);
      const { pdf, label } = await renderCq(q);
      return reply.header('content-type', 'application/pdf').header('content-disposition', `inline; filename="Quotation-${label}.pdf"`)
        .header('cache-control', 'private, no-store').header('x-content-type-options', 'nosniff').send(pdf);
    });
    api.get('/api/portal/reject-reasons', async () => ({ data: REJECT_REASONS }));
    // Live updates: only "request X changed" for the customer's own requests (ids only; the app refetches through the scoped API).
    // The customer's portal tab / app says "I'm here" every ~30 s; the support desk sees Online / Last seen. Authenticated customer id only.
    api.post('/api/portal/presence/heartbeat', async (req) => {
      const c = req.customer!;
      await customerPresence.beat(c.customerId, c.id);
      return { ok: true, support: await presence.anyOnline() };
    });
    api.get('/api/portal/stream', async (req, reply) => {
      const c = req.customer!;
      reply.hijack(); const res = reply.raw;
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      const send = (e: string, d: unknown) => res.write(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`);
      res.write('retry: 3000\n\n'); send('hello', {});
      const off = onLiveData((d) => { void (async () => {
        if (d.type === 'presence') { send('presence', { online: !!d.online }); return; } // support desk went Online/Offline
        if (d.type === 'cpresence') return; // customer presence is for staff only
        if (d.type === 'chat') return; // staff chat events carry a lead id; they are not request changes (customer chat has its own stream)
        const lid = d.leadId ? String(d.leadId) : null;
        if (lid && (await isOwnLead(c, lid))) send('change', { type: 'request', id: lid });
        const sid = d.shippingRequestId ? String(d.shippingRequestId) : null;
        if (sid && (await isOwnShipping(c, sid))) send('change', { type: 'shipping', id: sid });
        if (d.type === 'customer-notif' && d.customerUserId === c.id) send('notification', { unread: await notifier.unread(c.id), chatUnread: await notifier.chatUnread(c.id) });
      })().catch(() => undefined); });
      const ping = setInterval(() => { void (async () => {
        const now = await portal.byId(c.id);
        if (!now || !now.active || now.tokenVersion !== c.tokenVersion) { try { send('revoked', {}); } catch { /* closed */ } res.end(); close(); return; }
        res.write(': ping\n\n');
      })().catch(() => undefined); }, 25000);
      const close = () => { clearInterval(ping); off(); };
      req.raw.on('close', close); res.on('error', close);
    });


    // ======================= Shipping Requests (SH-YYMM-NNNN) =======================
    // India staff, China staff with orders.production, and super admin handle requests (see, claim, progress).
    // China never sees customer identity, destination contact/address, prices or freight amounts. Freight quotes and
    // priced customer messaging stay India / super admin. Ownership = shipping_requests.customer_id.
    const srErr = (e: unknown): never => { if (e instanceof SrError) throw Object.assign(new Error(e.message), { status: e.status, appCode: e.code }); throw e; };
    const srIndia = (u: User) => { if (!sides(u.role).india) throw new Forbidden('Only the India office or the super admin can do this'); };
    const srHandle = (u: User) => {
      if (sides(u.role).india) return;
      if (sides(u.role).china && can(u, 'orders.production')) return;
      throw new Forbidden('Only India staff, China shipping staff, or the super admin can handle shipping requests');
    };
    /** Read-only: also the Marketplace Team (full view, like the super admin). */
    const srView = (u: User) => { if (fullView(u.role)) return; srHandle(u); };
    const srChinaView = (u: User) => sides(u.role).china && !sides(u.role).superAdmin;
    const srAdmin = (u: User) => !!sides(u.role).admin;
    const srAssigneeOk = (t: User | undefined) => !!t && t.active && (sides(t.role).india || (sides(t.role).china && can(t, 'orders.production')));
    const srOf = async (id: string) => { const r = await srs.get(String(id)); if (!r) throw Object.assign(new Error('Not found'), { status: 404 }); return r; };
    const srActor = (u: User) => ({ kind: 'STAFF' as const, id: u.id, name: u.name });
    /** SLA (lead settings, normal hours): runs while India owes a response (SUBMITTED / UNDER_REVIEW); stops on any India answer or close. */
    const SR_SLA_OPEN = ['SUBMITTED', 'UNDER_REVIEW'];
    const srSlaSync = async (id: string) => {
      const x = await o.db.get('SELECT status, assigned_to, sla_started_at, sla_due_at, sla_breached FROM shipping_requests WHERE id = ? AND deleted_at IS NULL', id); if (!x) return;
      const running = !!x.sla_started_at, owes = SR_SLA_OPEN.includes(x.status);
      if (owes && !running) {
        const mins = (await wf.sla()).normalMinutes, now = Date.now();
        await o.db.run('UPDATE shipping_requests SET sla_started_at = ?, sla_due_at = ?, sla_warned = false, sla_breached = false WHERE id = ? AND sla_started_at IS NULL',
          new Date(now).toISOString(), new Date(now + mins * 60e3).toISOString(), id);
      } else if (!owes && running) {
        const ended = new Date(), breached = !!x.sla_breached || ended.getTime() > new Date(x.sla_due_at).getTime();
        await o.db.run('INSERT INTO shipping_sla_runs (id, request_id, assignee, started_at, due_at, ended_at, breached) VALUES (?,?,?,?,?,?,?)', randomUUID(), id, x.assigned_to ?? null, x.sla_started_at, x.sla_due_at, ended.toISOString(), breached);
        await o.db.run('UPDATE shipping_requests SET sla_started_at = NULL, sla_due_at = NULL, sla_warned = false, sla_breached = false WHERE id = ?', id);
      }
    };
    srSlaTick = async () => {
      const wm = (await wf.sla()).warnMinutes, now = Date.now(); let warn = 0, breach = 0;
      for (const x of await o.db.all('SELECT id, ref, goods, assigned_to, sla_started_at, sla_due_at, sla_warned, sla_breached FROM shipping_requests WHERE sla_due_at IS NOT NULL AND NOT sla_breached AND deleted_at IS NULL')) {
        const due = new Date(x.sla_due_at).getTime(), start = new Date(x.sla_started_at).getTime();
        const kind = now >= due ? 'SHIP_SLA_BREACH' : !x.sla_warned && now >= warnAt(start, due, wm) ? 'SHIP_SLA_WARN' : null; if (!kind) continue;
        const n = await o.db.run(kind === 'SHIP_SLA_BREACH' ? 'UPDATE shipping_requests SET sla_breached = true, sla_warned = true WHERE id = ? AND NOT sla_breached' : 'UPDATE shipping_requests SET sla_warned = true WHERE id = ? AND NOT sla_warned', x.id);
        if (!n) continue;
        const owner = x.assigned_to && o.users.byId(x.assigned_to)?.active ? [x.assigned_to as string] : [];
        const sa = o.users.list().filter((u) => u.active && u.role === 'SUPER_ADMIN').map((u) => u.id);
        const chinaWatch = o.users.list().filter((u) => u.active && sides(u.role).china && !sides(u.role).superAdmin && can(u, 'orders.production')).map((u) => u.id);
        const recips = kind === 'SHIP_SLA_WARN' ? [...new Set([...(owner.length ? owner : [...queueWatchers('INDIA'), ...chinaWatch]), ...sa])] : [...new Set([...queueWatchers('INDIA'), ...chinaWatch, ...owner])];
        if (kind === 'SHIP_SLA_BREACH') { await srs.log(x.id, 'SR_SLA_BREACH', { kind: 'SYSTEM', id: null, name: null }, { dueAt: new Date(due).toISOString() }); breach++; } else warn++;
        const indiaRecips = recips.filter((id) => { const u = o.users.byId(id); return u && (sides(u.role).india || u.role === 'SUPER_ADMIN'); });
        const chinaRecips = recips.filter((id) => { const u = o.users.byId(id); return u && sides(u.role).china && u.role !== 'SUPER_ADMIN'; });
        if (indiaRecips.length) await assign.notify(indiaRecips, { leadId: x.id, leadRef: x.ref, product: x.goods ?? null, kind, office: 'INDIA', byName: null });
        if (chinaRecips.length) await assign.notify(chinaRecips, { leadId: x.id, leadRef: x.ref, product: x.goods ?? null, kind, office: 'CHINA', byName: null });
      }
      return { warn, breach };
    };
    const srSla = async (id: string) => { const x = await o.db.get('SELECT sla_started_at, sla_due_at, sla_warned, sla_breached FROM shipping_requests WHERE id = ?', id);
      return x?.sla_due_at ? { startedAt: new Date(x.sla_started_at).toISOString(), dueAt: new Date(x.sla_due_at).toISOString(), warned: !!x.sla_warned, breached: !!x.sla_breached || Date.now() > new Date(x.sla_due_at).getTime() } : null; };
    const srLive = async (r: ShippingRequest) => { await srSlaSync(r.id); return liveData({ type: 'shipping', id: r.id, shippingRequestId: r.id, at: Date.now() }); };
    afterPublicShipping = async (r) => {
      await srs.log(r.id, 'SR_CREATED', { kind: 'CUSTOMER', id: null, name: 'Marketplace quote' }, { by: 'CATALOG' });
      await srNotify(r, 'SHIP_REQUEST', null);
      await srLive(r);
    };
    const srIndiaPeople = () => o.users.list().filter((x) => x.active && sides(x.role).india).map((x) => x.id);
    const srChinaPeople = () => o.users.list().filter((x) => x.active && sides(x.role).china && !sides(x.role).superAdmin && can(x, 'orders.production')).map((x) => x.id);
    const srNotify = async (r: ShippingRequest, kind: 'SHIP_REQUEST' | 'SHIP_REQUEST_UPDATE', byName: string | null, detail?: string) => {
      const watch = [...new Set([...queueWatchers('INDIA'), ...srChinaPeople()])];
      const to = r.assignedTo && kind === 'SHIP_REQUEST_UPDATE' ? [r.assignedTo, ...watch] : [...srIndiaPeople(), ...srChinaPeople()];
      const ids = [...new Set(to)];
      const india = ids.filter((id) => { const u = o.users.byId(id); return u && (sides(u.role).india || u.role === 'SUPER_ADMIN'); });
      const china = ids.filter((id) => { const u = o.users.byId(id); return u && sides(u.role).china && u.role !== 'SUPER_ADMIN'; });
      // Goods / SH ref only — never customer identity. China recipients are tagged CHINA so their clients stay in the China realm.
      if (india.length) await assign.notify(india, { leadId: r.id, leadRef: r.ref, product: r.goods.slice(0, 120), kind, office: 'INDIA', byName, detail: detail ?? null });
      if (china.length) await assign.notify(china, { leadId: r.id, leadRef: r.ref, product: r.goods.slice(0, 120), kind, office: 'CHINA', byName: null, detail: detail ?? null });
    };
    /** Tracking of a SOURCED request comes from its order's Shipment (single source of truth). */
    const srTracking = async (r: ShippingRequest) => {
      if (r.kind === 'SOURCED' && r.orderId) { const sh = await ships.byOrder(r.orderId);
        return sh ? { stage: sh.status, carrier: sh.carrier, tracking: sh.tracking, container: sh.container, etd: sh.etd, eta: sh.eta, deliveredAt: sh.deliveredAt, shipmentRef: sh.ref } : null; }
      return SR_STAGES.includes(r.status as never) ? { stage: r.status, carrier: r.carrier, tracking: r.tracking, container: r.container, etd: r.etd, eta: r.eta, deliveredAt: r.deliveredAt, shipmentRef: null } : null;
    };
    const srFiles = async (r: ShippingRequest, only?: Set<string>) => {
      const kinds = await srs.fileKinds(r.id);
      return uploads.list(srKey(r.id)).filter((f) => !only || only.has(f.id)).map((f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size, createdAt: f.createdAt, kind: kinds.get(f.id) ?? f.kind ?? null }));
    };
    const srLeadRef = async (id: string | null) => (id ? (((await leadDb.get(id)) as Rec | null)?.leadRef as string) ?? null : null);

    /** China Drop & Ship fields. china=true: allowlist for the China office (no destination, no customer note is added here; notes are handled by the caller). */
    const dropShipStaff = (r: ShippingRequest, china: boolean) => (!isDropShip(r) ? { serviceType: r.serviceType ?? 'STANDARD' } : {
      serviceType: DROP_SHIP, sourcePlatform: r.sourcePlatform, chinaTrackingNumber: r.chinaTrackingNumber, chinaCourier: r.chinaCourier, orderReference: r.orderReference,
      warehouseMarkingCode: r.warehouseMarkingCode, modePreference: r.modePreference, warehouseReceivedAt: r.warehouseReceivedAt, actualWeightKg: r.actualWeightKg,
      actualDimensionsCm: r.actualDimensionsCm, warehouseNotes: r.warehouseNotes, ...(china ? { destCity: null } : {}) });
    const dropShipChinaFiles = async (r: ShippingRequest) => (await srFiles(r, await srs.customerFileIds(r.id)));
    /** Staff DTO: India / super admin see the full record; China gets a strict allowlist (no customer identity, dest contact/address, prices or files). */
    const srStaff = async (u: User, r: ShippingRequest, full: boolean) => {
      const names = userNames(), hide = srChinaView(u);
      const progress = await srTracking(r);
      const base = hide
        ? { id: r.id, ref: r.ref, kind: r.kind, status: r.status, goods: r.goods, quantity: r.quantity, unit: r.unit, packages: r.packages, weightKg: r.weightKg, cbm: r.cbm,
            shipperName: r.shipperName, shipperPhone: r.shipperPhone, pickupAddress: r.pickupAddress, pickupCity: r.pickupCity, readyDate: r.readyDate,
            mode: r.mode, incoterm: r.incoterm, destCity: r.destCity, carrier: progress?.carrier ?? r.carrier, tracking: progress?.tracking ?? r.tracking,
            container: progress?.container ?? r.container, etd: progress?.etd ?? r.etd, eta: progress?.eta ?? r.eta, deliveredAt: progress?.deliveredAt ?? r.deliveredAt,
            createdAt: r.createdAt, updatedAt: r.updatedAt, assignedTo: r.assignedTo, assignedToName: (r.assignedTo && names.get(r.assignedTo)) || null,
            leadRef: await srLeadRef(r.leadId), progress, sla: await srSla(r.id), customer: null, canEdit: true, canPrice: false, canMessage: false,
            // China Drop & Ship: parcel identity only (marking code, platform, China tracking). Never the Indian destination or customer notes.
            ...dropShipStaff(r, true) }
        : await (async () => { const c = await customers.get(r.customerId);
            return { ...r, customer: c ? { id: c.id, name: c.name, company: c.company, phone: c.phone } : null, assignedToName: (r.assignedTo && names.get(r.assignedTo)) || null,
              leadRef: await srLeadRef(r.leadId), progress, sla: await srSla(r.id), ...dropShipStaff(r, false), ...(u.role === 'MARKETPLACE_TEAM' ? { canEdit: false, canPrice: false, canMessage: false, readOnly: true } : { canEdit: true, canPrice: true, canMessage: true }) }; })();
      if (!full) return base;
      if (hide) {
        const events = (await srs.events(r.id)).map((e: any) => ({ at: e.at, kind: e.kind, by: e.actor_kind === 'CUSTOMER' ? 'Customer' : e.actor_name, data: { status: e.data?.status ?? undefined }, customerVisible: false, customerText: null }));
        // China Drop & Ship: China receives the parcels, so it sees the customer's parcel photos/screenshots (customer uploads only).
        return { ...base, freightQuotes: [], files: isDropShip(r) ? await dropShipChinaFiles(r) : [], events };
      }
      const fqs = (await srs.quotes(r.id)).map((q) => ({ ...q, label: `${r.ref}-F${q.n}`, internalCost: can(u, 'prices.inr') ? q.internalCost : null, createdByName: (q.createdBy && names.get(q.createdBy)) || null }));
      const shared = await srs.customerFileIds(r.id);
      return { ...base, freightQuotes: fqs, files: (await srFiles(r)).map((f) => ({ ...f, customerVisible: shared.has(f.id) })),
        events: (await srs.events(r.id)).map((e: any) => ({ at: e.at, kind: e.kind, by: e.actor_kind === 'CUSTOMER' ? 'Customer' : e.actor_name, data: e.data, customerVisible: e.customer_visible, customerText: e.customer_text })) };
    };

    const dropShipCustomer = async (r: ShippingRequest) => {
      const w = await readWarehouse(o.db), configured = warehouseConfigured(w);
      return { sourcePlatform: r.sourcePlatform, chinaTrackingNumber: r.chinaTrackingNumber, chinaCourier: r.chinaCourier, orderReference: r.orderReference,
        markingCode: r.warehouseMarkingCode ?? await markingCodeFor(o.db, r.customerId), modePreference: r.modePreference,
        warehouseReceivedAt: r.warehouseReceivedAt, received: !!r.warehouseReceivedAt, actualWeightKg: r.actualWeightKg, actualDimensionsCm: r.actualDimensionsCm,
        warehouseConfigured: configured, warehouse: configured ? w : null,
        canUpdateTracking: !['REJECTED', 'CANCELLED', 'DELIVERED'].includes(r.status) };
    };
    /** Customer DTO: an allowlist. Never internal note, internal cost, assignee, reject reason, staff names or other customers. */
    const srCustomer = async (r: ShippingRequest, full: boolean) => {
      const tracking = await srTracking(r);
      const fqs = await srs.quotes(r.id);
      const evs = full ? await srs.customerEvents(r.id) : [];
      const workflow = freightFlow({ createdAt: r.createdAt, status: r.status, quotes: fqs, tracking, events: evs });
      const base = { id: r.id, type: 'SHIPPING' as const, reference: r.ref, kind: r.kind, serviceType: r.serviceType ?? 'STANDARD', status: r.status, goods: r.goods, quantity: r.quantity, unit: r.unit,
        destCity: r.destCity, createdAt: r.createdAt, leadReference: await srLeadRef(r.leadId), quoteWaiting: fqs.some((q) => q.status === 'SENT'), tracking,
        canCancel: SR_OPEN.includes(r.status as never), canReply: r.status === 'NEEDS_INFO', workflow };
      if (!full) return base;
      return { ...base, packages: r.packages, weightKg: r.weightKg, cbm: r.cbm, shipperName: r.shipperName, shipperPhone: r.shipperPhone, pickupAddress: r.pickupAddress, pickupCity: r.pickupCity,
        destAddress: r.destAddress, destPincode: r.destPincode, mode: r.mode, incoterm: r.incoterm, readyDate: r.readyDate, customerNote: r.customerNote,
        question: r.status === 'NEEDS_INFO' ? r.question : null,
        ...(isDropShip(r) ? { dropShip: await dropShipCustomer(r) } : {}),
        freightQuotes: fqs.map((q) => ({ id: q.id, label: `${r.ref}-F${q.n}`, version: q.customerRev, amount: q.amount, currency: q.currency, mode: q.mode, incoterm: q.incoterm,
          transit: q.transit, validUntil: q.validUntil, note: q.customerNote, status: q.status, createdAt: q.createdAt, decidedAt: q.decidedAt, canDecide: q.status === 'SENT' && r.status === 'QUOTED' })),
        files: await srFiles(r, await srs.customerFileIds(r.id)), timeline: evs };
    };
    const readSrBody = async (req: FastifyRequest, reply: any): Promise<{ b: Record<string, string>; files: Staged[] } | null> => {
      const b: Record<string, string> = {}; let files: Staged[] = [];
      if (req.isMultipart()) { const m = await readMultipart(req, MAX_FILES); if (m.err) { reply.code(m.err.status).send({ error: m.err.error, code: m.err.code }); return null; } Object.assign(b, m.fields); files = m.files; }
      else Object.assign(b, Object.fromEntries(Object.entries((req.body ?? {}) as Record<string, unknown>).map(([k, v]) => [k, v == null ? '' : String(v)])));
      return { b, files };
    };
    const commitSrFiles = async (r: ShippingRequest, files: Staged[], kind: 'CUSTOMER' | 'STAFF', by: string | null) => {
      if (!files.length) return 0;
      const list = uploads.commit(srKey(r.id), files, by); await srs.addFiles(r.id, list.slice(-files.length).map((f) => f.id), kind); return files.length;
    };
    /** SOURCED: the order must belong to a lead that is portal-owned by this customer (customer) / linked to this customer (staff). */
    const sourcedOrder = async (customerId: string, orderId: string, viaPortal: boolean) => {
      const ord = await orders.get(String(orderId)); if (!ord) throw Object.assign(new Error('Unknown order'), { status: 404 });
      const ok = await o.db.get(`SELECT 1 FROM leads WHERE id = ? AND customer_id = ?${viaPortal ? ' AND portal_customer_id = customer_id' : ''}`, ord.leadId, customerId);
      if (!ok) throw Object.assign(new Error('Unknown order'), { status: 404 });
      if (ord.closedAt) throw bad('This order is already delivered and closed', 409);
      if (await srs.activeForOrder(ord.id)) throw Object.assign(new Error('This order already has a shipping request'), { status: 409, appCode: 'exists' });
      return ord;
    };

    // ---- Staff (India, China shipping, super admin) ----
    api.get<{ Querystring: { status?: string; customerId?: string } }>('/api/shipping-requests', async (req) => {
      const u = req.user!; srView(u);
      const list = await srs.list({ status: req.query?.status ? String(req.query.status) : undefined, customerId: srChinaView(u) ? undefined : (req.query?.customerId ? String(req.query.customerId) : undefined) });
      return { data: await Promise.all(list.map((r) => srStaff(u, r, false))) };
    });
    api.get<{ Params: { id: string } }>('/api/shipping-requests/:id', async (req) => { const u = req.user!; srView(u); return { data: await srStaff(u, await srOf(req.params.id), true) }; });
    /** Staff raise one on behalf of a customer they name explicitly. */
    api.post('/api/shipping-requests', async (req, reply) => {
      const u = req.user!; srIndia(u);
      const m = await readSrBody(req, reply); if (!m) return; const { b, files } = m;
      try {
        const c = await customers.get(String(b.customerId ?? '')); if (!c) throw bad('Choose the customer');
        const kind = String(b.kind ?? 'FREIGHT_ONLY').toUpperCase();
        const ord = kind === 'SOURCED' ? await sourcedOrder(c.id, String(b.orderId ?? ''), false) : null;
        const fields = cleanFields({ ...b, ...(ord && !b.goods ? { goods: ord.product } : {}), ...(ord && !b.quantity ? { quantity: ord.qty } : {}) }, [...CUSTOMER_FIELDS, 'internalNote']);
        const r = await srs.create({ kind, customerId: c.id, createdByKind: 'STAFF', createdBy: u.id, leadId: ord?.leadId ?? null, orderId: ord?.id ?? null, fields }).catch(srErr);
        await commitSrFiles(r, files, 'STAFF', u.id);
        await srs.log(r.id, 'SR_CREATED', srActor(u), { by: 'STAFF' });
        await srNotify(r, 'SHIP_REQUEST', u.name); await srLive(r);
        return reply.code(201).send({ data: await srStaff(u, r, true) });
      } catch (e) { uploads.discard(files); throw e; }
    });
    const SR_CHINA_EDIT = ['goods', 'quantity', 'unit', 'packages', 'weightKg', 'cbm', 'shipperName', 'shipperPhone', 'pickupAddress', 'pickupCity', 'readyDate', 'mode', 'incoterm', 'destCity', 'carrier', 'tracking', 'container', 'etd', 'eta', 'deliveredAt'];
    api.patch<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/shipping-requests/:id', async (req) => {
      const u = req.user!; srHandle(u); const r = await srOf(req.params.id);
      if (['REJECTED', 'CANCELLED', 'DELIVERED'].includes(r.status)) throw bad('This request is closed', 409);
      const allowed = srChinaView(u) ? SR_CHINA_EDIT : [...CUSTOMER_FIELDS, 'internalNote'];
      const f = (() => { try { return cleanFields(req.body ?? {}, allowed); } catch (e) { return srErr(e); } })();
      if ('goods' in f && !f.goods) throw bad('Describe the goods to ship');
      const nr = (await srs.edit(r.id, f))!; await srs.log(r.id, 'SR_EDITED', srActor(u), { fields: Object.keys(f) }); await srLive(nr);
      return { data: await srStaff(u, nr, true) };
    });
    api.post<{ Params: { id: string }; Body: { userId?: string | null } }>('/api/shipping-requests/:id/assign', async (req) => {
      const u = req.user!; srHandle(u); const r = await srOf(req.params.id);
      const to = req.body?.userId === undefined ? u.id : req.body.userId ? String(req.body.userId) : null;
      if (to !== u.id && !srAdmin(u)) throw new Forbidden('Only an admin can assign to someone else');
      if (to) { const t = o.users.list().find((x) => x.id === to); if (!srAssigneeOk(t)) throw bad('Assign to an active India or China shipping user'); }
      let nr = (await srs.assign(r.id, to))!;
      if (to && nr.status === 'SUBMITTED') { nr = await srs.setStatus(r.id, ['SUBMITTED'], 'UNDER_REVIEW').catch(srErr); await srs.log(r.id, 'SR_REVIEW', srActor(u)); }
      await srs.log(r.id, 'SR_ASSIGNED', srActor(u), { to });
      if (to && to !== u.id) {
        const tu = o.users.byId(to)!;
        await assign.notify([to], { leadId: r.id, leadRef: r.ref, product: r.goods.slice(0, 120), kind: 'SHIP_REQUEST_UPDATE', office: sides(tu.role).china && !sides(tu.role).superAdmin ? 'CHINA' : 'INDIA', byName: u.name, detail: 'Assigned to you' });
      }
      await srLive(nr); return { data: await srStaff(u, nr, true) };
    });
    /** "More info needed": the question is written FOR the customer (it is shown to them verbatim). */
    api.post<{ Params: { id: string }; Body: { question?: string } }>('/api/shipping-requests/:id/needs-info', async (req) => {
      const u = req.user!; srIndia(u); const r = await srOf(req.params.id);
      const q = String(req.body?.question ?? '').trim().slice(0, 1000); if (!q) throw bad('Write the question for the customer');
      const nr = await srs.setStatus(r.id, ['SUBMITTED', 'UNDER_REVIEW', 'QUOTED'], 'NEEDS_INFO', { question: q }).catch(srErr);
      if (r.status === 'QUOTED') await o.db.run("UPDATE freight_quotes SET status = 'WITHDRAWN', decided_at = now() WHERE request_id = ? AND status = 'SENT'", r.id);
      await srs.log(r.id, 'SR_NEEDS_INFO', srActor(u), {}, o.db, `More information needed: ${q}`);
      await notifyCustomer(r.customerId, 'NEEDS_INFO', { reference: r.ref }, `${r.id}:NEEDS_INFO:${Date.now()}`, { kind: 'shipping', id: r.id });
      await srLive(nr); return { data: await srStaff(u, nr, true) };
    });
    api.post<{ Params: { id: string }; Body: { reason?: string } }>('/api/shipping-requests/:id/reject', async (req) => {
      const u = req.user!; srIndia(u); const r = await srOf(req.params.id);
      const why = String(req.body?.reason ?? '').trim().slice(0, 500); if (!why) throw bad('A reason is required');
      const nr = await srs.setStatus(r.id, SR_OPEN, 'REJECTED', { rejectReason: why }).catch(srErr);
      await o.db.run("UPDATE freight_quotes SET status = 'WITHDRAWN', decided_at = now() WHERE request_id = ? AND status = 'SENT'", r.id);
      await srs.log(r.id, 'SR_REJECTED', srActor(u), { reason: why }); await srLive(nr);
      return { data: await srStaff(u, nr, true) };
    });
    api.post<{ Params: { id: string } }>('/api/shipping-requests/:id/cancel', async (req) => {
      const u = req.user!; srIndia(u); const r = await srOf(req.params.id);
      const nr = await srs.setStatus(r.id, [...SR_OPEN, 'ACCEPTED'], 'CANCELLED').catch(srErr);
      await o.db.run("UPDATE freight_quotes SET status = 'WITHDRAWN', decided_at = now() WHERE request_id = ? AND status = 'SENT'", r.id);
      await srs.log(r.id, 'SR_CANCELLED', srActor(u)); await srLive(nr); return { data: await srStaff(u, nr, true) };
    });
    /** SOURCED: India accepts (freight is in the order's customer quote). FREIGHT_ONLY is accepted only by the customer accepting a freight quote. */
    api.post<{ Params: { id: string } }>('/api/shipping-requests/:id/accept', async (req) => {
      const u = req.user!; srIndia(u); const r = await srOf(req.params.id);
      if (r.kind !== 'SOURCED') throw Object.assign(new Error('A freight-only request is accepted when the customer accepts a freight quote'), { status: 409, appCode: 'freight_quote_required' });
      const nr = await srs.setStatus(r.id, ['SUBMITTED', 'UNDER_REVIEW'], 'ACCEPTED').catch(srErr);
      await srs.log(r.id, 'SR_ACCEPTED', srActor(u)); await srLive(nr); await srChinaReady(nr, u.name); return { data: await srStaff(u, nr, true) };
    });
    api.post<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/shipping-requests/:id/freight-quotes', async (req, reply) => {
      const u = req.user!; srIndia(u); need(u, 'quotes.customer'); const r = await srOf(req.params.id);
      if (r.kind !== 'FREIGHT_ONLY') throw bad('Freight quotes are for freight-only requests; a sourced shipment is priced in its customer quote', 409);
      const fq = await o.db.tx(async (t) => {
        const q = await srs.addQuote(r.id, req.body ?? {}, u.id, t);
        await srs.setStatus(r.id, ['SUBMITTED', 'UNDER_REVIEW', 'QUOTED'], 'QUOTED', {}, t);
        return q;
      }).catch(srErr);
      await srs.log(r.id, 'FQ_SENT', srActor(u), { n: fq.n, quoteId: fq.id });
      await notifyCustomer(r.customerId, 'FREIGHT_QUOTE_READY', { reference: r.ref, label: `${r.ref}-F${fq.n}` }, `${r.id}:FQ:${fq.n}`, { kind: 'shipping', id: r.id }); const nr = (await srs.get(r.id))!; await srLive(nr);
      return reply.code(201).send({ data: await srStaff(u, nr, true) });
    });
    // ---- Super admin only: soft delete a whole shipping request (history, quotes, files, linked lead/order untouched). ----
    // Only before acceptance (or after it was rejected/cancelled). Accepted/booked/moving requests are refused with the reason.
    api.delete<{ Params: { id: string }; Body: { reason?: unknown; confirm?: unknown; ref?: unknown } }>('/api/shipping-requests/:id', async (req) => {
      const u = req.user!; if (u.role !== 'SUPER_ADMIN') throw new Forbidden('Only the super admin can delete a shipping request');
      const r = await srOf(req.params.id), b = req.body ?? {};
      if (b.confirm !== true || String(b.ref ?? '') !== r.ref) throw Object.assign(new Error(`Please confirm by giving the request reference ${r.ref}`), { status: 400, appCode: 'confirm' });
      const reason = String(b.reason ?? '').trim().slice(0, 500); if (reason.length < 3) throw bad('A reason is required');
      const why = (st: string) => st === 'ACCEPTED' ? 'The customer accepted a freight quote: revert that acceptance first, or cancel the request'
        : (SR_STAGES as readonly string[]).includes(st) ? `This shipment is ${st.replace(/_/g, ' ').toLowerCase()}; shipments that are booked or moving are never deleted` : 'This request cannot be deleted in its current state';
      if (!ShippingStore.DELETABLE.includes(r.status)) throw Object.assign(new Error(why(r.status)), { status: 409, appCode: 'blocked' });
      if (!(await srs.softDelete(r.id, u.id, reason))) {
        const now = await o.db.get('SELECT status, deleted_at FROM shipping_requests WHERE id = ?', r.id);
        throw Object.assign(new Error(now?.deleted_at ? 'Already deleted' : why(now?.status)), { status: 409, appCode: now?.deleted_at ? 'deleted' : 'blocked' });
      }
      await srs.log(r.id, 'SR_DELETED', srActor(u), { reason, status: r.status }, undefined, null); // staff-only history line
      await liveData({ type: 'shipping', id: r.id, shippingRequestId: r.id, at: Date.now() });
      return { data: { id: r.id, ref: r.ref, deleted: true } };
    });
    // ---- Super admin only: edit / delete / revert a freight (shipping) quote. Role check, never a grantable permission. ----
    // Booking safety: once China/India moved the request past ACCEPTED (booked, in transit…), the accepted quote is locked —
    // nothing here cancels a shipment or rolls stages back. Every action needs a reason (+ confirm for delete/revert), is atomic
    // with the request status, snapshots the previous revision, and logs a fixed customer-safe timeline line (never the reason).
    const fqAdmin = async (req: FastifyRequest<{ Params: { id: string; qid: string }; Body: Record<string, unknown> }>, destructive: boolean) => {
      const u = req.user!; if (u.role !== 'SUPER_ADMIN') throw new Forbidden('Only the super admin can change a freight quote');
      const r = await srOf(req.params.id), q = await srs.quote(req.params.qid), b = req.body ?? {};
      if (!q || q.requestId !== r.id) throw Object.assign(new Error('Not found'), { status: 404 });
      const reason = String(b.reason ?? '').trim().slice(0, 500); if (reason.length < 3) throw bad('A reason is required');
      if (destructive && b.confirm !== true) throw Object.assign(new Error('Please confirm this action'), { status: 400, appCode: 'confirm' });
      return { u, r, q, b, reason };
    };
    const BOOKED = new Set<string>(SR_STAGES);
    api.patch<{ Params: { id: string; qid: string }; Body: Record<string, unknown> }>('/api/shipping-requests/:id/freight-quotes/:qid', async (req) => {
      const { u, r, q, b, reason } = await fqAdmin(req, false);
      if (q.status === 'ACCEPTED') throw Object.assign(new Error('Revert the acceptance before editing this quote'), { status: 409, appCode: 'accepted' });
      if (q.status !== 'SENT') throw Object.assign(new Error('Only an outstanding (sent) quote can be edited; send a new quote instead'), { status: 409, appCode: 'state' });
      const patch = Object.fromEntries(Object.entries(b).filter(([k]) => ['amount', 'mode', 'incoterm', 'transit', 'validUntil', 'customerNote', 'internalCost'].includes(k)));
      const res = await o.db.tx((t) => srs.editQuote(q.id, patch, reason, u.id, t)).catch(srErr);
      const customerFacing = res.quote.customerRev !== q.customerRev;
      await srs.log(r.id, 'FQ_REVISED', srActor(u), { n: q.n, quoteId: q.id, revision: res.quote.revision, fields: res.fields, reason }, undefined, customerFacing ? undefined : null);
      const nr = (await srs.get(r.id))!; await srLive(nr); return { data: await srStaff(u, nr, true) };
    });
    api.post<{ Params: { id: string; qid: string }; Body: Record<string, unknown> }>('/api/shipping-requests/:id/freight-quotes/:qid/revert', async (req) => {
      const { u, r, q, reason } = await fqAdmin(req, true);
      if (q.status !== 'ACCEPTED') throw Object.assign(new Error('Only an accepted quote can be reverted'), { status: 409, appCode: 'state' });
      if (BOOKED.has(r.status)) throw Object.assign(new Error(`This request is already ${r.status.replace(/_/g, ' ').toLowerCase()}; booked shipments are not rolled back, so the accepted quote stays locked`), { status: 409, appCode: 'booked' });
      await o.db.tx(async (t) => { await srs.revertQuote(q.id, reason, u.id, t); await srs.setStatus(r.id, ['ACCEPTED'], 'QUOTED', {}, t); }).catch(srErr);
      await srs.log(r.id, 'FQ_REVERTED', srActor(u), { n: q.n, quoteId: q.id, reason });
      const nr = (await srs.get(r.id))!;
      await srNotify(nr, 'SHIP_REQUEST_UPDATE', u.name, `Freight quote ${r.ref}-F${q.n} acceptance reverted by super admin`); await srLive(nr);
      return { data: await srStaff(u, nr, true) };
    });
    api.delete<{ Params: { id: string; qid: string }; Body: Record<string, unknown> }>('/api/shipping-requests/:id/freight-quotes/:qid', async (req) => {
      const { u, r, q, reason } = await fqAdmin(req, true);
      if (q.status === 'ACCEPTED') throw Object.assign(new Error(BOOKED.has(r.status) ? 'This quote was accepted and the shipment is booked; it cannot be deleted' : 'Revert the acceptance before deleting this quote'), { status: 409, appCode: BOOKED.has(r.status) ? 'booked' : 'accepted' });
      await o.db.tx(async (t) => {
        await srs.deleteQuote(q.id, reason, u.id, t);
        // The outstanding quote is gone: the request goes back to India's review (customer can no longer decide on it).
        if (q.status === 'SENT' && r.status === 'QUOTED' && !(await t.get("SELECT 1 FROM freight_quotes WHERE request_id = ? AND status = 'SENT' AND deleted_at IS NULL", r.id)))
          await srs.setStatus(r.id, ['QUOTED'], 'UNDER_REVIEW', {}, t);
      }).catch(srErr);
      await srs.log(r.id, 'FQ_DELETED', srActor(u), { n: q.n, quoteId: q.id, status: q.status, reason }, undefined, q.status === 'SENT' ? undefined : null);
      const nr = (await srs.get(r.id))!; await srLive(nr); return { data: await srStaff(u, nr, true) };
    });
    /** FREIGHT_ONLY tracking (India). Booking needs an ACCEPTED freight quote; stages only move forward. SOURCED requests follow their Shipment. */
    api.post<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/shipping-requests/:id/stage', async (req) => {
      const u = req.user!; srHandle(u); need(u, 'orders.production'); const r = await srOf(req.params.id), b = req.body ?? {};
      if (r.kind === 'SOURCED') throw bad('Update the linked shipment instead (Shipping page)', 409);
      const to = String(b.status ?? '').toUpperCase(); const ti = SR_STAGES.indexOf(to as never); if (ti < 0) throw bad(`Status must be one of ${SR_STAGES.join(', ')}`);
      if (!(await srs.hasAccepted(r.id))) throw Object.assign(new Error('The customer has not accepted a freight quote yet'), { status: 409, appCode: 'freight_quote_required' });
      const cur = r.status === 'ACCEPTED' ? -1 : SR_STAGES.indexOf(r.status as never);
      if (r.status !== 'ACCEPTED' && cur < 0) throw bad('This request cannot be booked in its current state', 409);
      if (ti < cur || (ti === cur && !Object.keys(b).some((k) => k !== 'status'))) throw bad('Stages only move forward', 409);
      const extra: Record<string, unknown> = {};
      for (const k of ['carrier', 'tracking', 'container']) if (k in b) extra[k] = b[k] == null || b[k] === '' ? null : String(b[k]).trim().slice(0, 120);
      for (const k of ['etd', 'eta', 'deliveredAt']) if (k in b) { const v = b[k] == null || b[k] === '' ? null : String(b[k]); if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw bad(`${k} must be YYYY-MM-DD`); extra[k] = v; }
      if (to === 'DELIVERED' && !extra.deliveredAt && !r.deliveredAt) extra.deliveredAt = new Date().toISOString().slice(0, 10);
      // India staff, China shipping staff and super admin may move any forward stage after the freight quote is accepted.
      const nr = await srs.setStatus(r.id, [r.status], to, extra).catch(srErr);
      if (ti !== cur) await srs.log(r.id, 'SR_STAGE', srActor(u), { status: to }); else await srs.log(r.id, 'SR_TRACKING', srActor(u), extra);
      if (ti !== cur && (to === 'IN_TRANSIT' || to === 'DELIVERED')) await notifyCustomer(r.customerId, to === 'DELIVERED' ? 'DELIVERED' : 'SHIPPED', { reference: r.ref }, `${r.id}:${to}`, { kind: 'shipping', id: r.id });
      await srLive(nr); return { data: await srStaff(u, nr, true) };
    });
    // ---- China office: booking details of accepted shipping requests (both kinds). Strict allowlist: pickup + cargo + routing + booking.
    // Never customer identity, destination address/pincode/contact, customer notes, files, prices/freight quotes, internal notes, assignee or SLA.
    const CHINA_SR = new Set(['ACCEPTED', ...SR_STAGES]);
    const srChinaGate = (u: User) => { if (!sides(u.role).china) throw new Forbidden('Only the China office books shipments'); need(u, 'orders.production'); };
    const srChina = async (r: ShippingRequest) => {
      const p = await srTracking(r);
      return { id: r.id, ref: r.ref, kind: r.kind, status: r.status, goods: r.goods, quantity: r.quantity, unit: r.unit, packages: r.packages, weightKg: r.weightKg, cbm: r.cbm,
        pickupContact: r.shipperName, pickupPhone: r.shipperPhone, pickupAddress: r.pickupAddress, pickupCity: r.pickupCity, readyDate: r.readyDate,
        mode: r.mode, incoterm: r.incoterm, destCity: r.destCity,
        carrier: p?.carrier ?? null, tracking: p?.tracking ?? null, container: p?.container ?? null, etd: p?.etd ?? null, eta: p?.eta ?? null, stage: p?.stage ?? 'PENDING',
        shipmentRef: p?.shipmentRef ?? null, updatedAt: r.updatedAt,
        // FREIGHT_ONLY: China updates booking/transit here. SOURCED: China books the linked shipment on the Shipping board (single source of truth).
        canUpdate: r.kind === 'FREIGHT_ONLY' && ['ACCEPTED', 'BOOKED', 'IN_TRANSIT'].includes(r.status) };
    };
    /** "Ready to book" for China (in-app + SSE via assign.notify): SR ref + goods only — never customer name, destination contact or prices.
     *  FREIGHT_ONLY → active China users who may update shipments; SOURCED → the lead's China assignee + China admins (they book on the Shipping board). */
    const srChinaReady = async (r: ShippingRequest, byName: string | null) => {
      const china = o.users.list().filter((x) => x.active && (x.role === 'CHINA_ADMIN' || x.role === 'CHINA_STAFF') && can(x, 'orders.production'));
      let to = china.map((x) => x.id);
      if (r.kind === 'SOURCED') {
        const a = r.leadId ? await assign.get(r.leadId) : null;
        const owner = a?.ownerOffice === 'CHINA' && a.assignedTo && china.some((x) => x.id === a.assignedTo) ? [a.assignedTo] : [];
        to = [...new Set([...owner, ...china.filter((x) => x.role === 'CHINA_ADMIN').map((x) => x.id)])];
      }
      if (to.length) await assign.notify(to, { leadId: r.id, leadRef: r.ref, product: r.goods.slice(0, 120), kind: 'SHIP_READY', office: 'CHINA', byName, detail: null });
    };
    // China Drop & Ship parcels arrive at the China warehouse before any quote, so China sees them from submission (not once rejected/cancelled).
    const chinaSees = (r: ShippingRequest) => CHINA_SR.has(r.status) || (isDropShip(r) && !['REJECTED', 'CANCELLED'].includes(r.status));
    const srChinaOf = async (id: string) => { const r = await srOf(id); if (!chinaSees(r)) throw Object.assign(new Error('Not found'), { status: 404 }); return r; };
    /** Strict allowlist for a China Drop & Ship parcel as seen by the China office. */
    const srChinaDrop = async (r: ShippingRequest) => ({
      serviceType: DROP_SHIP, warehouseMarkingCode: r.warehouseMarkingCode, sourcePlatform: r.sourcePlatform, chinaTrackingNumber: r.chinaTrackingNumber,
      chinaCourier: r.chinaCourier, orderReference: r.orderReference, modePreference: r.modePreference,
      warehouseReceivedAt: r.warehouseReceivedAt, received: !!r.warehouseReceivedAt, actualWeightKg: r.actualWeightKg, actualDimensionsCm: r.actualDimensionsCm,
      warehouseNotes: r.warehouseNotes, createdAt: r.createdAt, files: await dropShipChinaFiles(r) });
    const srChinaAny = async (r: ShippingRequest) => ({ ...(await srChina(r)), ...(isDropShip(r) ? { ...(await srChinaDrop(r)), destCity: null } : {}) });
    api.get('/api/china/shipping-requests', async (req) => {
      srChinaGate(req.user!);
      return { data: await Promise.all((await srs.list({})).filter(chinaSees).map(srChinaAny)) };
    });
    api.get<{ Params: { id: string; fid: string } }>('/api/china/shipping-requests/:id/files/:fid', async (req, reply) => {
      srChinaGate(req.user!); const r = await srChinaOf(req.params.id);
      if (!isDropShip(r) || !(await srs.customerFileIds(r.id)).has(req.params.fid)) throw notFound();
      const f = uploads.file(srKey(r.id), req.params.fid); if (!f) throw notFound();
      return reply.header('content-type', f.meta.mime).header('content-disposition', `inline; filename="${f.meta.name.replace(/[^\w.\- ]/g, '_')}"`)
        .header('cache-control', 'private, no-store').header('x-content-type-options', 'nosniff').send(createReadStream(f.path));
    });
    api.post<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/china/shipping-requests/:id/warehouse', async (req) => {
      const u = req.user!; srChinaGate(u); const r = await srChinaOf(req.params.id); dropOf(r);
      const nr = await warehouseReceipt(u, r.id, req.body ?? {}, true);
      return { data: await srChinaAny(nr) };
    });
    api.get<{ Params: { id: string } }>('/api/china/shipping-requests/:id', async (req) => { srChinaGate(req.user!); return { data: await srChinaAny(await srChinaOf(req.params.id)) }; });
    /** China: BOOKED / IN_TRANSIT + carrier, tracking, container, ETD, ETA. Only after the customer accepted a freight quote; forward only. */
    api.post<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/china/shipping-requests/:id/stage', async (req) => {
      const u = req.user!; srChinaGate(u); const r = await srChinaOf(req.params.id), b = req.body ?? {};
      if (r.kind === 'SOURCED') throw bad('Book the linked shipment on the Shipping board', 409);
      for (const k of Object.keys(b)) if (!['status', 'carrier', 'tracking', 'container', 'etd', 'eta'].includes(k)) throw bad(`Unknown field ${k}`);
      if (!(await srs.hasAccepted(r.id))) throw Object.assign(new Error('The customer has not accepted a freight quote yet'), { status: 409, appCode: 'freight_quote_required' });
      const CH = ['BOOKED', 'IN_TRANSIT'], to = b.status == null || b.status === '' ? r.status : String(b.status).toUpperCase();
      const cur = r.status === 'ACCEPTED' ? -1 : CH.indexOf(r.status), ti = CH.indexOf(to);
      if (cur === -1 && r.status !== 'ACCEPTED') throw Object.assign(new Error('India has taken over this shipment'), { status: 409, appCode: 'india_owns' });
      if (ti < 0) throw bad('China can set Booked or In transit only');
      if (ti < cur || (ti === cur && !Object.keys(b).some((k) => k !== 'status'))) throw bad('Stages only move forward', 409);
      const extra: Record<string, unknown> = {};
      for (const k of ['carrier', 'tracking', 'container']) if (k in b) extra[k] = b[k] == null || b[k] === '' ? null : String(b[k]).trim().slice(0, 120);
      for (const k of ['etd', 'eta']) if (k in b) { const v = b[k] == null || b[k] === '' ? null : String(b[k]); if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw bad(`${k} must be YYYY-MM-DD`); extra[k] = v; }
      const nr = await srs.setStatus(r.id, [r.status], to, extra).catch(srErr);
      if (ti !== cur) await srs.log(r.id, 'SR_STAGE', srActor(u), { status: to }); else await srs.log(r.id, 'SR_TRACKING', srActor(u), extra);
      if (ti !== cur && to === 'IN_TRANSIT') {
        await notifyCustomer(r.customerId, 'SHIPPED', { reference: r.ref }, `${r.id}:${to}`, { kind: 'shipping', id: r.id });
        await srNotify(nr, 'SHIP_REQUEST_UPDATE', u.name, 'In transit — India takes over from arrival');
      }
      await srLive(nr); return { data: await srChina(nr) };
    });
    api.post<{ Params: { id: string } }>('/api/shipping-requests/:id/files', async (req, reply) => {
      const u = req.user!; srIndia(u); const r = await srOf(req.params.id);
      const m = await readSrBody(req, reply); if (!m) return;
      await commitSrFiles(r, m.files, 'STAFF', u.id); await srs.log(r.id, 'SR_FILE', srActor(u), { n: m.files.length });
      return { data: await srStaff(u, r, true) };
    });
    api.get<{ Params: { id: string; fid: string } }>('/api/shipping-requests/:id/files/:fid', async (req, reply) => {
      const u = req.user!; const r = await srOf(req.params.id);
      // China office: only the customer's own parcel photos of a China Drop & Ship request.
      if (srChinaView(u)) { srHandle(u); if (!isDropShip(r) || !(await srs.customerFileIds(r.id)).has(req.params.fid)) throw notFound(); }
      else srIndia(u);
      const f = uploads.file(srKey(r.id), req.params.fid); if (!f) throw Object.assign(new Error('Not found'), { status: 404 });
      return reply.header('content-type', f.meta.mime).header('content-disposition', `inline; filename="${f.meta.name.replace(/[^\w.\- ]/g, '_')}"`)
        .header('cache-control', 'private, no-store').header('x-content-type-options', 'nosniff').send(createReadStream(f.path));
    });

    const fqPdf = async (r: ShippingRequest, q: { n: number; amount: number; mode: string | null; incoterm: string | null; transit: string | null; validUntil: string | null; customerNote: string | null; createdAt: string }) => {
      const c = await customers.get(r.customerId);
      return freightQuotePdf({ label: `${r.ref}-F${q.n}`, ref: r.ref, customer: c?.company || c?.name || null, goods: r.goods, quantity: r.quantity != null ? `${r.quantity} ${r.unit ?? ''}`.trim() : null,
        packages: r.packages, weightKg: r.weightKg, cbm: r.cbm, from: [r.pickupCity].filter(Boolean).join(', ') || null, to: [r.destCity, r.destPincode].filter(Boolean).join(' ') || null,
        amount: q.amount, mode: q.mode, incoterm: q.incoterm, transit: q.transit, validUntil: q.validUntil, note: q.customerNote,
        date: new Date(q.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) });
    };
    const sendPdf = (reply: any, pdf: Buffer, name: string) => reply.header('content-type', 'application/pdf').header('content-disposition', `inline; filename="${name.replace(/[^\w.\- ]/g, '_')}.pdf"`)
      .header('cache-control', 'private, no-store').header('x-content-type-options', 'nosniff').send(pdf);
    api.get<{ Params: { id: string; qid: string } }>('/api/shipping-requests/:id/freight-quotes/:qid/pdf', async (req, reply) => {
      const u = req.user!; srIndia(u); const r = await srOf(req.params.id); const q = await srs.quote(req.params.qid);
      if (!q || q.requestId !== r.id) throw Object.assign(new Error('Not found'), { status: 404 });
      return sendPdf(reply, await fqPdf(r, q), `Freight-quote-${r.ref}-F${q.n}`);
    });
    /** Orders of one customer that can still get a shipping request (staff create screen). */
    api.get<{ Params: { id: string } }>('/api/customers/:id/shippable-orders', async (req) => {
      const u = req.user!; srIndia(u);
      const out = [];
      for (const l of await o.db.all<{ id: string; lead_ref: string }>('SELECT id, lead_ref FROM leads WHERE customer_id = ? ORDER BY created_at DESC', req.params.id))
        for (const x of await orders.byLead(l.id)) if (!x.closedAt && !(await srs.activeForOrder(x.id))) out.push({ id: x.id, leadReference: l.lead_ref, product: x.product, qty: x.qty });
      return { data: out };
    });
    // ---- Portal (own customer only; ownership from the token) ----
    const isOwnShipping = async (c: CustomerUser, id: string) => !!(await o.db.get('SELECT 1 FROM shipping_requests WHERE id = ? AND customer_id = ? AND deleted_at IS NULL', String(id), c.customerId));
    const ownSr = async (c: CustomerUser, id: string) => { const r = await srs.getOwned(String(id), c.customerId); if (!r) throw notFound(); return r; };
    const cActor = (c: CustomerUser) => ({ kind: 'CUSTOMER' as const, id: c.id, name: c.name });
    api.get('/api/portal/shipping-requests', async (req) => ({ data: await Promise.all((await srs.list({ customerId: req.customer!.customerId })).map((r) => srCustomer(r, false))) }));
    api.get<{ Params: { id: string } }>('/api/portal/shipping-requests/:id', async (req) => ({ data: await srCustomer(await ownSr(req.customer!, req.params.id), true) }));
    // ---- Customer notification centre (in-app; always on) ----
    api.get<{ Querystring: { limit?: string } }>('/api/portal/notifications', async (req) => ({ data: await notifier.inbox(req.customer!.id, Number(req.query?.limit ?? 50) || 50) }));
    api.get<{ Querystring: { since?: string; limit?: string } }>('/api/portal/notifications/poll', async (req) => ({ data: await notifier.poll(req.customer!.id, req.query?.since ? String(req.query.since) : null, Number(req.query?.limit ?? 10) || 10) }));
    api.get('/api/portal/notifications/unread', async (req) => ({ data: { unread: await notifier.unread(req.customer!.id) } }));
    // Unread staff chat messages (floating bubble). Survives a reload; cleared when the customer opens that conversation.
    api.get('/api/portal/support/unread', async (req) => ({ data: { unread: await notifier.chatUnread(req.customer!.id) } }));
    api.post<{ Params: { id: string } }>('/api/portal/notifications/:id/read', async (req) => ({ ok: await notifier.markRead(req.customer!.id, String(req.params.id)), unread: await notifier.unread(req.customer!.id) }));
    api.post('/api/portal/notifications/read-all', async (req) => ({ ok: await notifier.markRead(req.customer!.id), unread: await notifier.unread(req.customer!.id) }));


    // ---- China Drop & Ship: warehouse address, customer tracking updates, warehouse receipt ----
    const warehouseEditor = (u: User) => { if (!(u.role === 'SUPER_ADMIN' || u.role === 'INDIA_ADMIN')) throw new Forbidden('Only the super admin or an India admin can change the China warehouse address'); };
    const warehouseOut = async () => { const w = await readWarehouse(o.db); return { configured: warehouseConfigured(w), warehouse: w ?? cleanWarehouse({}) }; };
    api.get('/api/settings/china-warehouse', async (req) => { warehouseEditor(req.user!); return { data: await warehouseOut() }; });
    api.put<{ Body: Record<string, unknown> }>('/api/settings/china-warehouse', async (req) => {
      warehouseEditor(req.user!);
      const b = req.body ?? {};
      for (const k of Object.keys(b)) if (!['warehouseName', 'contactName', 'chineseAddress', 'englishAddress', 'cityProvince', 'postalCode', 'phone', 'markingInstructions'].includes(k)) throw bad(`Unknown field ${k}`);
      await writeWarehouse(o.db, cleanWarehouse(b));
      return { data: await warehouseOut() };
    });
    /** Logged-in customer: the warehouse address (only once configured) and this customer's own marking code. */
    api.get('/api/portal/china-warehouse', async (req) => {
      const c = req.customer!;
      const w = await readWarehouse(o.db), configured = warehouseConfigured(w);
      return { data: { configured, warehouse: configured ? w : null, markingCode: await markingCodeFor(o.db, c.customerId),
        notice: configured ? null : 'Our team will share our China warehouse address and your parcel marking code as soon as you submit your request.' } };
    });
    const dropOf = (r: ShippingRequest) => { if (!isDropShip(r)) throw bad('This is not a China Drop & Ship request', 409); return r; };
    api.patch<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/portal/shipping-requests/:id/tracking', async (req) => {
      const c = req.customer!; const r = dropOf(await ownSr(c, req.params.id)), b = req.body ?? {};
      if (['REJECTED', 'CANCELLED', 'DELIVERED'].includes(r.status)) throw bad('This request is closed', 409);
      for (const k of Object.keys(b)) if (!['chinaTrackingNumber', 'chinaCourier', 'orderReference'].includes(k)) throw bad(`Unknown field ${k}`);
      const d = (() => { try { return cleanDropShip({ sourcePlatform: r.sourcePlatform, ...b }); } catch (e) { return srErr(e); } })();
      const patch: Record<string, unknown> = {};
      for (const k of ['chinaTrackingNumber', 'chinaCourier', 'orderReference'] as const) if (k in b) patch[k] = d[k];
      if (!Object.keys(patch).length) throw bad('Nothing to update');
      const nr = (await srs.updateDropTracking(r.id, patch))!;
      await srs.log(r.id, 'DS_TRACKING', cActor(c), { fields: Object.keys(patch) });
      await srNotify(nr, 'SHIP_REQUEST_UPDATE', null, `China tracking updated${nr.chinaTrackingNumber ? ` (${nr.chinaTrackingNumber})` : ''}`); await srLive(nr);
      return { data: await srCustomer(nr, true) };
    });
    /** Mark received at the China warehouse + actual weight / dimensions / warehouse notes. China shipping staff, India staff, super admin. */
    const warehouseReceipt = async (u: User, id: string, b: Record<string, unknown>, chinaDto: boolean) => {
      const r = dropOf(await srOf(id));
      if (['REJECTED', 'CANCELLED'].includes(r.status)) throw bad('This request is closed', 409);
      for (const k of Object.keys(b)) if (!['received', 'actualWeightKg', 'actualDimensionsCm', 'warehouseNotes'].includes(k)) throw bad(`Unknown field ${k}`);
      const d: { received?: boolean; actualWeightKg?: number | null; actualDimensionsCm?: string | null; warehouseNotes?: string | null; by: string } = { by: u.id };
      if ('received' in b) d.received = b.received === true || b.received === 'true';
      if ('actualWeightKg' in b) { const v = b.actualWeightKg; if (v == null || v === '') d.actualWeightKg = null; else { const n = Number(v); if (!Number.isFinite(n) || n <= 0 || n > 1e6) throw bad('Actual weight must be a positive number'); d.actualWeightKg = n; } }
      if ('actualDimensionsCm' in b) d.actualDimensionsCm = b.actualDimensionsCm == null || b.actualDimensionsCm === '' ? null : String(b.actualDimensionsCm).trim().slice(0, 120);
      if ('warehouseNotes' in b) d.warehouseNotes = b.warehouseNotes == null || b.warehouseNotes === '' ? null : String(b.warehouseNotes).trim().slice(0, 1000);
      const firstReceipt = !!d.received && !r.warehouseReceivedAt;
      const nr = (await srs.updateWarehouseReceipt(r.id, d))!;
      const actor = srActor(u);
      if (firstReceipt) {
        await srs.log(r.id, 'DS_RECEIVED', actor, { office: chinaDto ? 'CHINA' : 'INDIA' });
        await notifyCustomer(r.customerId, 'ORDER_UPDATE', { reference: r.ref, label: 'received at our China warehouse' }, `${r.id}:DS_RECEIVED`, { kind: 'shipping', id: r.id });
      } else await srs.log(r.id, 'DS_MEASURED', actor, { fields: Object.keys(b) }, undefined, null);
      if (chinaDto) await srNotify(nr, 'SHIP_REQUEST_UPDATE', null, firstReceipt ? 'Parcel received at China warehouse' : 'Warehouse details updated');
      await srLive(nr);
      return nr;
    };
    api.post<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/shipping-requests/:id/warehouse', async (req) => {
      const u = req.user!; srHandle(u);
      const nr = await warehouseReceipt(u, req.params.id, req.body ?? {}, srChinaView(u));
      return { data: await srStaff(u, nr, true) };
    });
    // ---- Customer dashboard: summary cards, "Action needed", recent activity, premium payment status ----
    api.get('/api/portal/dashboard', async (req) => {
      const c = req.customer!;
      const action: { kind: string; title: string; detail: string; reference: string | null; target: { kind: string; id: string }; at: string | null }[] = [];
      const activity: { at: string; text: string; reference: string | null; target: { kind: string; id: string } }[] = [];
      const openT: { kind: string; id: string }[] = [], quoteT: { kind: string; id: string }[] = [], orderT: { kind: string; id: string }[] = [], shipT: { kind: string; id: string }[] = [];
      const one = <T,>(xs: T[]) => xs.length === 1 ? xs[0]! : null;
      let openRequests = 0, quotesToReview = 0, ordersInProgress = 0, shipments = 0;
      for (const id of await ownLeadIds(c)) {
        const l = await leadDb.get(id); if (!l) continue;
        const r = await portalRequest(l, false), ref = (l.leadRef as string) ?? null;
        if (!r.closed) { openRequests++; openT.push({ kind: 'request', id }); }
        const qs = await quotes.list(id);
        qs.forEach((q, i) => { if (q.status === 'SENT' && q.cq) { quotesToReview++; quoteT.push({ kind: 'request', id }); action.push({ kind: 'QUOTE', title: `Review quote ${ref ?? 'Quote'}-Q${i + 1}`, detail: String(l.productInterest ?? ''), reference: ref, target: { kind: 'request', id }, at: q.sentAt ?? null }); } });
        for (const x of await orders.byLead(id)) {
          if (x.closedAt || x.indiaStatus === 'DELIVERED') continue;
          ordersInProgress++; orderT.push({ kind: 'request', id });
          const sh = await ships.byOrder(x.id); if (sh && !['DELIVERED', 'PENDING'].includes(String(sh.status))) { shipments++; shipT.push({ kind: 'request', id }); }
        }
        for (const e of (await wf.customerEvents(id)).slice(-6)) activity.push({ at: e.at, text: e.text, reference: ref, target: { kind: 'request', id } });
      }
      for (const r of await srs.list({ customerId: c.customerId })) {
        const open = SR_OPEN.includes(r.status as never) || ['BOOKED', 'IN_TRANSIT', 'ARRIVED', 'CUSTOMS', 'CLEARED', 'OUT_FOR_DELIVERY'].includes(r.status);
        if (open) { shipments++; shipT.push({ kind: 'shipping', id: r.id }); }
        if (r.status === 'NEEDS_INFO') action.push({ kind: 'SHIPPING_INFO', title: `Reply to ${r.ref}`, detail: 'Our team needs more information', reference: r.ref, target: { kind: 'shipping', id: r.id }, at: r.updatedAt ?? null });
        if ((await srs.quotes(r.id)).some((q) => q.status === 'SENT') && r.status === 'QUOTED') action.push({ kind: 'FREIGHT_QUOTE', title: `Accept freight quote for ${r.ref}`, detail: r.goods.slice(0, 120), reference: r.ref, target: { kind: 'shipping', id: r.id }, at: r.updatedAt ?? null });
        for (const e of (await srs.customerEvents(r.id)).slice(-4)) activity.push({ at: e.at, text: e.text, reference: r.ref, target: { kind: 'shipping', id: r.id } });
      }
      const premium = [];
      for (const p of await o.db.all<any>("SELECT p.id, p.ref, p.product, p.status, p.billing_mode, p.created_at, p.updated_at, p.service_type, EXISTS (SELECT 1 FROM premium_payments x WHERE x.request_id = p.id AND x.purpose = 'INITIAL' AND x.status = 'PAID') AS paid FROM premium_requests p WHERE p.customer_id = ? ORDER BY p.created_at DESC LIMIT 20", c.customerId)) {
        const paymentStatus = p.billing_mode === 'free' ? 'FREE' : p.status === 'REFUNDED' ? 'REFUNDED' : p.paid ? 'PAID' : p.status === 'CANCELLED' ? 'CANCELLED' : 'DUE';
        premium.push({ id: p.id, reference: p.ref, product: p.product, status: p.status, statusLabel: customerStatusLabel(p.service_type === 'SOURCE_PRODUCT' ? 'SOURCE_PRODUCT' : 'FIND_SUPPLIER', p.status), paymentStatus, createdAt: p.created_at });
        if (!['CLOSED', 'CANCELLED', 'REFUNDED'].includes(p.status)) { openRequests++; openT.push({ kind: 'premium', id: p.id }); }
        if (p.status === 'AWAITING_PAYMENT' && paymentStatus === 'DUE') action.push({ kind: 'PREMIUM_PAY', title: `Complete payment for ${p.ref}`, detail: String(p.product).slice(0, 120), reference: p.ref, target: { kind: 'premium', id: p.id }, at: p.created_at });
      }
      activity.sort((a, b) => String(b.at).localeCompare(String(a.at)));
      action.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
      const cardLinks = {
        openRequests: { filter: 'open', target: one(openT) },
        awaitingAction: { filter: 'action', target: action.length === 1 ? action[0]!.target : null },
        quotesToReview: { filter: 'quotes', target: one(quoteT) },
        ordersInProgress: { filter: 'orders', target: one(orderT) },
        shipments: { filter: 'ships', target: one(shipT) },
      };
      return { data: { summary: { openRequests, awaitingAction: action.length, quotesToReview, ordersInProgress, shipments }, cardLinks, actionNeeded: action.slice(0, 20), activity: activity.slice(0, 15), premium, unread: await notifier.unread(c.id) } };
    });
    /** Orders of the customer's own (portal-visible) sourcing requests that can still get a shipping request. */
    api.get('/api/portal/shippable-orders', async (req) => {
      const out = [];
      for (const lid of await ownLeadIds(req.customer!)) for (const x of await orders.byLead(lid)) {
        if (x.closedAt || (await srs.activeForOrder(x.id))) continue;
        out.push({ id: x.id, leadReference: await srLeadRef(lid), product: x.product, qty: x.qty });
      }
      return { data: out };
    });
    api.post('/api/portal/shipping-requests', async (req, reply) => {
      const c = req.customer!;
      const m = await readSrBody(req, reply); if (!m) return; const { b, files } = m;
      try {
        if ('customerId' in b || 'customer_id' in b) throw bad('Unknown field customerId'); // ownership is never taken from the body
        const dayKey = `se:psr:${c.id}:${new Date().toISOString().slice(0, 10)}`;
        if (Number((await o.bus.get(dayKey)) ?? 0) >= 20) throw Object.assign(new Error('Too many requests today, please contact Source Easy'), { status: 429 });
        const drop = [b.kind, b.serviceType].some((x) => String(x ?? '').toUpperCase().replace(/-/g, '_') === DROP_SHIP);
        const kind = drop ? 'FREIGHT_ONLY' : String(b.kind ?? 'FREIGHT_ONLY').toUpperCase();
        const ord = kind === 'SOURCED' ? await sourcedOrder(c.customerId, String(b.orderId ?? ''), true) : null;
        const ds = drop ? (() => { try { return cleanDropShip(b); } catch (e) { return srErr(e); } })() : null;
        // Drop & ship parcels are delivered to our China warehouse: no pickup address is asked of the customer.
        const fields = (() => { try { return cleanFields({ ...b, ...(drop ? { pickupCity: 'China warehouse' } : {}), ...(ord && !b.goods ? { goods: ord.product } : {}), ...(ord && !b.quantity ? { quantity: ord.qty } : {}) }, CUSTOMER_FIELDS); } catch (e) { return srErr(e); } })();
        await o.bus.incr(dayKey, 86400);
        let r = await srs.create({ kind, customerId: c.customerId, createdByKind: 'CUSTOMER', createdBy: c.id, leadId: ord?.leadId ?? null, orderId: ord?.id ?? null, fields }).catch(srErr);
        if (ds) r = await srs.setDropShip(r.id, { ...ds, warehouseMarkingCode: await markingCodeFor(o.db, c.customerId) });
        await commitSrFiles(r, files, 'CUSTOMER', null);
        await srs.log(r.id, 'SR_CREATED', cActor(c), { by: 'CUSTOMER', files: files.length, ...(drop ? { serviceType: DROP_SHIP } : {}) });
        await srNotify(r, 'SHIP_REQUEST', c.name); await srLive(r);
        await portal.audit({ id: c.id, kind: 'CUSTOMER' }, 'SHIPPING_REQUEST_CREATED', c.customerId, { ref: r.ref });
        return reply.code(201).send({ data: await srCustomer(r, true) });
      } catch (e) { uploads.discard(files); throw e; }
    });
    /** Answer "more info needed" (text + files) → back to India for review. */
    api.post<{ Params: { id: string } }>('/api/portal/shipping-requests/:id/reply', async (req, reply) => {
      const c = req.customer!; const r = await ownSr(c, req.params.id);
      const m = await readSrBody(req, reply); if (!m) return; const { b, files } = m;
      try {
        const msg = String(b.message ?? '').trim().slice(0, 2000); if (!msg && !files.length) throw bad('Write a reply or attach a file');
        const fields = (() => { try { return cleanFields(b, CUSTOMER_FIELDS.filter((k) => k !== 'goods')); } catch (e) { return srErr(e); } })();
        const nr0 = await srs.setStatus(r.id, ['NEEDS_INFO'], 'UNDER_REVIEW', { question: null }).catch(srErr);
        const nr = (await srs.edit(nr0.id, fields))!;
        await commitSrFiles(nr, files, 'CUSTOMER', null);
        await srs.log(r.id, 'SR_REPLIED', cActor(c), { message: msg, files: files.length, fields: Object.keys(fields) });
        await srNotify(nr, 'SHIP_REQUEST_UPDATE', c.name, msg ? msg.slice(0, 200) : 'Customer sent files'); await srLive(nr);
        return { data: await srCustomer(nr, true) };
      } catch (e) { uploads.discard(files); throw e; }
    });
    api.post<{ Params: { id: string } }>('/api/portal/shipping-requests/:id/cancel', async (req) => {
      const c = req.customer!; const r = await ownSr(c, req.params.id);
      const nr = await srs.setStatus(r.id, SR_OPEN, 'CANCELLED').catch(srErr);
      await o.db.run("UPDATE freight_quotes SET status = 'WITHDRAWN', decided_at = now() WHERE request_id = ? AND status = 'SENT'", r.id);
      await srs.log(r.id, 'SR_CANCELLED', cActor(c)); await srNotify(nr, 'SHIP_REQUEST_UPDATE', c.name, 'Cancelled by the customer'); await srLive(nr);
      return { data: await srCustomer(nr, true) };
    });
    api.get<{ Params: { id: string; fid: string } }>('/api/portal/shipping-requests/:id/files/:fid', async (req, reply) => {
      const r = await ownSr(req.customer!, req.params.id);
      if (!(await srs.customerFileIds(r.id)).has(req.params.fid)) throw notFound();
      const f = uploads.file(srKey(r.id), req.params.fid); if (!f) throw notFound();
      return reply.header('content-type', f.meta.mime).header('content-disposition', `inline; filename="${f.meta.name.replace(/[^\w.\- ]/g, '_')}"`)
        .header('cache-control', 'private, no-store').header('x-content-type-options', 'nosniff').send(createReadStream(f.path));
    });
    const ownFq = async (c: CustomerUser, qid: string) => {
      const q = await srs.quote(String(qid)); if (!q) throw notFound();
      const r = await ownSr(c, q.requestId); return { q, r };
    };
    /** Branded freight-quote PDF: only the owning customer (withdrawn quotes included, for their records). */
    api.get<{ Params: { qid: string } }>('/api/portal/freight-quotes/:qid/pdf', async (req, reply) => {
      const { q, r } = await ownFq(req.customer!, req.params.qid);
      return sendPdf(reply, await fqPdf(r, q), `Freight-quote-${r.ref}-F${q.n}`);
    });
    api.post<{ Params: { qid: string }; Body: { version?: unknown; amount?: unknown; currency?: unknown } }>('/api/portal/freight-quotes/:qid/accept', async (req) => {
      const c = req.customer!; const { q, r } = await ownFq(c, req.params.qid);
      if (q.status !== 'SENT' || r.status !== 'QUOTED') throw Object.assign(new Error('This freight quote was already decided'), { status: 409, appCode: 'decided' });
      // Fail closed: clients that do not echo what they displayed (e.g. customer app 1.0.0) cannot accept; they are told to update/refresh.
      const b = req.body ?? {}, version = Number(b.version), amount = Number(b.amount), currency = typeof b.currency === 'string' ? b.currency : '';
      if (!Number.isInteger(version) || !Number.isFinite(amount) || !currency)
        throw Object.assign(new Error('Please update the Source Easy app (or refresh the page) and review the latest quote before accepting.'), { status: 409, appCode: 'update_required' });
      await o.db.tx(async (t) => { await srs.decideQuote(q.id, 'ACCEPTED', {}, t, { version, amount, currency }); await srs.setStatus(r.id, ['QUOTED'], 'ACCEPTED', {}, t); }).catch(srErr);
      await srs.log(r.id, 'FQ_ACCEPTED', cActor(c), { n: q.n, quoteId: q.id });
      const nr = (await srs.get(r.id))!;
      await srNotify(nr, 'SHIP_REQUEST_UPDATE', c.name, `Freight quote ${r.ref}-F${q.n} accepted, ready to book`); await srLive(nr);
      await srChinaReady(nr, null); // customer acceptance: no customer name to China
      await portal.audit({ id: c.id, kind: 'CUSTOMER' }, 'FREIGHT_QUOTE_ACCEPTED', c.customerId, { quoteId: q.id });
      return { data: await srCustomer(nr, true) };
    });
    api.post<{ Params: { qid: string }; Body: { reasonCode?: string; reason?: string } }>('/api/portal/freight-quotes/:qid/reject', async (req) => {
      const c = req.customer!; const { q, r } = await ownFq(c, req.params.qid);
      if (q.status !== 'SENT' || r.status !== 'QUOTED') throw Object.assign(new Error('This freight quote was already decided'), { status: 409, appCode: 'decided' });
      const code = String(req.body?.reasonCode ?? 'OTHER').toUpperCase().slice(0, 20), why = String(req.body?.reason ?? '').trim().slice(0, 500);
      if (!(REJECT_REASONS as readonly string[]).includes(code)) throw bad('Choose a reason');
      await o.db.tx(async (t) => { await srs.decideQuote(q.id, 'REJECTED', { code, reason: why || null }, t); await srs.setStatus(r.id, ['QUOTED'], 'UNDER_REVIEW', {}, t); }).catch(srErr);
      await srs.log(r.id, 'FQ_REJECTED', cActor(c), { n: q.n, quoteId: q.id, reasonCode: code, reason: why || null });
      const nr = (await srs.get(r.id))!;
      await srNotify(nr, 'SHIP_REQUEST_UPDATE', c.name, `Freight quote ${r.ref}-F${q.n} declined${why ? `: ${why.slice(0, 120)}` : ''}`); await srLive(nr);
      await portal.audit({ id: c.id, kind: 'CUSTOMER' }, 'FREIGHT_QUOTE_REJECTED', c.customerId, { quoteId: q.id });
      return { data: await srCustomer(nr, true) };
    });


    // ======================= Greetings (festival / event banners) =======================
    const grErr = (e: unknown): never => { if (e instanceof GreetingError) throw Object.assign(new Error(e.message), { status: e.status, appCode: e.code }); throw e; };
    const grOf = async (id: string) => { const g = await greetings.get(String(id)); if (!g) throw Object.assign(new Error('Not found'), { status: 404 }); return g; };
    const grStaff = (g: Awaited<ReturnType<typeof greetings.get>> & {}) => { const names = userNames();
      return { ...g, createdByName: (g.createdBy && names.get(g.createdBy)) || null, updatedByName: (g.updatedBy && names.get(g.updatedBy)) || null, publishedByName: (g.publishedBy && names.get(g.publishedBy)) || null,
        preview: greetingDto(g, '/api/greetings'), problems: publishProblems(g), problemCodes: problemCodes(g) }; };
    const sendImg = (reply: any, f: { meta: { mime: string }; path: string }, cache: string) => reply.header('content-type', f.meta.mime).header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox").header('cache-control', cache).send(createReadStream(f.path));
    const grImage = (g: { imageDesktop: string | null; imageMobile: string | null; id: string }, kind: string) => {
      const fid = kind === 'mobile' ? g.imageMobile ?? g.imageDesktop : kind === 'desktop' ? g.imageDesktop : null; if (!fid) return null;
      return uploads.file(grKey(g.id), fid);
    };
    api.get('/api/greetings', async (req) => { need(req.user!, 'greetings.manage'); return { data: (await greetings.list()).map(grStaff) }; });
    api.get<{ Params: { id: string } }>('/api/greetings/:id', async (req) => {
      need(req.user!, 'greetings.manage'); const g = await grOf(req.params.id); const names = userNames();
      const audit = (await greetings.auditFor(g.id)).map((a: any) => ({ at: a.at, action: a.action, by: (a.actor_id && names.get(a.actor_id)) || null, detail: a.detail }));
      return { data: { ...grStaff(g), audit } };
    });
    api.post<{ Body: Record<string, unknown> }>('/api/greetings', async (req, reply) => {
      const u = req.user!; need(u, 'greetings.manage');
      const v = (() => { try { return cleanGreeting(req.body ?? {}); } catch (e) { return grErr(e); } })();
      const g = await greetings.create(v, u.id).catch(grErr); await greetings.audit(g.id, u.id, 'CREATED', { fields: Object.keys(v) });
      return reply.code(201).send({ data: grStaff(g) });
    });
    api.patch<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/greetings/:id', async (req) => {
      const u = req.user!; need(u, 'greetings.manage'); const g = await grOf(req.params.id);
      if (g.status === 'PUBLISHED') throw Object.assign(new Error('Unpublish this greeting before editing it'), { status: 409, appCode: 'published' });
      const v = (() => { try { return cleanGreeting(req.body ?? {}, g); } catch (e) { return grErr(e); } })();
      const ng = (await greetings.update(g.id, v, u.id))!; await greetings.audit(g.id, u.id, 'EDITED', { fields: Object.keys(v) });
      return { data: grStaff(ng) };
    });
    /** Image-only greeting: one upload creates a ready draft. The artwork carries all text, so name/alt are derived; it shows on the
     *  website, portal and customer app (one image for desktop + mobile, shown uncropped) and stays live until unpublished. */
    api.post('/api/greetings/upload', async (req, reply) => {
      const u = req.user!; need(u, 'greetings.manage');
      if (!req.isMultipart()) throw bad('Upload the image as multipart form data');
      const m = await readMultipart(req, 1); if (m.err) return reply.code(m.err.status).send({ error: m.err.error, code: m.err.code });
      const f = m.files[0]; if (!f) throw bad('Choose an image');
      try {
        if (f.size > GREETING_IMAGE_BYTES) throw Object.assign(new Error('Image too large (max 10 MB)'), { status: 413, appCode: 'size' });
        const data = await readFile(f.path); const a = (() => { try { return checkArtwork(data); } catch (e) { return grErr(e); } })();
        const label = `Greeting ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })}`;
        const g = await greetings.create({ name: label, layout: 'IMAGE', theme: 'BRAND', heading: null, message: null, altText: 'Source Easy greeting',
          surfaces: [...SURFACES], startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 10 * 365 * 864e5).toISOString(), priority: 0, dismissible: true }, u.id).catch(grErr);
        const list = uploads.save(grKey(g.id), [{ name: `artwork.${a.mime.split('/')[1]}`, mime: a.mime, data }]), nf = list[list.length - 1];
        const ng = (await greetings.update(g.id, { imageDesktop: nf.id }, u.id))!;
        await greetings.audit(g.id, u.id, 'CREATED', { imageOnly: true, size: data.length, mime: a.mime, width: a.w, height: a.h });
        return reply.code(201).send({ data: grStaff(ng) });
      } finally { uploads.discard(m.files); }
    });
    /** Artwork upload: one PNG/JPEG/WebP (≤ 10 MB, sniffed, decode-size checked) for `kind` desktop|mobile, stored under this greeting only. */
    api.post<{ Params: { id: string; kind: string } }>('/api/greetings/:id/image/:kind', async (req, reply) => {
      const u = req.user!; need(u, 'greetings.manage'); const g = await grOf(req.params.id), kind = req.params.kind;
      if (kind !== 'desktop' && kind !== 'mobile') throw bad('Kind must be desktop or mobile');
      if (g.status === 'PUBLISHED') throw Object.assign(new Error('Unpublish this greeting before changing its artwork'), { status: 409, appCode: 'published' });
      if (!req.isMultipart()) throw bad('Upload the image as multipart form data');
      const m = await readMultipart(req, 1); if (m.err) return reply.code(m.err.status).send({ error: m.err.error, code: m.err.code });
      const f = m.files[0]; if (!f) throw bad('Choose an image');
      try {
        if (f.size > GREETING_IMAGE_BYTES) throw Object.assign(new Error('Image too large (max 10 MB)'), { status: 413, appCode: 'size' });
        const data = await readFile(f.path); const { mime } = (() => { try { return checkArtwork(data); } catch (e) { return grErr(e); } })();
        const list = uploads.save(grKey(g.id), [{ name: `${kind}.${mime.split('/')[1]}`, mime, data }]), nf = list[list.length - 1];
        const old = kind === 'desktop' ? g.imageDesktop : g.imageMobile; if (old) uploads.remove(grKey(g.id), old);
        const ng = (await greetings.update(g.id, kind === 'desktop' ? { imageDesktop: nf.id } : { imageMobile: nf.id }, u.id))!;
        await greetings.audit(g.id, u.id, 'IMAGE_UPLOADED', { kind, size: data.length, mime });
        return { data: grStaff(ng) };
      } finally { uploads.discard(m.files); }
    });
    api.delete<{ Params: { id: string; kind: string } }>('/api/greetings/:id/image/:kind', async (req) => {
      const u = req.user!; need(u, 'greetings.manage'); const g = await grOf(req.params.id), kind = req.params.kind;
      if (g.status === 'PUBLISHED') throw Object.assign(new Error('Unpublish this greeting before changing its artwork'), { status: 409, appCode: 'published' });
      const old = kind === 'desktop' ? g.imageDesktop : kind === 'mobile' ? g.imageMobile : null; if (old) uploads.remove(grKey(g.id), old);
      const ng = (await greetings.update(g.id, kind === 'desktop' ? { imageDesktop: null } : { imageMobile: null }, u.id))!;
      await greetings.audit(g.id, u.id, 'IMAGE_REMOVED', { kind }); return { data: grStaff(ng) };
    });
    api.get<{ Params: { id: string; kind: string } }>('/api/greetings/:id/image/:kind', async (req, reply) => {
      need(req.user!, 'greetings.manage'); const f = grImage(await grOf(req.params.id), req.params.kind); if (!f) throw Object.assign(new Error('Not found'), { status: 404 });
      return sendImg(reply, f, 'private, no-store');
    });
    api.post<{ Params: { id: string } }>('/api/greetings/:id/publish', async (req) => {
      const u = req.user!; need(u, 'greetings.publish'); const g = await grOf(req.params.id);
      const p = publishProblems(g); if (p.length) throw Object.assign(new Error(p.join('; ')), { status: 400, appCode: 'incomplete' });
      const ng = await greetings.setStatus(g.id, ['DRAFT', 'UNPUBLISHED'], 'PUBLISHED', u.id).catch(grErr);
      await greetings.audit(g.id, u.id, 'PUBLISHED', { version: ng.version, startsAt: ng.startsAt, endsAt: ng.endsAt, surfaces: ng.surfaces });
      return { data: grStaff(ng) };
    });
    api.post<{ Params: { id: string } }>('/api/greetings/:id/unpublish', async (req) => {
      const u = req.user!; need(u, 'greetings.publish'); const g = await grOf(req.params.id);
      const ng = await greetings.setStatus(g.id, ['PUBLISHED'], 'UNPUBLISHED', u.id).catch(grErr);
      await greetings.audit(g.id, u.id, 'UNPUBLISHED', {}); return { data: grStaff(ng) };
    });
    // ===================== Storage Manager (super admin only) =====================
    // Cross-record view of managed uploads, largest first. Deletes only manifest-listed files inside the upload root,
    // clears every reference to them in one go (after the super admin confirmed the exact place count), keeps an audit
    // row forever, and logs customer-safe timeline lines. No automatic / age / orphan-scan deletion exists.
    const saOnly = (u: User) => { if (u.role !== 'SUPER_ADMIN') throw new Forbidden('Only the super admin can manage storage'); };
    type Place = { kind: string; ref: string | null; recordId: string | null; customerVisible?: boolean; href?: string | null };
    const MARKETPLACE_OWNERS = new Set(['PRODUCT', 'BANNER', 'GREETING', 'TRENDING_VIDEO']);
    const bannerIsLive = (rec: any, now: number) => {
      if (!rec || rec.active === false || rec.active === 0 || rec.active === 'false') return false;
      const start = rec.starts_at ? Date.parse(rec.starts_at) : NaN;
      const end = rec.ends_at ? Date.parse(rec.ends_at) : NaN;
      if (Number.isFinite(start) && start > now) return false;
      if (Number.isFinite(end) && end <= now) return false;
      return true;
    };
    const storageCtx = async () => {
      const leadRows = await o.db.all('SELECT id, lead_ref, source_channel FROM leads') as any[];
      const leadsM = new Map(leadRows.map((r) => [String(r.id), r.lead_ref as string | null]));
      const catalogLeadIds = new Set(leadRows.filter((r) => String(r.source_channel ?? '') === 'CATALOG').map((r) => String(r.id)));
      const qM = new Map((await o.db.all('SELECT id, lead_id FROM quotes')).map((r: any) => [qKey(r.id), { id: r.id as string, leadId: r.lead_id as string }]));
      const srM = new Map((await o.db.all('SELECT id, ref, deleted_at FROM shipping_requests')).map((r: any) => [srKey(r.id), { id: r.id as string, ref: r.ref as string, deleted: !!r.deleted_at }]));
      const srf = new Map((await o.db.all('SELECT request_id, file_id, customer_visible FROM shipping_request_files')).map((r: any) => [`${srKey(r.request_id)}/${r.file_id}`, !!r.customer_visible]));
      const grM = new Map((await o.db.all('SELECT id, name, status, image_desktop, image_mobile FROM greetings')).map((r: any) => [grKey(r.id), r]));
      const prM = new Map((await o.db.all('SELECT id, title, slug, status FROM products')).map((r: any) => [r.id as string, r]));
      const prFiles = new Map((await o.db.all('SELECT product_id, file_id, is_cover FROM product_images')).map((r: any) => [`${r.product_id}/${r.file_id}`, !!r.is_cover]));
      const bnM = new Map((await o.db.all('SELECT id, alt_text, file_id, mobile_file_id, active, starts_at, ends_at FROM banner_slides')).map((r: any) => [r.id as string, r]));
      const tvM = new Map((await o.db.all('SELECT id, title, video_file_id, poster_file_id, active FROM trending_videos')).map((r: any) => [r.id as string, r]));
      const now = Date.now();
      const staffLeads = '/app#/leads';
      return (f: StoredFile): { places: Place[]; blocked: string | null; record: string | null; marketplace: boolean } => {
        const places: Place[] = [];
        if (f.owner === 'LEAD') {
          const ok = leadsM.has(f.key);
          const catalog = catalogLeadIds.has(f.key);
          places.push({ kind: !ok ? 'NO_RECORD' : catalog ? 'CATALOG_ENQUIRY' : 'LEAD_ATTACHMENT', ref: leadsM.get(f.key) ?? null, recordId: ok ? f.key : null, href: ok ? staffLeads : null });
          return { places, blocked: null, record: ok ? f.key : null, marketplace: catalog };
        }
        if (f.owner === 'QUOTE') {
          const q = qM.get(f.key); if (!q) return { places: [{ kind: 'NO_RECORD', ref: null, recordId: null }], blocked: null, record: null, marketplace: false };
          places.push({ kind: 'QUOTE_FILE', ref: leadsM.get(q.leadId) ?? null, recordId: q.id, href: staffLeads });
          if (/^image\/(png|jpe?g)$/.test(f.mime)) places.push({ kind: 'QUOTE_PDF_PHOTO', ref: leadsM.get(q.leadId) ?? null, recordId: q.id, href: staffLeads });
          return { places, blocked: null, record: q.id, marketplace: false };
        }
        if (f.owner === 'SHIPPING') {
          const r = srM.get(f.key); if (!r) return { places: [{ kind: 'NO_RECORD', ref: null, recordId: null }], blocked: null, record: null, marketplace: false };
          const vis = srf.get(`${f.key}/${f.id}`);
          if (r.deleted) { places.push({ kind: 'DELETED_SHIPPING_FILE', ref: r.ref, recordId: r.id, href: '/app#/shipping' }); return { places, blocked: null, record: r.id, marketplace: false }; }
          places.push({ kind: 'SHIPPING_FILE', ref: r.ref, recordId: r.id, customerVisible: !!vis, href: '/app#/shipping' });
          if (vis) places.push({ kind: 'CUSTOMER_PORTAL', ref: r.ref, recordId: r.id, customerVisible: true, href: '/app#/shipping' });
          return { places, blocked: null, record: r.id, marketplace: false };
        }
        if (f.owner === 'PRODUCT' || f.key.startsWith('p_')) {
          const id = f.key.startsWith('p_') ? f.key.slice(2) : f.key;
          const rec = prM.get(id);
          if (!rec) return { places: [{ kind: 'NO_RECORD', ref: null, recordId: null }], blocked: null, record: null, marketplace: true };
          const linked = prFiles.has(`${id}/${f.id}`);
          const cover = !!prFiles.get(`${id}/${f.id}`);
          const href = rec.status === 'PUBLISHED' && rec.slug ? `/p/${encodeURIComponent(rec.slug as string)}` : '/app#/products';
          places.push({ kind: !linked ? 'PRODUCT_UNUSED' : cover ? 'PRODUCT_COVER' : 'PRODUCT_IMAGE', ref: rec.title as string, recordId: rec.id as string, href });
          return { places, blocked: rec.status === 'PUBLISHED' && linked ? 'published_product' : null, record: rec.id as string, marketplace: true };
        }
        if (f.owner === 'TRENDING_VIDEO') {
          // Reel files are managed from the Trending videos page (delete the reel there); only leftovers may go here.
          const rec = tvM.get(f.key.slice(3));
          if (!rec) return { places: [{ kind: 'NO_RECORD', ref: null, recordId: null }], blocked: null, record: null, marketplace: true };
          const kind = rec.video_file_id === f.id ? 'TRENDING_VIDEO' : rec.poster_file_id === f.id ? 'TRENDING_POSTER' : 'TRENDING_UNUSED';
          places.push({ kind, ref: (rec.title as string) || 'Trending video', recordId: rec.id as string, href: '/app#/videos' });
          return { places, blocked: kind === 'TRENDING_UNUSED' ? null : 'trending_video', record: rec.id as string, marketplace: true };
        }
        if (f.owner === 'BANNER' || f.key.startsWith('bn_')) {
          const id = f.key.startsWith('bn_') ? f.key.slice(3) : f.key;
          const rec = bnM.get(id);
          if (!rec) return { places: [{ kind: 'NO_RECORD', ref: null, recordId: null }], blocked: null, record: null, marketplace: true };
          const kind = rec.file_id === f.id ? 'BANNER_DESKTOP' : rec.mobile_file_id === f.id ? 'BANNER_MOBILE' : 'BANNER_UNUSED';
          const live = kind !== 'BANNER_UNUSED' && bannerIsLive(rec, now);
          places.push({ kind, ref: (rec.alt_text as string) || 'Banner', recordId: rec.id as string, href: live ? '/' : '/app#/banners' });
          return { places, blocked: live ? 'live_banner' : null, record: rec.id as string, marketplace: true };
        }
        const g = grM.get(f.key); if (!g) return { places: [{ kind: 'NO_RECORD', ref: null, recordId: null }], blocked: null, record: null, marketplace: f.owner === 'GREETING' };
        if (g.image_desktop === f.id) places.push({ kind: 'GREETING_DESKTOP', ref: g.name, recordId: g.id, href: '/app#/greetings' });
        if (g.image_mobile === f.id) places.push({ kind: 'GREETING_MOBILE', ref: g.name, recordId: g.id, href: '/app#/greetings' });
        if (!places.length) places.push({ kind: 'GREETING_UNUSED', ref: g.name, recordId: g.id, href: '/app#/greetings' });
        const used = places.some((p) => p.kind !== 'GREETING_UNUSED');
        return { places, blocked: g.status === 'PUBLISHED' && used ? 'published_greeting' : null, record: g.id, marketplace: true };
      };
    };
    api.get<{ Querystring: Record<string, string | undefined> }>('/api/storage', async (req) => {
      saOnly(req.user!);
      const q = req.query, all = inventory(uploads.root), ctx = await storageCtx();
      const ownerOk = ['LEAD', 'QUOTE', 'SHIPPING', 'GREETING', 'PRODUCT', 'BANNER', 'TRENDING_VIDEO', 'MARKETPLACE'];
      const type = ['image', 'video', 'document'].includes(q.type ?? '') ? q.type : null, owner = ownerOk.includes(q.owner ?? '') ? q.owner : null;
      const search = String(q.q ?? '').trim().toLowerCase().slice(0, 100);
      // Upload age: from the file's recorded upload time only (server clock). Unknown/invalid/future times never count as old.
      let days: number | null = null;
      if (q.olderThanDays != null && q.olderThanDays !== '') {
        if (!/^\d{1,5}$/.test(q.olderThanDays) || Number(q.olderThanDays) < 1 || Number(q.olderThanDays) > 3650) throw Object.assign(new Error('Days must be a whole number from 1 to 3650'), { status: 400, appCode: 'invalid' });
        days = Number(q.olderThanDays);
      }
      const now = Date.now(), cutoff = days != null ? now - days * 86_400_000 : null;
      const uploadedAt = (f: StoredFile) => { const t = Date.parse(f.createdAt); return Number.isFinite(t) && t <= now ? t : null; };
      const unknownAge = all.filter((f) => uploadedAt(f) == null).length;
      const rows = all.map((f) => { const t = uploadedAt(f); return { ...f, ...ctx(f), ageDays: t == null ? null : Math.floor((now - t) / 86_400_000) }; })
        .filter((f) => (cutoff == null || (uploadedAt(f) ?? Infinity) < cutoff))
        .filter((f) => (!type || f.type === type)
          && (!owner || (owner === 'MARKETPLACE' ? f.marketplace : f.owner === owner))
          && (!search || f.name.toLowerCase().includes(search) || f.places.some((p) => (p.ref ?? '').toLowerCase().includes(search))))
        .sort((a, b) => b.size - a.size || a.key.localeCompare(b.key) || a.id.localeCompare(b.id));
      const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200), offset = Math.max(Number(q.offset) || 0, 0);
      const annotated = all.map((f) => ({ f, c: ctx(f) }));
      const byType: Record<string, { files: number; bytes: number }> = {};
      const byOwner: Record<string, { files: number; bytes: number }> = {};
      for (const { f } of annotated) {
        const t = (byType[f.type] ??= { files: 0, bytes: 0 }); t.files++; t.bytes += f.size;
        const ow = (byOwner[f.owner] ??= { files: 0, bytes: 0 }); ow.files++; ow.bytes += f.size;
      }
      const market = annotated.filter((x) => x.c.marketplace);
      let disk: ReturnType<typeof diskOf> | null = null; try { disk = diskOf(uploads.root); } catch { /* unsupported fs */ }
      return { data: {
        disk, uploads: { files: all.length, bytes: all.reduce((n, f) => n + f.size, 0), missing: all.filter((f) => f.missing).length, byType, byOwner,
          marketplace: { files: market.length, bytes: market.reduce((n, x) => n + x.f.size, 0) } },
        total: rows.length, totalBytes: rows.reduce((n, f) => n + f.size, 0), offset, limit, items: rows.slice(offset, offset + limit),
        serverTime: new Date(now).toISOString(), olderThanDays: days, cutoff: cutoff != null ? new Date(cutoff).toISOString() : null, unknownAge,
      } };
    });
    api.get<{ Params: { key: string; fid: string } }>('/api/storage/files/:key/:fid', async (req, reply) => {
      saOnly(req.user!); const { key, fid } = req.params;
      if (!KEY_RE.test(key) || !FILE_RE.test(fid)) throw notFound();
      const f = uploads.file(key, fid); if (!f) throw notFound();
      const inline = /^(image\/(png|jpeg|webp)|application\/pdf|video\/(mp4|webm))$/.test(f.meta.mime);
      return reply.header('content-type', f.meta.mime).header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename="${f.meta.name.replace(/[^\w.\- ]/g, '_')}"`)
        .header('cache-control', 'private, no-store').header('x-content-type-options', 'nosniff').header('content-security-policy', "default-src 'none'; sandbox").send(createReadStream(f.path));
    });
    api.post<{ Body: { items?: { key?: unknown; id?: unknown; size?: unknown; places?: unknown }[]; confirm?: unknown; reason?: unknown } }>('/api/storage/delete', async (req) => {
      const u = req.user!; saOnly(u); const b = req.body ?? {};
      if (b.confirm !== true) throw Object.assign(new Error('Please confirm: deleting files is permanent'), { status: 400, appCode: 'confirm' });
      const items = Array.isArray(b.items) ? b.items.slice(0, 100) : []; if (!items.length) throw bad('Choose at least one file');
      const reason = String(b.reason ?? '').trim().slice(0, 300) || null;
      const results: { key: string; id: string; ok: boolean; code?: string; freed?: number }[] = [];
      for (const it of items) {
        const key = String(it.key ?? ''), id = String(it.id ?? '');
        const fail = (code: string) => results.push({ key, id, ok: false, code });
        if (!KEY_RE.test(key) || !FILE_RE.test(id)) { fail('invalid'); continue; }
        const f = inventory(uploads.root).find((x) => x.key === key && x.id === id); // fresh, per item
        if (!f) { fail('not_found'); continue; }
        const c = (await storageCtx())(f);
        // The super admin confirmed a specific size + number of places; anything changed since → refuse and refresh.
        if (Number(it.size) !== f.size || Number(it.places) !== c.places.length) { fail('stale'); continue; }
        if (c.blocked) { fail(c.blocked); continue; }
        try {
          if (f.owner === 'GREETING' && c.record) {
            const n = await o.db.run("UPDATE greetings SET image_desktop = CASE WHEN image_desktop = ? THEN NULL ELSE image_desktop END, image_mobile = CASE WHEN image_mobile = ? THEN NULL ELSE image_mobile END, updated_by = ?, updated_at = now() WHERE id = ? AND status <> 'PUBLISHED'", id, id, u.id, c.record);
            if (!n && c.places.some((p) => p.kind !== 'GREETING_UNUSED')) { fail('published_greeting'); continue; } // published in the meantime
          }
          if (f.owner === 'SHIPPING' && c.record) await o.db.run('DELETE FROM shipping_request_files WHERE request_id = ? AND file_id = ?', c.record, id);
          if ((f.owner === 'PRODUCT' || key.startsWith('p_')) && c.record) {
            await o.db.run('DELETE FROM product_images WHERE product_id = ? AND file_id = ?', c.record, id);
            const left = await o.db.all('SELECT file_id FROM product_images WHERE product_id = ? ORDER BY sort, created_at', c.record) as { file_id: string }[];
            const covers = await o.db.all('SELECT file_id FROM product_images WHERE product_id = ? AND is_cover = true', c.record) as { file_id: string }[];
            if (left.length && !covers.length) await o.db.run('UPDATE product_images SET is_cover = true WHERE product_id = ? AND file_id = ?', c.record, left[0].file_id);
            await o.db.run('INSERT INTO product_audit (product_id, by_user, action, before, after) VALUES (?,?,?,?,?)', c.record, u.id, 'IMAGE_DELETE', JSON.stringify({ fileId: id, storage: true }), null);
          }
          if ((f.owner === 'BANNER' || key.startsWith('bn_')) && c.record) {
            const rec = await o.db.get('SELECT id, active, starts_at, ends_at, file_id, mobile_file_id FROM banner_slides WHERE id = ?', c.record) as any;
            const used = rec && (rec.file_id === id || rec.mobile_file_id === id);
            if (used && bannerIsLive(rec, Date.now())) { fail('live_banner'); continue; }
            await o.db.run('UPDATE banner_slides SET file_id = CASE WHEN file_id = ? THEN NULL ELSE file_id END, mobile_file_id = CASE WHEN mobile_file_id = ? THEN NULL ELSE mobile_file_id END, updated_at = now() WHERE id = ?', id, id, c.record);
          }
          const rest = uploads.remove(key, id); if (!rest) { fail('not_found'); continue; }
          if (f.owner === 'LEAD' || f.owner === 'QUOTE') await mediaSync(key, rest);
          await o.db.run('INSERT INTO storage_deletions (owner_key, file_id, name, mime, size, places, by_user, reason) VALUES (?,?,?,?,?,?,?,?)', key, id, f.name, f.mime, f.size, JSON.stringify(c.places), u.id, reason);
          if (f.owner === 'LEAD' && c.record) await ev(c.record, 'MEDIA_REMOVED', u, { name: f.name, storage: true });
          if (f.owner === 'QUOTE' && c.record) { const q = await quotes.get(c.record); if (q) await ev(q.leadId, 'MEDIA_REMOVED', u, { quote: true, storage: true }); }
          if (f.owner === 'SHIPPING' && c.record) {
            const vis = c.places.some((p) => p.customerVisible);
            await srs.log(c.record, 'FILE_REMOVED', srActor(u), { fileId: id, storage: true }, undefined, vis ? 'A file was removed by Source Easy' : null);
            const r = await srs.get(c.record); if (r) await srLive(r);
          }
          if (f.owner === 'GREETING' && c.record) await greetings.audit(c.record, u.id, 'IMAGE_DELETED', { storage: true, fileId: id });
          results.push({ key, id, ok: true, freed: f.size });
        } catch (e) { app.log.error({ err: e }, 'storage delete failed'); fail('error'); }
      }
      return { data: { results, freed: results.reduce((n, r) => n + (r.freed ?? 0), 0) } };
    });
    api.get('/api/storage/deletions', async (req) => { saOnly(req.user!); return { data: await o.db.all('SELECT owner_key, file_id, name, mime, size, places, by_user, reason, at FROM storage_deletions ORDER BY id DESC LIMIT 200') }; });

    api.delete<{ Params: { id: string } }>('/api/greetings/:id', async (req, reply) => {
      const u = req.user!; need(u, 'greetings.manage'); const g = await grOf(req.params.id);
      if (g.status === 'PUBLISHED') throw Object.assign(new Error('Unpublish this greeting before deleting it'), { status: 409, appCode: 'published' });
      await greetings.remove(g.id); uploads.removeAll(grKey(g.id)); await greetings.audit(g.id, u.id, 'DELETED', { name: g.name });
      return reply.code(204).send();
    });
    // Delivery. Public: website only. Portal (token): PORTAL web or APP. Drafts / unpublished / outside the window are never returned.
    const feed = async (surface: string, base: string) => (await greetings.live(surface)).map((g) => greetingDto(g, base));
    app.get<{ Querystring: { surface?: string } }>('/api/public/greetings', async (req, reply) => {
      if ((req.query?.surface ?? 'PUBLIC').toUpperCase() !== 'PUBLIC') return reply.code(400).send({ error: 'Only the PUBLIC surface is public' });
      return reply.header('cache-control', 'public, max-age=60').send({ data: await feed('PUBLIC', '/api/public/greetings'), at: new Date().toISOString() });
    });
    app.get<{ Params: { id: string; kind: string } }>('/api/public/greetings/:id/image/:kind', async (req, reply) => {
      const g = await greetings.get(req.params.id);
      if (!g || !g.surfaces.includes('PUBLIC') || !(await greetings.isLive(g.id))) return reply.code(404).send({ error: 'Not found' });
      const f = grImage(g, req.params.kind); if (!f) return reply.code(404).send({ error: 'Not found' });
      return sendImg(reply, f, 'public, max-age=300');
    });
    api.get<{ Querystring: { surface?: string } }>('/api/portal/greetings', async (req, reply) => {
      const s = String(req.query?.surface ?? 'PORTAL').toUpperCase(); if (s !== 'PORTAL' && s !== 'APP') throw bad('Surface must be PORTAL or APP');
      return reply.header('cache-control', 'private, max-age=60').send({ data: await feed(s, '/api/portal/greetings'), at: new Date().toISOString() });
    });
    api.get<{ Params: { id: string; kind: string } }>('/api/portal/greetings/:id/image/:kind', async (req, reply) => {
      const g = await greetings.get(req.params.id);
      if (!g || !(g.surfaces.includes('PORTAL') || g.surfaces.includes('APP')) || !(await greetings.isLive(g.id))) throw notFound();
      const f = grImage(g, req.params.kind); if (!f) throw notFound();
      return sendImg(reply, f, 'private, max-age=300');
    });

    // ======================= Customer notification preferences / devices / outbox =======================
    api.get('/api/portal/me/notifications', async (req) => ({ data: { ...(await notifier.prefs(req.customer!.id)), emailAvailable: notifier.email.enabled, pushAvailable: notifier.push.enabled } }));
    api.put<{ Body: { email?: boolean; push?: boolean } }>('/api/portal/me/notifications', async (req) => {
      const b = req.body ?? {}, p: { email?: boolean; push?: boolean } = {};
      if (typeof b.email === 'boolean') p.email = b.email; if (typeof b.push === 'boolean') p.push = b.push;
      const n = await notifier.setPrefs(req.customer!.id, p); await portal.audit({ id: req.customer!.id, kind: 'CUSTOMER' }, 'NOTIFY_PREFS', req.customer!.customerId, n);
      return { data: { ...n, emailAvailable: notifier.email.enabled, pushAvailable: notifier.push.enabled } };
    });
    /** Customer app registers its FCM token (separate from staff device tokens). */
    api.post<{ Body: { token?: string; platform?: string } }>('/api/portal/me/devices', async (req, reply) => {
      try { await notifier.registerDevice(req.customer!.id, String(req.body?.token ?? ''), req.body?.platform); } catch { throw bad('Invalid token'); }
      return reply.code(204).send();
    });
    api.delete<{ Body: { token?: string } }>('/api/portal/me/devices', async (req, reply) => { await notifier.unregisterDevice(req.customer!.id, req.body?.token ? String(req.body.token) : undefined); return reply.code(204).send(); });
    /** Super admin: what would have been sent (status / reason only; nothing goes out unless an adapter is configured). */
    api.get('/api/notification-outbox', async (req) => {
      if (req.user!.role !== 'SUPER_ADMIN') throw new Forbidden('Super admin only');
      return { data: { email: notifier.email.enabled, push: notifier.push.enabled, rows: (await notifier.list()).map((r) => ({ id: r.id, channel: r.channel, template: r.template, reference: r.vars.reference, label: r.vars.label, status: r.status, reason: r.reason, createdAt: r.createdAt, processedAt: r.processedAt })) } };
    });

    api.get<{ Params: { kind: string } }>('/api/export/:kind', async (req, reply) => {
      const kind = req.params.kind.replace(/\.csv$/, ''), path = EXPORTS[kind];
      if (!path) throw Object.assign(new Error('Unknown export'), { status: 404 });
      const r = await app.inject({ method: 'GET', url: path, headers: { authorization: req.headers.authorization ?? '' } });
      if (r.statusCode !== 200) return reply.code(r.statusCode).send(r.json());
      const rows = (r.json().data ?? []) as Rec[], skip = new Set(['files', 'sla', 'rejection', 'canEdit']);
      const cols = [...new Set(rows.flatMap((x) => Object.keys(x)))].filter((c) => !skip.has(c));
      const csv = [cols.join(','), ...rows.map((x) => cols.map((c) => cell(x[c])).join(','))].join('\r\n');
      return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="source-easy-${kind}-${new Date().toISOString().slice(0, 10)}.csv"`)
        .header('cache-control', 'no-store').send('\ufeff' + csv);
    });
  });

  // Public Android app download. Files live on a persistent volume, not in the web build.
  const APK = 'source-easy.apk';
  if (o.downloadsDir) {
    const dir = o.downloadsDir;
    app.get('/download/version.json', async (_req, reply) => {
      const f = join(dir, 'version.json');
      if (!existsSync(f)) return reply.code(404).send({ error: 'No app published yet' });
      const v = JSON.parse(readFileSync(f, 'utf8'));
      const apk = join(dir, APK);
      return reply.header('cache-control', 'no-cache').send({ ...v, size: existsSync(apk) ? statSync(apk).size : v.size ?? null, url: `/download/${APK}` });
    });
    app.get(`/download/${APK}`, async (_req, reply) => {
      const f = join(dir, APK);
      if (!existsSync(f)) return reply.code(404).send({ error: 'No app published yet' });
      return reply
        .header('content-type', 'application/vnd.android.package-archive')
        .header('content-disposition', `attachment; filename="${APK}"`)
        .header('content-length', statSync(f).size)
        .header('cache-control', 'no-cache')
        .header('x-content-type-options', 'nosniff')
        .send(createReadStream(f));
    });
  }

  // Customer app (in.sourceeasy.customer): its own manifest + APK under downloads/customer/, never mixed with the staff app.
  if (o.downloadsDir) {
    const cdir = join(o.downloadsDir, 'customer'), CAPK = 'source-easy-customer.apk';
    app.get('/download/customer/version.json', async (_req, reply) => {
      const f = join(cdir, 'version.json');
      if (!existsSync(f)) return reply.code(404).send({ error: 'No app published yet' });
      const v = JSON.parse(readFileSync(f, 'utf8')); const apk = join(cdir, CAPK);
      return reply.header('cache-control', 'no-cache').send({ version: v.version, build: v.build, sha256: v.sha256, minBuild: v.minBuild ?? null, notes: v.notes ?? null,
        size: existsSync(apk) ? statSync(apk).size : v.size ?? null, url: `/download/${CAPK}` });
    });
    app.get(`/download/${CAPK}`, async (_req, reply) => {
      const f = join(cdir, CAPK);
      if (!existsSync(f)) return reply.code(404).send({ error: 'No app published yet' });
      return reply.header('content-type', 'application/vnd.android.package-archive').header('content-disposition', `attachment; filename="${CAPK}"`)
        .header('content-length', statSync(f).size).header('cache-control', 'no-cache').header('x-content-type-options', 'nosniff').send(createReadStream(f));
    });
  }

  registerCatalogSeo(app, catalogDeps, o.webDir);

  app.all('/api/*', async (_r, reply) => reply.code(404).send({ error: 'Not found' }));

  // Find a supplier was retired; keep old links working.
  for (const path of ['/find-supplier', '/find-supplier/']) {
    app.get(path, async (_req, reply) => reply.redirect('/source-a-product', 301));
  }

  if (o.webDir && existsSync(o.webDir)) {
    await app.register(fastifyStatic, { root: o.webDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => (req.method === 'GET' ? reply.sendFile('index.html') : reply.code(404).send({ error: 'Not found' })));
  }
  return app;
}
