import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ExternalLink, Film, ImagePlus, Loader2, Plus, Search, Trash2, Upload, X } from 'lucide-react';
import { PageHeader } from '../components/ui';
import { staffReq, staffToken } from '../catalog/api';
import type { Category } from '../catalog/types';
import { useApp } from '../lib/store';

type Row = {
  id: string; title: string; sort: number; active: boolean; durationSec: number | null; mime: string; size: number;
  productId: string | null; product: { id: string; slug: string; title: string; status: string; deleted: boolean } | null;
  live: boolean; videoUrl: string; posterUrl: string | null; createdAt: string;
};
type Pick = { id: string; slug: string; title: string; status: string; imageUrl: string | null };
type Limits = { maxBytes: number; maxSeconds: number; maxLive: number; types: string[] };

const MB = 1024 * 1024;
const fmtMb = (n: number) => `${(n / MB).toFixed(n > 10 * MB ? 0 : 1)} MB`;

/** Reads duration + size of a local video and grabs a frame (~0.5 s) as a 720×1280 JPEG cover. */
async function inspectVideo(file: File): Promise<{ duration: number; width: number; height: number; poster: Blob | null }> {
  const url = URL.createObjectURL(file);
  try {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
    await new Promise<void>((ok, bad) => { v.onloadedmetadata = () => ok(); v.onerror = () => bad(new Error('This video could not be read by the browser. Use an MP4 (H.264) or WebM file.')); });
    const duration = v.duration, width = v.videoWidth, height = v.videoHeight;
    let poster: Blob | null = null;
    try {
      v.currentTime = Math.min(0.5, Math.max(0, duration / 3));
      await new Promise<void>((ok) => { v.onseeked = () => ok(); setTimeout(ok, 2500); });
      const c = document.createElement('canvas'); c.width = 720; c.height = 1280;
      const g = c.getContext('2d');
      if (g && width && height) {
        const s = Math.max(c.width / width, c.height / height); const w = width * s, h = height * s;
        g.drawImage(v, (c.width - w) / 2, (c.height - h) / 2, w, h);
        poster = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
      }
    } catch { poster = null; }
    return { duration, width, height, poster };
  } finally { URL.revokeObjectURL(url); }
}

function uploadWithProgress(fd: FormData, onProgress: (p: number) => void): Promise<Row> {
  return new Promise((ok, bad) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/trending-videos');
    const t = staffToken(); if (t) x.setRequestHeader('authorization', `Bearer ${t}`);
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onload = () => { let j: any = {}; try { j = JSON.parse(x.responseText); } catch { /* empty */ } if (x.status >= 200 && x.status < 300) ok(j.data); else bad(new Error(j.error || `Upload failed (${x.status})`)); };
    x.onerror = () => bad(new Error('Network error while uploading'));
    x.send(fd);
  });
}

function categoryPath(all: Category[], c: Category) {
  const parts = [c.name];
  let parentId = c.parentId;
  const seen = new Set<string>([c.id]);
  while (parentId) {
    const p = all.find((x) => x.id === parentId);
    if (!p || seen.has(p.id)) break;
    seen.add(p.id);
    parts.unshift(p.name);
    parentId = p.parentId;
  }
  return parts.join(' / ');
}

function DraftNote({ product }: { product: Pick | null }) {
  if (!product || product.status === 'PUBLISHED') return null;
  return (
    <p className="mt-1.5 text-xs text-warm-700 dark:text-warm-400" data-testid="tv-draft-note">
      This product is a draft. The reel will not appear on the website or in the app, and customers cannot open its product page, until the product is published.
    </p>
  );
}

function CreateProductDialog({ onCreated, onClose }: { onCreated: (p: Pick) => void; onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [categories, setCategories] = useState<Category[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    void staffReq<{ data: Category[] }>('GET', '/api/catalog/categories')
      .then((r) => setCategories((r.data ?? []).filter((c) => c.active !== false)))
      .catch(() => setCategories([]));
  }, []);
  const submit = async () => {
    const name = title.trim();
    if (!name) return setErr('Enter a product name.');
    setBusy(true); setErr(null);
    try {
      const created = await staffReq<{ data: { id: string; slug: string; title: string; status: string } }>('POST', '/api/products', {
        title: name,
        ...(summary.trim() ? { summary: summary.trim() } : {}),
        ...(categoryId ? { categoryId } : {}),
      });
      const p = created.data;
      for (const f of files) {
        const fd = new FormData();
        fd.append('file', f);
        await staffReq('POST', `/api/products/${p.id}/images`, fd);
      }
      onCreated({ id: p.id, slug: p.slug, title: p.title, status: p.status, imageUrl: null });
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" role="dialog" aria-modal="true" data-testid="tv-create-product">
      <div className="card w-full max-w-lg p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold">Create a new product</h3>
            <p className="mt-1 text-sm text-ink-500">Saved as a draft. It will not be published automatically, and a reel linked to it stays hidden from customers until the product is published.</p>
          </div>
          <button type="button" className="btn-ghost !p-1" onClick={onClose} aria-label="Close" disabled={busy}><X size={16} /></button>
        </div>
        <div className="mt-4 space-y-3">
          <div>
            <label className="label" htmlFor="tv-new-title">Name *</label>
            <input id="tv-new-title" className="input" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Product name" data-testid="tv-new-title" autoFocus />
          </div>
          <div>
            <label className="label" htmlFor="tv-new-cat">Category (optional)</label>
            <select id="tv-new-cat" className="input" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} data-testid="tv-new-category">
              <option value="">No category yet</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{categoryPath(categories, c)}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="tv-new-summary">Short description (optional)</label>
            <textarea id="tv-new-summary" className="input min-h-[88px]" maxLength={4000} value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="A short public description" data-testid="tv-new-summary" />
          </div>
          <div>
            <span className="label">Images (optional)</span>
            <input type="file" accept="image/jpeg,image/png,image/webp" multiple className="mt-1 block w-full text-sm" data-testid="tv-new-images"
              onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
            {files.length > 0 && <p className="mt-1 text-xs text-ink-500">{files.length} image{files.length === 1 ? '' : 's'} selected</p>}
          </div>
          {err && <p className="text-sm text-red-600" data-testid="tv-new-error">{err}</p>}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="btn-outline" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn-primary" disabled={busy || !title.trim()} onClick={() => void submit()} data-testid="tv-new-save">
            {busy ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />} {busy ? 'Saving…' : 'Save as draft'}
          </button>
        </div>
      </div>
    </div>
  );
}

function ProductPicker({ value, onChange, canCreate }: { value: Pick | null; onChange: (p: Pick | null) => void; canCreate?: boolean }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState<Pick[]>([]);
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => { void staffReq<{ data: Pick[] }>('GET', `/api/trending-videos/products?all=1&q=${encodeURIComponent(q)}`).then((r) => setList(r.data)).catch(() => setList([])); }, 200);
    return () => clearTimeout(t);
  }, [q, open]);
  const createBtn = canCreate ? (
    <button type="button" className="btn-outline shrink-0 !px-2.5 !py-1.5 text-xs" onClick={() => setCreating(true)} data-testid="tv-create-product-btn">
      <Plus size={14} /> Create new product
    </button>
  ) : null;
  const body = value && !open ? (
    <div className="flex items-center gap-3 rounded-xl border border-ink-200 bg-white p-2 dark:border-ink-700 dark:bg-ink-900" data-testid="tv-product-picked">
      {value.imageUrl ? <img src={value.imageUrl} alt="" className="h-10 w-10 rounded-lg object-cover" /> : <div className="h-10 w-10 rounded-lg bg-ink-100" />}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{value.title}</p>
        <p className="text-xs text-ink-500">{value.status === 'PUBLISHED' ? 'Published' : value.status === 'DRAFT' ? 'Draft — not public yet' : value.status}</p>
      </div>
      <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => { setOpen(true); setQ(''); }}>Change</button>
      {createBtn}
    </div>
  ) : (
    <div className="relative">
      <div className="flex items-start gap-2">
        <div className="relative min-w-0 flex-1"><Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
          <input className="input pl-9" placeholder="Search products…" value={q} onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); }} data-testid="tv-product-search" />
        </div>
        {createBtn}
      </div>
      {open && (
        <div className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-xl border border-ink-200 bg-white shadow-lift dark:border-ink-700 dark:bg-ink-900">
          {list.length === 0 && <p className="px-3 py-3 text-sm text-ink-500">No products match.</p>}
          {list.map((p) => (
            <button key={p.id} type="button" className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-ink-50 dark:hover:bg-ink-800" onClick={() => { onChange(p); setOpen(false); }}>
              {p.imageUrl ? <img src={p.imageUrl} alt="" className="h-9 w-9 rounded-lg object-cover" /> : <div className="h-9 w-9 rounded-lg bg-ink-100" />}
              <span className="min-w-0 flex-1 truncate text-sm">{p.title}</span>
              <span className={`shrink-0 text-[11px] font-medium ${p.status === 'PUBLISHED' ? 'text-ink-400' : 'text-warm-600'}`}>{p.status === 'PUBLISHED' ? 'Published' : p.status === 'DRAFT' ? 'Draft' : p.status}</span>
            </button>
          ))}
          {value && <button type="button" className="w-full border-t border-ink-100 px-3 py-2 text-left text-xs text-ink-500 hover:bg-ink-50" onClick={() => setOpen(false)}>Cancel</button>}
        </div>
      )}
    </div>
  );
  return (
    <div>
      {body}
      <DraftNote product={value} />
      {creating && <CreateProductDialog onClose={() => setCreating(false)} onCreated={(p) => { onChange(p); setCreating(false); setOpen(false); }} />}
    </div>
  );
}

function UploadCard({ limits, onDone }: { limits: Limits | null; onDone: () => void }) {
  const { session, perms } = useApp();
  const canCreate = perms.can('catalog.edit') || session?.role === 'SUPER_ADMIN';
  const [file, setFile] = useState<File | null>(null);
  const [info, setInfo] = useState<{ duration: number; width: number; height: number } | null>(null);
  const [autoPoster, setAutoPoster] = useState<Blob | null>(null);
  const [customPoster, setCustomPoster] = useState<File | null>(null);
  const [product, setProduct] = useState<Pick | null>(null);
  const [title, setTitle] = useState('');
  const [active, setActive] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const maxBytes = limits?.maxBytes ?? 50 * MB, maxSec = limits?.maxSeconds ?? 60;
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const choose = async (f: File | undefined) => {
    setErr(null); setInfo(null); setAutoPoster(null); setFile(null); if (preview) URL.revokeObjectURL(preview); setPreview(null);
    if (!f) return;
    if (!/^video\/(mp4|webm)$/.test(f.type) && !/\.(mp4|m4v|webm)$/i.test(f.name)) return setErr('Use an MP4 or WebM video.');
    if (f.size > maxBytes) return setErr(`This video is ${fmtMb(f.size)}. The limit is ${fmtMb(maxBytes)} — export it at 1080×1920 or lower.`);
    try {
      const i = await inspectVideo(f);
      if (Number.isFinite(i.duration) && i.duration > maxSec + 1.5) return setErr(`This video is ${Math.round(i.duration)} s long. Reels can be up to ${maxSec} s.`);
      setInfo(i); setAutoPoster(i.poster); setFile(f); setPreview(URL.createObjectURL(f));
    } catch (e) { setErr((e as Error).message); }
  };
  const submit = async () => {
    if (!file) return setErr('Choose a video first.');
    if (!product) return setErr('Choose the product this video links to.');
    setBusy(true); setErr(null); setProgress(0);
    try {
      const fd = new FormData();
      fd.append('productId', product.id); fd.append('title', title.trim()); fd.append('active', active ? 'true' : 'false');
      if (info && Number.isFinite(info.duration)) fd.append('durationSec', String(Math.round(info.duration * 100) / 100));
      fd.append('video', file, file.name);
      if (customPoster) fd.append('poster', customPoster, customPoster.name);
      else if (autoPoster) fd.append('poster', autoPoster, 'cover.jpg');
      await uploadWithProgress(fd, setProgress);
      setFile(null); setInfo(null); setAutoPoster(null); setCustomPoster(null); setTitle(''); setProduct(null); setActive(true);
      if (input.current) input.current.value = '';
      onDone();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const portrait = info && info.height > info.width;
  return (
    <section className="card mb-6 p-4 sm:p-5" data-testid="tv-upload">
      <h2 className="flex items-center gap-2 text-base font-semibold text-ink-900 dark:text-white"><Upload size={18} /> Add a trending video</h2>
      <p className="mt-1 text-sm text-ink-500">Vertical 9:16 (1080×1920 recommended), MP4 or WebM, up to {maxSec} seconds and {fmtMb(maxBytes)}. Videos play muted on the homepage; customers tap to open them full screen and go to the product.</p>
      <div className="mt-4 grid gap-4 md:grid-cols-[180px_1fr]">
        <label className="relative flex aspect-[9/16] w-full max-w-[180px] cursor-pointer flex-col items-center justify-center overflow-hidden rounded-[18px] border-2 border-dashed border-ink-200 bg-ink-50 text-center text-xs text-ink-500 transition hover:border-brand-400 dark:border-ink-700 dark:bg-ink-900">
          {preview ? <video src={preview} muted loop autoPlay playsInline className="absolute inset-0 h-full w-full object-cover" /> : (<><Film size={28} className="mb-2 text-ink-400" />Choose video<br />MP4 / WebM</>)}
          <input ref={input} type="file" accept="video/mp4,video/webm,.mp4,.m4v,.webm" className="hidden" onChange={(e) => void choose(e.target.files?.[0])} data-testid="tv-file" />
        </label>
        <div className="space-y-3">
          {file && info && (
            <p className="text-xs text-ink-500">{file.name} · {fmtMb(file.size)} · {Math.round(info.duration)} s · {info.width}×{info.height}
              {!portrait && <span className="ml-2 font-medium text-warm-600">This video is not vertical; it will be cropped to 9:16.</span>}</p>
          )}
          <div><span className="label">Linked product *</span><ProductPicker value={product} onChange={setProduct} canCreate={canCreate} /></div>
          <div><label className="label" htmlFor="tv-title">Caption (optional)</label><input id="tv-title" className="input" maxLength={120} placeholder="Shown above the product in the full-screen player" value={title} onChange={(e) => setTitle(e.target.value)} /></div>
          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Show on the website and app now</label>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-sm text-brand-700"><ImagePlus size={16} />{customPoster ? `Cover: ${customPoster.name}` : 'Custom cover (optional)'}
              <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => setCustomPoster(e.target.files?.[0] ?? null)} /></label>
            {customPoster && <button type="button" className="text-xs text-ink-500 hover:underline" onClick={() => setCustomPoster(null)}>Use a frame from the video</button>}
          </div>
          {err && <p className="text-sm text-red-600" data-testid="tv-error">{err}</p>}
          <div className="flex items-center gap-3">
            <button type="button" className="btn-primary" disabled={busy || !file || !product} onClick={() => void submit()} data-testid="tv-submit">
              {busy ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />} {busy ? `Uploading ${Math.round(progress * 100)}%` : 'Upload video'}
            </button>
            {busy && <div className="h-1.5 w-40 overflow-hidden rounded-full bg-ink-100"><div className="h-full bg-brand-600 transition-all" style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
          </div>
        </div>
      </div>
    </section>
  );
}

export function TrendingVideos() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [limits, setLimits] = useState<Limits | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<Row | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const load = async () => {
    try { const r = await staffReq<{ data: Row[]; limits: Limits }>('GET', '/api/trending-videos'); setRows(r.data); setLimits(r.limits); setErr(null); }
    catch (e) { setErr((e as Error).message); setRows([]); }
  };
  useEffect(() => { void load(); }, []);
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); await load(); } catch (e) { setErr((e as Error).message); } };
  const move = (i: number, d: number) => {
    if (!rows) return; const j = i + d; if (j < 0 || j >= rows.length) return;
    const next = rows.slice(); [next[i], next[j]] = [next[j], next[i]]; setRows(next);
    void act(() => staffReq('PUT', '/api/trending-videos/order', { order: next.map((r) => r.id) }));
  };
  const liveCount = rows?.filter((r) => r.live).length ?? 0;
  return (
    <>
      <PageHeader title="Trending videos" subtitle="Short vertical reels on the marketplace homepage and in the customer app. Each one opens its product page." />
      <UploadCard limits={limits} onDone={() => void load()} />
      {err && <p className="mb-3 text-sm text-red-600">{err}</p>}
      <div className="mb-3 flex items-center justify-between text-sm text-ink-500">
        <span>{rows ? `${rows.length} video${rows.length === 1 ? '' : 's'} · ${liveCount} live` : 'Loading…'}{limits && liveCount > limits.maxLive ? ` (only the first ${limits.maxLive} are shown)` : ''}</span>
        <a href="/#reels" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-brand-700 hover:underline">View on website <ExternalLink size={14} /></a>
      </div>
      {rows && rows.length === 0 && <p className="card p-8 text-center text-sm text-ink-500">No trending videos yet. Upload the first one above.</p>}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" data-testid="tv-list">
        {rows?.map((r, i) => (
          <article key={r.id} className="card overflow-hidden" data-testid={`tv-row-${r.id}`}>
            <div className="relative aspect-[9/16] bg-ink-900">
              <video src={r.videoUrl} poster={r.posterUrl ?? undefined} muted loop playsInline preload="none" className="absolute inset-0 h-full w-full object-cover"
                onMouseEnter={(e) => void e.currentTarget.play().catch(() => undefined)} onMouseLeave={(e) => e.currentTarget.pause()} />
              <span className={`absolute left-2 top-2 rounded-full px-2 py-0.5 text-[11px] font-semibold ${r.live ? 'bg-emerald-500 text-white' : 'bg-black/60 text-white'}`}>
                {r.live ? 'Live' : !r.active ? 'Hidden' : 'Product not published'}
              </span>
              <span className="absolute right-2 top-2 rounded-full bg-black/60 px-2 py-0.5 text-[11px] text-white">#{i + 1}</span>
              {r.durationSec != null && <span className="absolute bottom-2 right-2 rounded bg-black/60 px-1.5 py-0.5 text-[11px] text-white">{Math.round(r.durationSec)} s</span>}
            </div>
            <div className="space-y-2 p-3">
              {editing === r.id ? (
                <EditRow row={r} onCancel={() => setEditing(null)} onSave={(patch) => void act(async () => { await staffReq('PATCH', `/api/trending-videos/${r.id}`, patch); setEditing(null); })} />
              ) : (
                <>
                  <p className="line-clamp-1 text-sm font-medium text-ink-900 dark:text-white">{r.title || r.product?.title || 'Untitled'}</p>
                  {r.product ? (
                    <a href={`/p/${encodeURIComponent(r.product.slug)}`} target="_blank" rel="noreferrer" className="line-clamp-1 text-xs text-brand-700 hover:underline">→ {r.product.title}</a>
                  ) : <p className="text-xs text-red-600">Product removed — pick another</p>}
                  <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={r.active} onChange={(e) => void act(() => staffReq('PATCH', `/api/trending-videos/${r.id}`, { active: e.target.checked }))} data-testid="tv-active" /> Active</label>
                  <div className="flex flex-wrap items-center gap-1">
                    <button type="button" className="btn-ghost !p-1.5" aria-label="Move earlier" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={15} /></button>
                    <button type="button" className="btn-ghost !p-1.5" aria-label="Move later" disabled={i === rows.length - 1} onClick={() => move(i, 1)}><ArrowDown size={15} /></button>
                    <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => setEditing(r.id)}>Edit</button>
                    <label className="btn-ghost cursor-pointer !px-2 !py-1 text-xs">Cover<input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => {
                      const f = e.target.files?.[0]; if (!f) return; const fd = new FormData(); fd.append('poster', f, f.name);
                      void act(() => staffReq('POST', `/api/trending-videos/${r.id}/poster`, fd));
                    }} /></label>
                    <button type="button" className="btn-ghost ml-auto !p-1.5 text-red-600" aria-label="Delete" onClick={() => setConfirmDel(r)} data-testid="tv-delete"><Trash2 size={15} /></button>
                  </div>
                </>
              )}
            </div>
          </article>
        ))}
      </div>
      {confirmDel && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" role="dialog" aria-modal="true" data-testid="tv-confirm">
          <div className="card w-full max-w-sm p-5">
            <div className="flex items-start justify-between"><h3 className="text-base font-semibold">Delete this video?</h3><button type="button" className="btn-ghost !p-1" onClick={() => setConfirmDel(null)} aria-label="Close"><X size={16} /></button></div>
            <p className="mt-2 text-sm text-ink-600 dark:text-ink-300">“{confirmDel.title || confirmDel.product?.title || 'Untitled'}” will be removed from the website and the app, and the video file will be deleted. This cannot be undone. To hide it for now, untick Active instead.</p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" className="btn-outline" onClick={() => setConfirmDel(null)}>Cancel</button>
              <button type="button" className="btn bg-red-600 text-white hover:bg-red-700" data-testid="tv-confirm-delete"
                onClick={() => { const r = confirmDel; setConfirmDel(null); void act(() => staffReq('DELETE', `/api/trending-videos/${r.id}?confirm=1`)); }}>Delete video</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function EditRow({ row, onSave, onCancel }: { row: Row; onSave: (p: Record<string, unknown>) => void; onCancel: () => void }) {
  const { session, perms } = useApp();
  const canCreate = perms.can('catalog.edit') || session?.role === 'SUPER_ADMIN';
  const [title, setTitle] = useState(row.title);
  const [product, setProduct] = useState<Pick | null>(row.product ? { id: row.product.id, slug: row.product.slug, title: row.product.title, status: row.product.status, imageUrl: null } : null);
  return (
    <div className="space-y-2">
      <input className="input !py-1.5 text-sm" value={title} maxLength={120} placeholder="Caption" onChange={(e) => setTitle(e.target.value)} />
      <ProductPicker value={product} onChange={setProduct} canCreate={canCreate} />
      <div className="flex gap-2">
        <button type="button" className="btn-primary !px-2.5 !py-1 text-xs" disabled={!product} onClick={() => onSave({ title, productId: product?.id })}>Save</button>
        <button type="button" className="btn-ghost !px-2.5 !py-1 text-xs" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
