import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { setup, PW } from './portal-helpers.js';
import { mp4DurationSec } from '../src/trending-videos.js';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

/** Minimal ISO-BMFF: ftyp + moov/mvhd (version 0) carrying the given duration, plus padding as "mdat". */
function mp4Of(seconds: number, pad = 2048, version: 0 | 1 = 0) {
  const ftyp = Buffer.alloc(24); ftyp.writeUInt32BE(24, 0); ftyp.write('ftypisom', 4, 'latin1'); ftyp.writeUInt32BE(512, 12); ftyp.write('isommp41', 16, 'latin1');
  const ts = 1000;
  const body = version === 1 ? Buffer.alloc(32 + 80) : Buffer.alloc(20 + 80);
  body[0] = version;
  if (version === 1) { body.writeUInt32BE(ts, 20); body.writeBigUInt64BE(BigInt(Math.round(seconds * ts)), 24); }
  else { body.writeUInt32BE(ts, 12); body.writeUInt32BE(Math.round(seconds * ts), 16); }
  const mvhd = Buffer.concat([Buffer.alloc(8), body]); mvhd.writeUInt32BE(mvhd.length, 0); mvhd.write('mvhd', 4, 'latin1');
  const mdat = Buffer.alloc(8 + pad); mdat.writeUInt32BE(mdat.length, 0); mdat.write('mdat', 4, 'latin1');
  const moov = Buffer.concat([Buffer.alloc(8), mvhd]); moov.writeUInt32BE(moov.length, 0); moov.write('moov', 4, 'latin1');
  return Buffer.concat([ftyp, mdat, moov]); // moov at the end, like many phone recordings
}

function multipart(fields: Record<string, string>, files: { field: string; name: string; data: Buffer; type: string }[]) {
  const B = '----tv' + Math.random().toString(16).slice(2); const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  for (const f of files) parts.push(Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="${f.field}"; filename="${f.name}"\r\nContent-Type: ${f.type}\r\n\r\n`), f.data, Buffer.from('\r\n'));
  parts.push(Buffer.from(`--${B}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${B}` } };
}

async function env() {
  const e = await setup();
  await e.call('sa', 'POST', '/api/users', { email: 'mt@x.in', name: 'Market', role: 'MARKETPLACE_TEAM', password: PW });
  const mtTok = (await e.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'mt@x.in', password: PW } })).json().token;
  const mt = (method: any, url: string, payload?: any, headers: Record<string, string> = {}) => e.app.inject({ method, url, payload, headers: { authorization: `Bearer ${mtTok}`, ...headers } });
  const product = async (title: string, publish = true) => {
    const p = (await mt('POST', '/api/products', { title, summary: 'TEST' })).json().data;
    await e.call('ia', 'PATCH', `/api/products/${p.id}`, { priceMode: 'GET_QUOTE' });
    if (publish) expect((await mt('POST', `/api/products/${p.id}/publish`)).statusCode).toBe(200);
    return p as { id: string; slug: string };
  };
  const upload = (who: (m: any, u: string, p?: any, h?: any) => Promise<any>, fields: Record<string, string>, files: { field: string; name: string; data: Buffer; type: string }[]) => {
    const f = multipart(fields, files); return who('POST', '/api/trending-videos', f.payload, f.headers);
  };
  const pub = (url: string, headers: Record<string, string> = {}) => e.app.inject({ method: 'GET', url, headers });
  return { ...e, mt, product, upload, pub };
}

describe('mp4 duration probe', () => {
  it('reads mvhd v0 and v1 with moov after mdat, and returns null for junk', () => {
    const d = mkdtempSync(join(tmpdir(), 'tv-'));
    writeFileSync(join(d, 'a.mp4'), mp4Of(12.5)); writeFileSync(join(d, 'b.mp4'), mp4Of(75, 100, 1)); writeFileSync(join(d, 'c.mp4'), Buffer.from('nope'));
    expect(mp4DurationSec(join(d, 'a.mp4'))).toBe(12.5);
    expect(mp4DurationSec(join(d, 'b.mp4'))).toBe(75);
    expect(mp4DurationSec(join(d, 'c.mp4'))).toBeNull();
  });
});

describe('trending videos', () => {
  it('lets the Marketplace Team and super admin manage reels; other staff cannot', async () => {
    const { call, as, tok, mt, product, upload } = await env();
    const p = await product('TEST Reel Lamp');
    const vid = { field: 'video', name: 'reel.mp4', data: mp4Of(15), type: 'video/mp4' };
    expect((await upload((m, u, pl, h) => as(tok.is, m, u, pl, h), { productId: p.id }, [vid])).statusCode).toBe(403);
    expect((await call('is', 'GET', '/api/trending-videos')).statusCode).toBe(403);
    expect((await call('cs', 'GET', '/api/trending-videos')).statusCode).toBe(403);
    expect((await mt('GET', '/api/trending-videos')).statusCode).toBe(200);
    expect((await call('sa', 'GET', '/api/trending-videos')).statusCode).toBe(200);
    const me = (await mt('GET', '/api/me')).json();
    expect(JSON.stringify(me)).toContain('catalog.videos');
  });

  it('validates type, size, duration and product', async () => {
    const { mt, product, upload } = await env();
    const p = await product('TEST Reel Mug');
    const r1 = await upload(mt, { productId: p.id }, [{ field: 'video', name: 'long.mp4', data: mp4Of(75), type: 'video/mp4' }]);
    expect(r1.statusCode).toBe(400); expect(r1.json().code).toBe('duration');
    const r2 = await upload(mt, { productId: p.id }, [{ field: 'video', name: 'clip.mov', data: mp4Of(10), type: 'video/quicktime' }]);
    expect(r2.statusCode).toBe(415);
    const r3 = await upload(mt, { productId: 'nope' }, [{ field: 'video', name: 'clip.mp4', data: mp4Of(10), type: 'video/mp4' }]);
    expect(r3.statusCode).toBe(400); expect(r3.json().code).toBe('product');
    const r4 = await upload(mt, { productId: p.id }, []);
    expect(r4.statusCode).toBe(400);
    const r5 = await upload(mt, { productId: p.id, durationSec: '90' }, [{ field: 'video', name: 'clip.webm', data: Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(500)]), type: 'video/webm' }]);
    expect(r5.statusCode).toBe(400); expect(r5.json().code).toBe('duration');
    const ok = await upload(mt, { productId: p.id, title: 'TEST reel' }, [{ field: 'video', name: 'clip.mp4', data: mp4Of(59.9), type: 'video/mp4' }]);
    expect(ok.statusCode).toBe(201); expect(ok.json().data.durationSec).toBe(59.9);
  });

  it('public feed shows only active reels on published products, with public product fields only', async () => {
    const { mt, product, upload, pub, uploadsDir } = await env();
    const live = await product('TEST Reel Bottle');
    const draft = await product('TEST Reel Draft', false);
    const poster = await sharp({ create: { width: 400, height: 700, channels: 3, background: { r: 200, g: 80, b: 40 } } }).jpeg().toBuffer();
    const a = (await upload(mt, { productId: live.id, title: 'TEST A' }, [
      { field: 'video', name: 'a.mp4', data: mp4Of(8, 4096), type: 'video/mp4' }, { field: 'poster', name: 'p.jpg', data: poster, type: 'image/jpeg' }])).json().data;
    const b = (await upload(mt, { productId: draft.id, title: 'TEST B' }, [{ field: 'video', name: 'b.mp4', data: mp4Of(8), type: 'video/mp4' }])).json().data;
    const c = (await upload(mt, { productId: live.id, title: 'TEST C', active: 'false' }, [{ field: 'video', name: 'c.mp4', data: mp4Of(8), type: 'video/mp4' }])).json().data;
    expect(a.posterUrl).toBeTruthy(); expect(c.active).toBe(false); expect(b.live).toBe(false);
    const feed = (await pub('/api/public/trending-videos')).json().data;
    expect(feed.map((x: any) => x.id)).toEqual([a.id]);
    const card = feed[0];
    expect(card.product).toMatchObject({ id: live.id, slug: live.slug, title: 'TEST Reel Bottle' });
    expect(Object.keys(card.product).sort()).toEqual(['clearance', 'clearanceDiscountPct', 'clearancePrice', 'id', 'image', 'isSample', 'moq', 'price', 'slug', 'title', 'unit'].sort());
    const s = JSON.stringify(feed);
    for (const bad of ['supplier', 'created_by', 'createdBy', 'cost', 'factory']) expect(s.toLowerCase()).not.toContain(bad.toLowerCase());
    // Video streams with HTTP Range; poster is WebP.
    const full = await pub(card.videoUrl); expect(full.statusCode).toBe(200); expect(full.headers['content-type']).toBe('video/mp4');
    const part = await pub(card.videoUrl, { range: 'bytes=0-99' }); expect(part.statusCode).toBe(206); expect(part.rawPayload.length).toBe(100);
    expect(part.headers['content-range']).toMatch(/^bytes 0-99\/\d+$/);
    const pst = await pub(card.posterUrl); expect(pst.statusCode).toBe(200); expect(pst.headers['content-type']).toBe('image/webp');
    // Inactive / unpublished reels are not served publicly; the staff signed preview URL works.
    expect((await pub(`/api/public/trending-videos/${c.id}/video`)).statusCode).toBe(404);
    expect((await pub(`/api/public/trending-videos/${b.id}/video`)).statusCode).toBe(404);
    expect((await pub(`/api/public/trending-videos/${c.id}/video?e=9999999999&s=forged`)).statusCode).toBe(404);
    expect((await pub(c.videoUrl)).statusCode).toBe(200);
    // Unpublishing the product hides its reel.
    expect((await mt('POST', `/api/products/${live.id}/unpublish`)).statusCode).toBe(200);
    expect((await pub('/api/public/trending-videos')).json().data).toEqual([]);
    expect((await pub(card.videoUrl)).statusCode).toBe(404);
    expect(existsSync(join(uploadsDir, `tv_${a.id}`))).toBe(true);
  });

  it('reorders, toggles, edits and deletes only with confirmation (files removed)', async () => {
    const { mt, product, upload, pub, uploadsDir } = await env();
    const p = await product('TEST Reel Chair');
    const p2 = await product('TEST Reel Table');
    const ids: string[] = [];
    for (const t of ['one', 'two', 'three']) ids.push((await upload(mt, { productId: p.id, title: t }, [{ field: 'video', name: `${t}.mp4`, data: mp4Of(5), type: 'video/mp4' }])).json().data.id);
    // Newest first by default.
    expect((await pub('/api/public/trending-videos')).json().data.map((x: any) => x.title)).toEqual(['three', 'two', 'one']);
    const ord = await mt('PUT', '/api/trending-videos/order', { order: [ids[0], ids[2], ids[1]] });
    expect(ord.statusCode).toBe(200);
    expect((await pub('/api/public/trending-videos')).json().data.map((x: any) => x.title)).toEqual(['one', 'three', 'two']);
    expect((await mt('PATCH', `/api/trending-videos/${ids[2]}`, { active: false, title: 'three!', productId: p2.id })).json().data).toMatchObject({ active: false, title: 'three!', productId: p2.id });
    expect((await pub('/api/public/trending-videos')).json().data.map((x: any) => x.title)).toEqual(['one', 'two']);
    expect((await mt('DELETE', `/api/trending-videos/${ids[0]}`)).statusCode).toBe(400);
    expect(existsSync(join(uploadsDir, `tv_${ids[0]}`))).toBe(true);
    expect((await mt('DELETE', `/api/trending-videos/${ids[0]}?confirm=1`)).statusCode).toBe(204);
    expect(existsSync(join(uploadsDir, `tv_${ids[0]}`))).toBe(false);
    expect((await pub('/api/public/trending-videos')).json().data.map((x: any) => x.title)).toEqual(['two']);
  });

  it('includes only active reels on the public product page, never on list cards or draft products', async () => {
    const { mt, product, upload, pub } = await env();
    const live = await product('TEST Reel Product Page');
    const other = await product('TEST Reel Other');
    const a = (await upload(mt, { productId: live.id, title: 'TEST page A' }, [{ field: 'video', name: 'a.mp4', data: mp4Of(8), type: 'video/mp4' }])).json().data;
    const hidden = (await upload(mt, { productId: live.id, title: 'TEST page hidden', active: 'false' }, [{ field: 'video', name: 'h.mp4', data: mp4Of(8), type: 'video/mp4' }])).json().data;
    await upload(mt, { productId: other.id, title: 'TEST page other' }, [{ field: 'video', name: 'o.mp4', data: mp4Of(8), type: 'video/mp4' }]);
    const detail = (await pub(`/api/public/catalog/products/${live.slug}`)).json().data;
    expect(detail.videos.map((v: any) => v.id)).toEqual([a.id]);
    expect(detail.videos[0]).toMatchObject({ id: a.id, title: 'TEST page A', mime: 'video/mp4' });
    expect(detail.videos[0].videoUrl).toContain(`/api/public/trending-videos/${a.id}/video`);
    const keys = Object.keys(detail.videos[0]).sort();
    expect(keys).toEqual(['durationSec', 'id', 'mime', 'posterUrl', 'title', 'videoUrl']);
    const blob = JSON.stringify(detail.videos);
    for (const bad of ['supplier', 'created_by', 'createdBy', 'cost', 'factory', 'productId']) expect(blob.toLowerCase()).not.toContain(bad.toLowerCase());
    expect(detail.videos.some((v: any) => v.id === hidden.id)).toBe(false);
    const list = (await pub('/api/public/catalog/products?q=TEST%20Reel%20Product%20Page')).json().data;
    const card = list.find((p: any) => p.id === live.id);
    expect(card).toBeTruthy();
    expect(card.videos).toBeUndefined();
    // A reel linked to a draft is saved, but the public product (and its videos) stay hidden.
    const draft = await product('TEST Reel Draft Page', false);
    const d = (await upload(mt, { productId: draft.id, title: 'TEST draft reel' }, [{ field: 'video', name: 'd.mp4', data: mp4Of(8), type: 'video/mp4' }])).json().data;
    expect(d.live).toBe(false);
    expect(d.product.status).toBe('DRAFT');
    expect((await pub(`/api/public/catalog/products/${draft.slug}`)).statusCode).toBe(404);
    const drafts = (await mt('GET', `/api/trending-videos/products?q=TEST%20Reel%20Draft%20Page&all=1`)).json().data;
    expect(drafts.some((p: any) => p.id === draft.id && p.status === 'DRAFT')).toBe(true);
    const publishedOnly = (await mt('GET', `/api/trending-videos/products?q=TEST%20Reel%20Draft%20Page`)).json().data;
    expect(publishedOnly.some((p: any) => p.id === draft.id)).toBe(false);
  });

  it('storage manager labels reel files and refuses to delete files a reel still uses', async () => {
    const { mt, product, upload, call } = await env();
    const p = await product('TEST Reel Fan');
    const v = (await upload(mt, { productId: p.id }, [{ field: 'video', name: 'fan.mp4', data: mp4Of(5), type: 'video/mp4' }])).json().data;
    const inv = (await call('sa', 'GET', '/api/storage?owner=TRENDING_VIDEO')).json().data;
    expect(inv.total).toBe(1);
    const it0 = inv.items[0];
    expect(it0.owner).toBe('TRENDING_VIDEO'); expect(it0.places[0].kind).toBe('TRENDING_VIDEO'); expect(it0.blocked).toBe('trending_video');
    const del = (await call('sa', 'POST', '/api/storage/delete', { confirm: true, items: [{ key: it0.key, id: it0.id, size: it0.size, places: it0.places.length }] })).json().data;
    expect(del.results[0]).toMatchObject({ ok: false, code: 'trending_video' });
    expect((await mt('GET', '/api/trending-videos')).json().data[0].id).toBe(v.id);
  });
});
