/**
 * Staff presence for the customer support desk ("Online" only when someone is really there).
 *
 * Redis keys (all with a TTL, so a crashed browser or phone simply drops off):
 *   se:presence:seen:<userId>  → "1", TTL 120 s. Refreshed by the staff live stream (every ping), the web app heartbeat and the
 *                                 Available/Away toggle. Missing = not connected.
 *   se:presence:away:<userId>  → "manual" (TTL 16 h, set by the Away toggle) or "auto" (TTL 150 s, kept alive by idle heartbeats
 *                                 from the web app; the user came back as soon as an active heartbeat clears it).
 *
 * A person counts as available when they are connected, not away, and can use the Customer support inbox (never China,
 * never suppliers: the caller supplies only those ids). The public answer is a single boolean: no names, no counts.
 */
import type { Bus } from './bus.js';
import type { Db } from './db.js';

export const PRESENCE_SEEN_TTL = 75;
export const PRESENCE_MANUAL_AWAY_TTL = 16 * 3600;
export const PRESENCE_AUTO_AWAY_TTL = 150;
export const PUBLIC_ONLINE_CACHE_MS = 10_000;

const seenKey = (id: string) => `se:presence:seen:${id}`;
const awayKey = (id: string) => `se:presence:away:${id}`;

export type PresenceState = 'available' | 'away' | 'offline';

export class Presence {
  private cache: { at: number; online: boolean } | null = null;
  private last = false; // nobody is connected when the server starts; the first staff connection announces Online
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Fired when the desk flips between Online and Offline (customers' widgets and apps learn it within seconds, not on their next poll). */
  onChange?: (online: boolean) => void;
  constructor(private bus: Bus, private supportStaffIds: () => Promise<string[]>) {}

  /** The user has a live connection or sent a heartbeat. `active:false` = idle (auto-away); `active:true` clears auto-away. */
  async touch(userId: string, opts: { active?: boolean } = {}) {
    await this.bus.set(seenKey(userId), '1', PRESENCE_SEEN_TTL);
    if (opts.active === false) {
      if ((await this.bus.get(awayKey(userId))) !== 'manual') await this.bus.set(awayKey(userId), 'auto', PRESENCE_AUTO_AWAY_TTL);
    } else if (opts.active === true) {
      if ((await this.bus.get(awayKey(userId))) === 'auto') await this.bus.del(awayKey(userId));
    }
    this.cache = null;
    void this.check().catch(() => undefined);
  }

  async setAway(userId: string, away: boolean) {
    if (away) await this.bus.set(awayKey(userId), 'manual', PRESENCE_MANUAL_AWAY_TTL);
    else await this.bus.del(awayKey(userId));
    await this.bus.set(seenKey(userId), '1', PRESENCE_SEEN_TTL);
    this.cache = null;
    await this.check().catch(() => undefined); // an Available / Away tap is announced before the request returns
  }

  /** Recompute (bypassing the cache) and announce a change. */
  async check() {
    const online = await this.compute();
    this.cache = { at: Date.now(), online };
    if (this.last === online) return;
    this.last = online;
    try { this.onChange?.(online); } catch { /* listeners must not break presence */ }
  }
  /** Notices staff who vanished (closed tab / dead phone: their TTL ran out) without anyone calling in. */
  start(everyMs = 5000) { if (this.timer) return; this.timer = setInterval(() => void this.check().catch(() => undefined), everyMs); this.timer.unref?.(); }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  async stateOf(userId: string): Promise<{ state: PresenceState; away: 'manual' | 'auto' | null }> {
    const away = (await this.bus.get(awayKey(userId))) as 'manual' | 'auto' | null;
    const seen = await this.bus.get(seenKey(userId));
    if (away) return { state: 'away', away };
    return { state: seen ? 'available' : 'offline', away: null };
  }

  /** True when at least one eligible, connected, non-away staff member exists. Cached for a few seconds. */
  async anyOnline(): Promise<boolean> {
    const now = Date.now();
    if (this.cache && now - this.cache.at < PUBLIC_ONLINE_CACHE_MS) return this.cache.online;
    const online = await this.compute();
    this.cache = { at: now, online };
    return online;
  }
  private async compute() {
    try {
      for (const id of await this.supportStaffIds()) {
        if ((await this.stateOf(id)).state === 'available') return true;
      }
    } catch { /* treat as offline */ }
    return false;
  }
}

/**
 * Customer presence for the support desk. A customer is "online" while their portal tab or app is open and sending a
 * heartbeat (every ~30 s; the key lives 75 s, so a closed tab drops off by itself). The last heartbeat time is stored.
 * Keyed by the authenticated customer id: staff look it up by customer, never by anything the customer typed.
 */
export const CUSTOMER_SEEN_TTL = 75;
const cSeenKey = (customerId: string) => `se:presence:customer:${customerId}`;
export class CustomerPresence {
  private online = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  onChange?: (customerId: string, online: boolean) => void;
  constructor(private bus: Bus, private db: Db) {}

  async beat(customerId: string, customerUserId: string) {
    await this.bus.set(cSeenKey(customerId), '1', CUSTOMER_SEEN_TTL);
    await this.db.run('UPDATE customer_users SET last_seen_at = now() WHERE id = ?', customerUserId);
    if (!this.online.has(customerId)) { this.online.add(customerId); try { this.onChange?.(customerId, true); } catch { /* ignore */ } }
  }
  /** Announce customers whose heartbeat stopped. */
  async sweep() {
    for (const id of [...this.online]) {
      if (await this.bus.get(cSeenKey(id))) continue;
      this.online.delete(id);
      try { this.onChange?.(id, false); } catch { /* ignore */ }
    }
  }
  start(everyMs = 10_000) { if (this.timer) return; this.timer = setInterval(() => void this.sweep().catch(() => undefined), everyMs); this.timer.unref?.(); }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  async statuses(ids: string[]): Promise<Record<string, { online: boolean; lastSeenAt: string | null }>> {
    const out: Record<string, { online: boolean; lastSeenAt: string | null }> = {};
    const uniq = [...new Set(ids.filter(Boolean))].slice(0, 100);
    if (!uniq.length) return out;
    const rows = await this.db.all(`SELECT customer_id, max(last_seen_at) AS t FROM customer_users WHERE customer_id IN (${uniq.map(() => '?').join(',')}) GROUP BY customer_id`, ...uniq);
    const seen = new Map<string, string | null>(rows.map((r: any) => [String(r.customer_id), r.t ? new Date(r.t).toISOString() : null]));
    for (const id of uniq) out[id] = { online: !!(await this.bus.get(cSeenKey(id))), lastSeenAt: seen.get(id) ?? null };
    return out;
  }
}
