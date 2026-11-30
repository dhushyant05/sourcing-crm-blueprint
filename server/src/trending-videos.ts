/**
 * Trending videos ("reels"): short vertical videos that each link to one marketplace product.
 * Public feed = active reels whose product is PUBLISHED and not deleted, with only the fields the public product
 * card already shows (title, slug, public price, MOQ, cover). No supplier identity, factory cost or China-side data.
 * Staff CRUD: super admin, or anyone holding `catalog.videos` (Marketplace Team by default).
 * Files are kept in the upload store under `tv_<id>`: the original video (never re-encoded) and an optional poster
 * (re-encoded to WebP, metadata stripped).
 */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { closeSync, createReadStream, fstatSync, openSync, readSync } from 'node:fs';
import sharp from 'sharp';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from './db.js';
import type { User } from './users.js';
import type { PermStore } from './permissions.js';
import type { Attachment, Staged, UploadStore } from './uploads.js';
import { CatalogStore, publicView } from './catalog.js';

export const TV_MAX_BYTES = 50 * 1024 * 1024;
export const TV_MAX_SECONDS = 60;
/** Small tolerance for encoder rounding (a "60 s" phone clip is often 60.0x s). */
const TV_SECONDS_SLACK = 1.5;
export const TV_MAX_POSTER_BYTES = 10 * 1024 * 1024;
export const TV_MAX_LIVE = 30;
const TV_MIMES = new Set(['video/mp4', 'video/webm']);
export const tvKey = (id: string) => `tv_${id}`;

export interface TrendingDeps {
  db: Db;
  uploads: UploadStore;
  perms: PermStore;
  secret: string;
  mediaSync?: (key: string, list: Attachment[]) => Promise<void>;
  readMultipart: (req: FastifyRequest, maxFiles: number) => Promise<{ fields: Record<string, string>; files: Staged[]; err: { status: number; error: string; code: string } | null }>;
}

class TvError extends Error { constructor(msg: string, public status = 400, public appCode?: string) { super(msg); } }
const bad = (m: string, s = 400, c?: string): never => { throw new TvError(m, s, c); };

export function canManageVideos(perms: PermStore, u: User) { return u.role === 'SUPER_ADMIN' || perms.can(u, 'catalog.videos'); }

/**
 * Duration of an ISO-BMFF (mp4/m4v) file from moov/mvhd, reading only box headers (never the whole file).
 * Returns null when it cannot be found (the client-reported duration is used as a fallback then).
 */
export function mp4DurationSec(path: string): number | null {
  let fd: number;
  try { fd = openSync(path, 'r'); } catch { return null; }
  try {
    const readAt = (pos: number, len: number) => { const b = Buffer.alloc(len); const n = readSync(fd, b, 0, len, pos); return b.subarray(0, n); };
    const walk = (start: number, end: number, want: string): { body: number; end: number } | null => {
      let pos = start, guard = 0;
      while (pos + 8 <= end && guard++ < 10000) {
        const h = readAt(pos, 16); if (h.length < 8) return null;
        let sz = h.readUInt32BE(0); const type = h.toString('latin1', 4, 8); let body = pos + 8;
        if (sz === 1) { if (h.length < 16) return null; sz = Number(h.readBigUInt64BE(8)); body = pos + 16; }
        else if (sz === 0) sz = end - pos;
        if (sz < 8) return null;
        if (type === want) return { body, end: Math.min(pos + sz, end) };
        pos += sz;
      }
      return null;
    };
    const moov = walk(0, fstatSync(fd).size, 'moov'); if (!moov) return null;
    const mvhd = walk(moov.body, moov.end, 'mvhd'); if (!mvhd) return null;
    const b = readAt(mvhd.body, 32); if (b.length < 20) return null;
    let timescale: number, duration: number;
    if (b[0] === 1) { if (b.length < 32) return null; timescale = b.readUInt32BE(20); duration = Number(b.readBigUInt64BE(24)); }
    else { timescale = b.readUInt32BE(12); duration = b.readUInt32BE(16); }
    if (!timescale || !Number.isFinite(duration)) return null;
    return Math.round((duration / timescale) * 100) / 100;
  } catch { return null; } finally { closeSync(fd); }
}

/** Signed, short-lived URL token so staff can preview inactive reels in a <video> tag (which cannot send a bearer). */
function previewSig(secret: string, id: string, fileId: string, exp: number) {
  return createHmac('sha256', secret).update(`trending-video-preview:v1:${id}:${fileId}:${exp}`).digest('base64url').slice(0, 32);
}
function previewOk(secret: string, id: string, fileId: string, exp: string | undefined, sig: string | undefined) {
  const e = Number(exp); if (!sig || !Number.isFinite(e) || e < Date.now() / 1000) return false;
  const want = Buffer.from(previewSig(secret, id, fileId, e)), got = Buffer.from(String(sig));
  return want.length === got.length && timingSafeEqual(want, got);
}

function streamFile(req: FastifyRequest, reply: FastifyReply, f: { meta: { mime: string }; path: string; size: number }, cache: string) {
  reply.header('content-type', f.meta.mime).header('cache-control', cache).header('accept-ranges', 'bytes')
    .header('cross-origin-resource-policy', 'cross-origin').header('content-disposition', 'inline');
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, f.size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), f.size - 1) : f.size - 1;
    if (start >= f.size || start > end) return reply.code(416).header('content-range', `bytes */${f.size}`).send();
    return reply.code(206).header('content-range', `bytes ${start}-${end}/${f.size}`).header('content-length', end - start + 1)
      .send(createReadStream(f.path, { start, end }));
  }
  return reply.header('content-length', f.size).send(createReadStream(f.path));
}

const clip = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n);
const truthy = (v: unknown) => v === true || v === 'true' || v === '1' || v === 1 || v === 'on';

async function processPoster(path: string) {
  try {
    return await sharp(path, { failOn: 'error' }).rotate().resize({ width: 720, height: 1280, fit: 'cover', position: 'attention', withoutEnlargement: false }).webp({ quality: 80 }).toBuffer();
  } catch { return bad('The cover image could not be read. Use a JPG, PNG or WebP photo.', 400, 'poster'); }
}

/** Public product fields for a reel card: exactly what the public product card already shows. */
async function publicProduct(store: CatalogStore, row: any, rates: any) {
  const v = await publicView(store, row, rates);
  const cover = (v.images as any[]).find((i) => i.cover) ?? (v.images as any[])[0] ?? null;
  return {
    id: v.id, slug: v.slug, title: v.title, price: v.price, moq: v.moq, unit: v.unit,
    clearance: v.clearance, clearancePrice: v.clearancePrice, clearanceDiscountPct: v.clearanceDiscountPct,
    isSample: v.isSample,
    image: cover ? { id: cover.id, url: cover.url ?? null, cardUrl: cover.cardUrl ?? null } : null,
  };
}

const LIVE_SQL = `SELECT v.* FROM trending_videos v JOIN products p ON p.id = v.product_id
  WHERE v.active = true AND p.status = 'PUBLISHED' AND p.deleted_at IS NULL
  ORDER BY v.sort, v.created_at DESC LIMIT ${TV_MAX_LIVE}`;

/** Public media fields for a live reel (no product card — the product page already has it). */
export function publicReelMedia(r: { id: string; title: string; duration_sec: unknown; video_mime: string; video_file_id: string; poster_file_id: string | null }) {
  return {
    id: r.id,
    title: r.title || '',
    durationSec: r.duration_sec != null ? Number(r.duration_sec) : null,
    mime: r.video_mime,
    videoUrl: `/api/public/trending-videos/${r.id}/video?v=${r.video_file_id}`,
    posterUrl: r.poster_file_id ? `/api/public/trending-videos/${r.id}/poster?v=${r.poster_file_id}` : null,
  };
}

/** Active, published-product reels linked to one product, in strip order. */
export async function liveReelsForProduct(db: Db, productId: string) {
  const rows = await db.all<any>(
    `SELECT v.* FROM trending_videos v JOIN products p ON p.id = v.product_id
     WHERE v.product_id = ? AND v.active = true AND p.status = 'PUBLISHED' AND p.deleted_at IS NULL
     ORDER BY v.sort, v.created_at DESC LIMIT ${TV_MAX_LIVE}`,
    productId,
  );
  return rows.map(publicReelMedia);
}

export function registerPublicTrendingVideos(app: FastifyInstance, deps: TrendingDeps) {
  const store = new CatalogStore(deps.db);
  app.get('/api/public/trending-videos', async (_req, reply) => {
    const rows = await deps.db.all<any>(LIVE_SQL);
    const rates = await store.rates();
    const data = [];
    for (const r of rows) {
      const p = await store.get(r.product_id);
      if (!p || p.status !== 'PUBLISHED' || p.deleted_at) continue;
      data.push({
        id: r.id, title: r.title || p.title, durationSec: r.duration_sec != null ? Number(r.duration_sec) : null, mime: r.video_mime,
        videoUrl: `/api/public/trending-videos/${r.id}/video?v=${r.video_file_id}`,
        posterUrl: r.poster_file_id ? `/api/public/trending-videos/${r.id}/poster?v=${r.poster_file_id}` : null,
        product: await publicProduct(store, p, rates),
      });
    }
    return reply.header('cache-control', 'public, max-age=30').send({ data });
  });
  const liveRow = async (id: string) => deps.db.get<any>(`SELECT v.* FROM trending_videos v JOIN products p ON p.id = v.product_id
    WHERE v.id = ? AND v.active = true AND p.status = 'PUBLISHED' AND p.deleted_at IS NULL`, id);
  app.get<{ Params: { id: string }; Querystring: { e?: string; s?: string } }>('/api/public/trending-videos/:id/video', async (req, reply) => {
    let r = await liveRow(req.params.id); let cache = 'public, max-age=86400';
    if (!r && req.query.s) {
      const any = await deps.db.get<any>('SELECT * FROM trending_videos WHERE id = ?', req.params.id);
      if (any && previewOk(deps.secret, any.id, any.video_file_id, req.query.e, req.query.s)) { r = any; cache = 'private, max-age=600'; }
    }
    if (!r) return reply.code(404).send({ error: 'Not found' });
    const f = deps.uploads.file(tvKey(r.id), r.video_file_id); if (!f) return reply.code(404).send({ error: 'Not found' });
    return streamFile(req, reply, f, cache);
  });
  app.get<{ Params: { id: string }; Querystring: { e?: string; s?: string } }>('/api/public/trending-videos/:id/poster', async (req, reply) => {
    let r = await liveRow(req.params.id); let cache = 'public, max-age=86400';
    if (!r && req.query.s) {
      const any = await deps.db.get<any>('SELECT * FROM trending_videos WHERE id = ?', req.params.id);
      if (any?.poster_file_id && previewOk(deps.secret, any.id, any.poster_file_id, req.query.e, req.query.s)) { r = any; cache = 'private, max-age=600'; }
    }
    if (!r?.poster_file_id) return reply.code(404).send({ error: 'Not found' });
    const f = deps.uploads.file(tvKey(r.id), r.poster_file_id); if (!f) return reply.code(404).send({ error: 'Not found' });
    return streamFile(req, reply, f, cache);
  });
}

export function registerStaffTrendingVideos(api: FastifyInstance, deps: TrendingDeps) {
  const store = new CatalogStore(deps.db);
  const need = (u: User) => { if (!canManageVideos(deps.perms, u)) bad('You do not have permission to manage trending videos', 403, 'forbidden'); };
  const signed = (id: string, fileId: string, kind: 'video' | 'poster') => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    return `/api/public/trending-videos/${id}/${kind}?v=${fileId}&e=${exp}&s=${previewSig(deps.secret, id, fileId, exp)}`;
  };
  const dto = async (r: any) => {
    const p = r.product_id ? await store.get(r.product_id, { includeDeleted: true }) : null;
    const productLive = !!p && p.status === 'PUBLISHED' && !p.deleted_at;
    return {
      id: r.id, title: r.title, sort: r.sort, active: !!r.active, durationSec: r.duration_sec != null ? Number(r.duration_sec) : null,
      mime: r.video_mime, size: Number(r.video_size ?? 0), createdAt: r.created_at, updatedAt: r.updated_at,
      productId: r.product_id ?? null,
      product: p ? { id: p.id, slug: p.slug, title: p.title, status: p.status, deleted: !!p.deleted_at } : null,
      live: !!r.active && productLive,
      videoUrl: signed(r.id, r.video_file_id, 'video'),
      posterUrl: r.poster_file_id ? signed(r.id, r.poster_file_id, 'poster') : null,
    };
  };
  const rowOf = async (id: string) => (await deps.db.get<any>('SELECT * FROM trending_videos WHERE id = ?', id)) ?? bad('Video not found', 404, 'not_found');
  const productOf = async (id: unknown) => {
    const pid = clip(id, 80); if (!pid) bad('Choose the product this video links to', 400, 'product');
    const p = await store.get(pid); if (!p || p.deleted_at) bad('That product was not found', 400, 'product');
    return p;
  };

  api.get('/api/trending-videos', async (req) => {
    need(req.user!);
    const rows = await deps.db.all<any>('SELECT * FROM trending_videos ORDER BY sort, created_at DESC');
    const data = []; for (const r of rows) data.push(await dto(r));
    return { data, limits: { maxBytes: TV_MAX_BYTES, maxSeconds: TV_MAX_SECONDS, maxLive: TV_MAX_LIVE, types: [...TV_MIMES] } };
  });

  /** Product picker: published (or any non-deleted, with ?all=1) catalog products by title. */
  api.get<{ Querystring: { q?: string; all?: string } }>('/api/trending-videos/products', async (req) => {
    need(req.user!);
    const { rows } = await store.listStaff({ q: clip(req.query.q, 80) || undefined, status: req.query.all === '1' ? undefined : 'PUBLISHED', limit: 20 });
    const data = [];
    for (const r of rows as any[]) {
      const imgs = await store.images(r.id) as any[];
      const cover = imgs.find((i) => i.isCover && i.kind === 'CARD') ?? imgs.find((i) => i.kind === 'CARD') ?? imgs[0];
      data.push({ id: r.id, slug: r.slug, title: r.title, status: r.status, imageUrl: cover && r.status === 'PUBLISHED' ? `/api/public/catalog/images/${r.id}/${cover.fileId}` : null });
    }
    return { data };
  });

  api.post('/api/trending-videos', async (req, reply) => {
    const u = req.user!; need(u);
    if (!req.isMultipart()) bad('Upload the video as multipart/form-data');
    const m = await deps.readMultipart(req, 2);
    if (m.err) return reply.code(m.err.status).send({ error: m.err.error, code: m.err.code });
    const video = m.files.filter((f) => f.mime.startsWith('video/'));
    const images = m.files.filter((f) => f.mime.startsWith('image/'));
    const fail = (msg: string, status = 400, code?: string) => { deps.uploads.discard(m.files); return bad(msg, status, code); };
    if (video.length !== 1) fail('Attach one video (MP4 or WebM)', 400, 'video');
    if (images.length > 1 || m.files.length > video.length + images.length) fail('Attach one video and at most one cover image', 400, 'files');
    const v = video[0];
    if (!TV_MIMES.has(v.mime)) fail('Videos must be MP4 or WebM', 415, 'type');
    if (v.size > TV_MAX_BYTES) fail(`Videos must be ${TV_MAX_BYTES / 1024 / 1024} MB or smaller`, 413, 'size');
    if (images[0] && images[0].size > TV_MAX_POSTER_BYTES) fail('Cover image must be 10 MB or smaller', 413, 'size');
    let product: any;
    try { product = await productOf(m.fields.productId); } catch (e) { deps.uploads.discard(m.files); throw e; }
    const measured = v.mime === 'video/mp4' ? mp4DurationSec(v.path) : null;
    const reported = Number(m.fields.durationSec);
    const duration = measured ?? (Number.isFinite(reported) && reported > 0 ? Math.round(reported * 100) / 100 : null);
    if (duration != null && duration > TV_MAX_SECONDS + TV_SECONDS_SLACK) fail(`Videos must be ${TV_MAX_SECONDS} seconds or shorter (this one is ${Math.round(duration)} s)`, 400, 'duration');
    let poster: Buffer | null = null;
    if (images[0]) { try { poster = await processPoster(images[0].path); } catch (e) { deps.uploads.discard(m.files); throw e; } }
    const id = randomUUID(), key = tvKey(id);
    const committed = deps.uploads.commit(key, [v], u.id);
    deps.uploads.discard(images);
    const vid = committed[committed.length - 1];
    let posterId: string | null = null;
    if (poster) { const s = deps.uploads.save(key, [{ name: 'poster.webp', mime: 'image/webp', data: poster }]); posterId = s.find((a) => a.name === 'poster.webp' && a.id !== vid.id)?.id ?? null; }
    const minSort = (await deps.db.get<{ n: number | null }>('SELECT min(sort)::int AS n FROM trending_videos'))?.n;
    const sort = minSort == null ? 0 : minSort - 1; // newest first by default
    await deps.db.run(`INSERT INTO trending_videos (id, title, product_id, video_file_id, video_mime, video_size, duration_sec, poster_file_id, sort, active, created_by, updated_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, id, clip(m.fields.title, 120), product.id, vid.id, v.mime, v.size, duration, posterId, sort,
      m.fields.active == null || m.fields.active === '' ? true : truthy(m.fields.active), u.id, u.id);
    await deps.mediaSync?.(key, deps.uploads.list(key));
    return reply.code(201).send({ data: await dto(await rowOf(id)) });
  });

  api.patch<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/trending-videos/:id', async (req) => {
    const u = req.user!; need(u);
    const cur = await rowOf(req.params.id);
    const b = req.body ?? {};
    const set: Record<string, unknown> = {};
    if (b.title !== undefined) set.title = clip(b.title, 120);
    if (b.productId !== undefined) set.product_id = (await productOf(b.productId)).id;
    if (b.active !== undefined) set.active = truthy(b.active);
    if (b.sort !== undefined && Number.isFinite(Number(b.sort))) set.sort = Math.trunc(Number(b.sort));
    const cols = Object.keys(set);
    if (cols.length) await deps.db.run(`UPDATE trending_videos SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_by = ?, updated_at = now() WHERE id = ?`, ...cols.map((c) => set[c]), u.id, cur.id);
    return { data: await dto(await rowOf(cur.id)) };
  });

  api.put<{ Body: { order?: unknown } }>('/api/trending-videos/order', async (req) => {
    const u = req.user!; need(u);
    const order = Array.isArray(req.body?.order) ? (req.body!.order as unknown[]).map((x) => clip(x, 80)).filter(Boolean) : bad('order must be a list of video ids');
    const all = await deps.db.all<{ id: string }>('SELECT id FROM trending_videos ORDER BY sort, created_at DESC');
    const known = new Set(all.map((r) => r.id)), seen = new Set<string>();
    const ids = [...order.filter((id) => known.has(id) && !seen.has(id) && (seen.add(id), true)), ...all.map((r) => r.id).filter((id) => !seen.has(id))];
    await deps.db.tx(async (t) => { for (let i = 0; i < ids.length; i++) await t.run('UPDATE trending_videos SET sort = ?, updated_by = ?, updated_at = now() WHERE id = ?', i, u.id, ids[i]); });
    const rows = await deps.db.all<any>('SELECT * FROM trending_videos ORDER BY sort, created_at DESC');
    const data = []; for (const r of rows) data.push(await dto(r));
    return { data };
  });

  api.post<{ Params: { id: string } }>('/api/trending-videos/:id/poster', async (req, reply) => {
    const u = req.user!; need(u);
    const cur = await rowOf(req.params.id);
    if (!req.isMultipart()) bad('Upload the cover as multipart/form-data');
    const m = await deps.readMultipart(req, 1);
    if (m.err) return reply.code(m.err.status).send({ error: m.err.error, code: m.err.code });
    const f = m.files[0];
    if (!f || !f.mime.startsWith('image/')) { deps.uploads.discard(m.files); bad('Attach a JPG, PNG or WebP cover image', 400, 'poster'); }
    let poster: Buffer;
    try { poster = await processPoster(f.path); } finally { deps.uploads.discard(m.files); }
    const key = tvKey(cur.id);
    const before = new Set(deps.uploads.list(key).map((a) => a.id));
    const saved = deps.uploads.save(key, [{ name: 'poster.webp', mime: 'image/webp', data: poster! }]);
    const nid = saved.find((a) => !before.has(a.id))?.id ?? null;
    await deps.db.run('UPDATE trending_videos SET poster_file_id = ?, updated_by = ?, updated_at = now() WHERE id = ?', nid, u.id, cur.id);
    if (cur.poster_file_id) deps.uploads.remove(key, cur.poster_file_id);
    await deps.mediaSync?.(key, deps.uploads.list(key));
    return reply.code(201).send({ data: await dto(await rowOf(cur.id)) });
  });

  api.delete<{ Params: { id: string }; Querystring: { confirm?: string } }>('/api/trending-videos/:id', async (req, reply) => {
    const u = req.user!; need(u);
    if (req.query.confirm !== '1' && req.query.confirm !== 'true') bad('Please confirm: deleting a trending video is permanent', 400, 'confirm');
    const cur = await rowOf(req.params.id);
    await deps.db.run('DELETE FROM trending_videos WHERE id = ?', cur.id);
    deps.uploads.removeAll(tvKey(cur.id));
    await deps.mediaSync?.(tvKey(cur.id), []);
    req.log.info({ trendingVideo: cur.id, by: u.id, product: cur.product_id }, 'trending video deleted');
    return reply.code(204).send();
  });
}
