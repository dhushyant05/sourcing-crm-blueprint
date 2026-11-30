import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Flame, Play, ShoppingBag, Volume2, VolumeX, X } from 'lucide-react';
import { priceLabel, useCurrency } from './currency';
import type { Price, Product } from './types';

/** One public reel: a short vertical video linked to a published product. Only public product-card fields. */
export type Reel = {
  id: string; title: string; durationSec: number | null; mime: string; videoUrl: string; posterUrl: string | null;
  product: {
    id: string; slug: string; title: string; price: Price; moq: number | null; unit: string | null;
    clearance?: boolean; clearancePrice?: Price | number | null; clearanceDiscountPct?: number | null; isSample?: boolean;
    image: { id: string; url: string | null; cardUrl: string | null } | null;
  };
};

export async function fetchReels(): Promise<Reel[]> {
  const r = await fetch('/api/public/trending-videos');
  if (!r.ok) throw new Error('Could not load videos');
  return ((await r.json()) as { data: Reel[] }).data ?? [];
}

function go(path: string) { history.pushState({}, '', path); dispatchEvent(new PopStateEvent('popstate')); }
export const productHref = (r: Reel) => `/p/${encodeURIComponent(r.product.slug)}`;

/** Build reel cards from a public product payload so the product-page gallery can reuse the viewer. */
export function productReels(p: Product): Reel[] {
  const cover = (p.images ?? []).find((i) => i.cover) ?? p.images?.[0];
  const image = cover ? { id: cover.id, url: cover.url ?? null, cardUrl: cover.cardUrl ?? null } : null;
  return (p.videos ?? []).map((v) => ({
    id: v.id, title: v.title || p.title, durationSec: v.durationSec, mime: v.mime,
    videoUrl: v.videoUrl, posterUrl: v.posterUrl,
    product: {
      id: p.id, slug: p.slug, title: p.title, price: p.price, moq: p.moq ?? null, unit: p.unit ?? null,
      clearance: p.clearance, clearancePrice: p.clearancePrice, clearanceDiscountPct: p.clearanceDiscountPct,
      isSample: p.isSample, image,
    },
  }));
}


export function usePrefersReducedMotion() {
  const q = '(prefers-reduced-motion: reduce)';
  const [v, setV] = useState(() => typeof matchMedia === 'function' && matchMedia(q).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const m = matchMedia(q); const h = () => setV(m.matches);
    m.addEventListener?.('change', h); return () => m.removeEventListener?.('change', h);
  }, []);
  return v;
}

/** Public price text, or null when the product has no public price (never shows "Get quote" on a reel). */
export function useReelPrice(r: Reel) {
  const { currency } = useCurrency();
  const cp = r.product.clearance && r.product.clearancePrice && typeof r.product.clearancePrice === 'object' ? priceLabel(r.product.clearancePrice, currency) : '';
  const p = priceLabel(r.product.price, currency);
  const text = cp || (p && p !== 'Get quote' ? p : '');
  return text || null;
}

export function useReels() {
  const [reels, setReels] = useState<Reel[] | null>(null);
  useEffect(() => { let on = true; fetchReels().then((x) => on && setReels(x)).catch(() => on && setReels([])); return () => { on = false; }; }, []);
  return reels;
}

/** Story-style "Trending" header with a gradient ring around a flame. */
function ReelsHeader({ onSeeAll }: { onSeeAll?: () => void }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <span className="reel-ring grid h-10 w-10 place-items-center rounded-full p-[2px]">
          <span className="grid h-full w-full place-items-center rounded-full bg-white"><Flame size={19} className="text-warm-500" fill="currentColor" strokeWidth={1.5} /></span>
        </span>
        <div className="leading-tight">
          <h2 className="text-lg font-bold tracking-tight text-ink-900">Trending</h2>
          <p className="text-xs text-ink-500">Short videos from the catalog</p>
        </div>
      </div>
      {onSeeAll && <button type="button" onClick={onSeeAll} className="rounded-full px-3 py-1.5 text-sm font-semibold text-brand-700 transition hover:bg-brand-50" data-testid="reels-see-all">See all</button>}
    </div>
  );
}

function ReelCardSkeleton() {
  return <div className="skeleton aspect-[9/16] w-[42vw] max-w-[200px] shrink-0 !rounded-[18px] sm:w-48" aria-hidden />;
}

/**
 * One 9:16 card: poster first, the video is only attached once the card is near the viewport (lazy), and only the
 * "active" (centred) card plays — muted, looping, inline — with a thin progress bar.
 */
function ReelCard({ reel, active, near, reduced, onOpen, widthClass }: {
  reel: Reel; active: boolean; near: boolean; reduced: boolean; onOpen: () => void; widthClass: string;
}) {
  const v = useRef<HTMLVideoElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const price = useReelPrice(reel);
  const poster = reel.posterUrl || reel.product.image?.cardUrl || reel.product.image?.url || undefined;
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const el = v.current; if (!el) return;
    if (active && !reduced) { el.muted = true; void el.play().catch(() => undefined); } else { el.pause(); }
  }, [active, reduced, near]);
  useEffect(() => {
    if (!active || reduced) { if (bar.current) bar.current.style.transform = 'scaleX(0)'; return; }
    let raf = 0;
    const tick = () => { const el = v.current; if (el && bar.current && el.duration) bar.current.style.transform = `scaleX(${Math.min(1, el.currentTime / el.duration)})`; raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick); return () => cancelAnimationFrame(raf);
  }, [active, reduced]);
  return (
    <div className={`group/card relative aspect-[9/16] shrink-0 snap-start overflow-hidden rounded-[18px] bg-ink-900 shadow-[0_8px_24px_-10px_rgba(15,23,42,.45)] ${widthClass}`} data-testid={`reel-${reel.id}`}>
      <button type="button" onClick={onOpen} aria-label={`Play video: ${reel.title}`} className="absolute inset-0 z-10 cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-brand-400/60" />
      {poster && <img src={poster} alt="" loading="lazy" decoding="async" className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${ready && active && !reduced ? 'opacity-0' : 'opacity-100'}`} />}
      {near && (
        <video ref={v} src={reel.videoUrl} poster={poster} muted loop playsInline preload={active ? 'auto' : 'metadata'}
          onPlaying={() => setReady(true)} className="absolute inset-0 h-full w-full object-cover" aria-hidden />
      )}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-black/35 to-transparent" />
      <div className={`pointer-events-none absolute inset-x-3 top-2.5 h-[3px] overflow-hidden rounded-full bg-white/30 transition-opacity ${active && !reduced ? 'opacity-100' : 'opacity-0'}`}>
        <div ref={bar} className="h-full origin-left rounded-full bg-white" style={{ transform: 'scaleX(0)' }} />
      </div>
      {(!active || reduced) && (
        <span className="pointer-events-none absolute right-2.5 top-5 grid h-7 w-7 place-items-center rounded-full bg-black/35 text-white backdrop-blur-sm"><Play size={13} fill="currentColor" /></span>
      )}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-black/85 via-black/40 to-transparent" />
      <div className="absolute inset-x-0 bottom-0 z-20 p-3 text-white">
        <p className="line-clamp-2 text-[13px] font-semibold leading-snug drop-shadow">{reel.product.title}</p>
        {price && <p className="mt-0.5 text-[13px] font-bold text-white/95 drop-shadow">{price}</p>}
        <a href={productHref(reel)} onClick={(e) => { e.preventDefault(); e.stopPropagation(); go(productHref(reel)); }}
          className="mt-2 inline-flex items-center gap-1 rounded-full bg-white/95 px-2.5 py-1 text-[11px] font-semibold text-ink-900 shadow-sm transition hover:bg-white active:scale-95"
          data-testid="reel-view-product">
          <ShoppingBag size={12} /> View product
        </a>
      </div>
    </div>
  );
}

/** Horizontal reels strip for the marketplace homepage. Hidden when there are no reels. */
export function ReelsStrip({ reels: given }: { reels?: Reel[] | null }) {
  const fetched = useReels();
  const reels = given !== undefined ? given : fetched;
  const reduced = usePrefersReducedMotion();
  const row = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const [nearSet, setNearSet] = useState<Set<number>>(() => new Set([0, 1, 2]));
  const [edges, setEdges] = useState({ l: false, r: true });
  const [open, setOpen] = useState<number | null>(null);

  const measure = useCallback(() => {
    const el = row.current; if (!el) return;
    const kids = Array.from(el.children) as HTMLElement[];
    const box = el.getBoundingClientRect(); const mid = box.left + box.width / 2;
    let best = 0, bestD = Infinity; const near = new Set<number>();
    kids.forEach((k, i) => {
      const r = k.getBoundingClientRect(); const c = r.left + r.width / 2; const d = Math.abs(c - mid);
      if (d < bestD) { bestD = d; best = i; }
      if (r.right > box.left - box.width * 0.6 && r.left < box.right + box.width * 0.6) near.add(i);
    });
    // At the very start, the first card is the "centred" one, so the strip never opens on a half-hidden card.
    if (el.scrollLeft < 8) best = 0;
    setActive(best);
    setNearSet((prev) => { const n = new Set(prev); near.forEach((i) => n.add(i)); return n.size === prev.size ? prev : n; });
    setEdges({ l: el.scrollLeft > 4, r: el.scrollLeft + el.clientWidth < el.scrollWidth - 4 });
  }, []);
  useEffect(() => {
    const el = row.current; if (!el) return;
    let raf = 0; const on = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(measure); };
    measure(); el.addEventListener('scroll', on, { passive: true }); addEventListener('resize', on);
    return () => { cancelAnimationFrame(raf); el.removeEventListener('scroll', on); removeEventListener('resize', on); };
  }, [measure, reels]);
  // Pause everything when the strip is off screen.
  const [onScreen, setOnScreen] = useState(true);
  useEffect(() => {
    const el = row.current; if (!el || typeof IntersectionObserver !== 'function') return;
    const io = new IntersectionObserver(([e]) => setOnScreen(e.isIntersecting), { threshold: 0.25 });
    io.observe(el); return () => io.disconnect();
  }, [reels]);

  const scrollBy = (dir: number) => { const el = row.current; if (!el) return; el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: reduced ? 'auto' : 'smooth' }); };
  if (reels && reels.length === 0) return null;
  const fade = edges.l && edges.r ? 'reel-fade-lr' : edges.l ? 'reel-fade-l' : edges.r ? 'reel-fade-r' : '';
  return (
    <section id="reels" className="mx-auto max-w-7xl scroll-mt-56 px-4 pb-6 pt-4 sm:px-6" data-testid="reels-section" aria-label="Trending videos">
      <ReelsHeader onSeeAll={reels && reels.length ? () => go('/videos') : undefined} />
      <div className="group/strip relative mt-4">
        <div ref={row} className={`no-scrollbar -mx-1 flex snap-x snap-mandatory gap-3 overflow-x-auto overscroll-x-contain px-1 pb-1 ${reduced ? '' : 'scroll-smooth'} ${fade}`}
          style={{ WebkitOverflowScrolling: 'touch' }} data-testid="reels-row">
          {!reels
            ? Array.from({ length: 6 }, (_, i) => <ReelCardSkeleton key={i} />)
            : reels.map((r, i) => (
              <ReelCard key={r.id} reel={r} active={onScreen && open == null && i === active} near={nearSet.has(i)} reduced={reduced}
                onOpen={() => setOpen(i)} widthClass="w-[42vw] max-w-[200px] sm:w-48" />
            ))}
        </div>
        {reels && reels.length > 1 && (
          <>
            <button type="button" aria-label="Scroll left" onClick={() => scrollBy(-1)}
              className={`absolute left-1 top-1/2 z-30 hidden h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-white/95 text-ink-800 shadow-lift transition hover:scale-105 md:grid ${edges.l ? 'opacity-0 group-hover/strip:opacity-100' : 'pointer-events-none opacity-0'}`}>
              <ChevronLeft size={20} />
            </button>
            <button type="button" aria-label="Scroll right" onClick={() => scrollBy(1)}
              className={`absolute right-1 top-1/2 z-30 hidden h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-white/95 text-ink-800 shadow-lift transition hover:scale-105 md:grid ${edges.r ? 'opacity-0 group-hover/strip:opacity-100' : 'pointer-events-none opacity-0'}`}>
              <ChevronRight size={20} />
            </button>
          </>
        )}
      </div>
      {open != null && reels && <ReelsViewer reels={reels} start={open} onClose={() => setOpen(null)} />}
    </section>
  );
}

/** "See all" page: every live reel in a grid; tapping opens the full-screen viewer. */
export function ReelsPage() {
  const reels = useReels();
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => { document.title = 'Trending videos — Source Easy'; }, []);
  return (
    <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6" data-testid="reels-page">
      <nav className="mb-4 text-sm text-ink-500"><button type="button" className="hover:text-brand-700" onClick={() => go('/')}>Home</button><span className="mx-1.5">/</span><span className="text-ink-700">Trending videos</span></nav>
      <ReelsHeader />
      <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
        {!reels ? Array.from({ length: 10 }, (_, i) => <div key={i} className="skeleton aspect-[9/16] !rounded-[18px]" />)
          : reels.map((r, i) => <ReelGridCard key={r.id} reel={r} onOpen={() => setOpen(i)} />)}
      </div>
      {reels && reels.length === 0 && <p className="mt-10 text-center text-sm text-ink-500">No videos yet. <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => go('/products')}>Browse products</button></p>}
      {open != null && reels && <ReelsViewer reels={reels} start={open} onClose={() => setOpen(null)} />}
    </main>
  );
}

function ReelGridCard({ reel, onOpen }: { reel: Reel; onOpen: () => void }) {
  const reduced = usePrefersReducedMotion();
  const [hover, setHover] = useState(false);
  return (
    <div onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <ReelCard reel={reel} active={hover} near={hover} reduced={reduced} onOpen={onOpen} widthClass="w-full" />
    </div>
  );
}

/**
 * Full-screen vertical reels viewer: swipe/scroll up and down between videos (scroll-snap), tap to mute/unmute,
 * a prominent "Shop now" button to the product page, a close X. Esc / arrow keys on desktop.
 */
export function ReelsViewer({ reels, start, onClose, onShop, shopLabel }: { reels: Reel[]; start: number; onClose: () => void; onShop?: (r: Reel) => void; shopLabel?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [idx, setIdx] = useState(start);
  const [muted, setMuted] = useState(true);
  const [pulse, setPulse] = useState(0);
  const reduced = usePrefersReducedMotion();
  useEffect(() => {
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden';
    const el = box.current; if (el) el.scrollTop = start * el.clientHeight;
    return () => { document.body.style.overflow = prev; };
  }, [start]);
  useEffect(() => {
    const el = box.current; if (!el) return;
    let raf = 0;
    const on = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setIdx(Math.max(0, Math.min(reels.length - 1, Math.round(el.scrollTop / el.clientHeight))))); };
    el.addEventListener('scroll', on, { passive: true }); return () => { cancelAnimationFrame(raf); el.removeEventListener('scroll', on); };
  }, [reels.length]);
  const jump = useCallback((d: number) => {
    const el = box.current; if (!el) return;
    const n = Math.max(0, Math.min(reels.length - 1, idx + d));
    el.scrollTo({ top: n * el.clientHeight, behavior: reduced ? 'auto' : 'smooth' });
  }, [idx, reels.length, reduced]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowDown' || e.key === 'PageDown') { e.preventDefault(); jump(1); }
      else if (e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); jump(-1); }
      else if (e.key === 'm' || e.key === 'M') setMuted((m) => !m);
    };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, [jump, onClose]);
  const toggleMute = () => { setMuted((m) => !m); setPulse((p) => p + 1); };
  return createPortal(
    <div className="fixed inset-0 z-[200] bg-black text-white" role="dialog" aria-modal="true" aria-label="Trending videos" data-testid="reels-viewer">
      <div ref={box} className="no-scrollbar relative z-0 h-[100dvh] snap-y snap-mandatory overflow-y-auto overscroll-contain">
        {reels.map((r, i) => (
          <ViewerSlide key={r.id} reel={r} active={i === idx} near={Math.abs(i - idx) <= 1} muted={muted}
            onTap={toggleMute} pulse={i === idx ? pulse : 0} onShop={() => { if (onShop) onShop(r); else { onClose(); go(productHref(r)); } }} shopLabel={shopLabel} />
        ))}
      </div>
      <div className="pointer-events-none absolute inset-x-0 top-0 z-40 flex items-center justify-between p-3 sm:p-4">
        <div className="pointer-events-auto flex items-center gap-2 rounded-full bg-black/30 px-3 py-1.5 text-sm font-semibold backdrop-blur">
          <Flame size={16} className="text-warm-400" fill="currentColor" /> Trending
          <span className="text-xs font-normal text-white/70">{idx + 1}/{reels.length}</span>
        </div>
        <div className="pointer-events-auto flex items-center gap-2">
          <button type="button" onClick={toggleMute} aria-label={muted ? 'Unmute' : 'Mute'} className="grid h-10 w-10 place-items-center rounded-full bg-black/30 backdrop-blur transition hover:bg-black/50" data-testid="reels-mute">
            {muted ? <VolumeX size={19} /> : <Volume2 size={19} />}
          </button>
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-10 w-10 place-items-center rounded-full bg-black/30 backdrop-blur transition hover:bg-black/50" data-testid="reels-close">
            <X size={22} />
          </button>
        </div>
      </div>
      <div className="pointer-events-none absolute right-4 top-1/2 z-40 hidden -translate-y-1/2 flex-col gap-3 md:flex">
        <button type="button" aria-label="Previous video" disabled={idx === 0} onClick={() => jump(-1)} className="pointer-events-auto grid h-11 w-11 place-items-center rounded-full bg-white/15 backdrop-blur transition hover:bg-white/25 disabled:opacity-30"><ChevronLeft size={22} className="rotate-90" /></button>
        <button type="button" aria-label="Next video" disabled={idx === reels.length - 1} onClick={() => jump(1)} className="pointer-events-auto grid h-11 w-11 place-items-center rounded-full bg-white/15 backdrop-blur transition hover:bg-white/25 disabled:opacity-30"><ChevronRight size={22} className="rotate-90" /></button>
      </div>
    </div>,
    document.body,
  );
}

function ViewerSlide({ reel, active, near, muted, onTap, onShop, pulse, shopLabel }: {
  reel: Reel; active: boolean; near: boolean; muted: boolean; onTap: () => void; onShop: () => void; pulse: number; shopLabel?: string;
}) {
  const v = useRef<HTMLVideoElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const price = useReelPrice(reel);
  const poster = reel.posterUrl || reel.product.image?.url || reel.product.image?.cardUrl || undefined;
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    const el = v.current; if (!el) return;
    el.muted = muted;
    if (active && !paused) void el.play().catch(() => { el.muted = true; void el.play().catch(() => undefined); });
    else el.pause();
    if (!active) { try { el.currentTime = 0; } catch { /* not loaded */ } }
  }, [active, muted, paused, near]);
  useEffect(() => { if (!active) setPaused(false); }, [active]);
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    const tick = () => { const el = v.current; if (el && bar.current && el.duration) bar.current.style.transform = `scaleX(${Math.min(1, el.currentTime / el.duration)})`; raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick); return () => cancelAnimationFrame(raf);
  }, [active]);
  const showIcon = useMemo(() => pulse, [pulse]);
  return (
    <section className="relative flex h-[100dvh] snap-start snap-always items-center justify-center overflow-hidden" data-testid={`reel-slide-${reel.id}`}>
      {poster && <img src={poster} alt="" aria-hidden className="absolute inset-0 h-full w-full scale-110 object-cover opacity-40 blur-2xl" />}
      <div className="relative h-full w-full sm:aspect-[9/16] sm:h-[100dvh] sm:w-auto sm:max-w-full">
        {near ? (
          <video ref={v} src={reel.videoUrl} poster={poster} loop playsInline muted={muted} preload={active ? 'auto' : 'metadata'}
            className="absolute inset-0 h-full w-full bg-black object-cover sm:rounded-none" />
        ) : poster ? <img src={poster} alt="" className="absolute inset-0 h-full w-full object-cover" /> : null}
        <button type="button" aria-label={muted ? 'Tap to unmute' : 'Tap to mute'} onClick={onTap}
          onDoubleClick={() => setPaused((p) => !p)} className="absolute inset-0 z-10 cursor-pointer focus:outline-none" />
        {showIcon > 0 && (
          <span key={showIcon} className="reel-pop pointer-events-none absolute left-1/2 top-1/2 z-20 grid h-20 w-20 place-items-center rounded-full bg-black/45 backdrop-blur">
            {muted ? <VolumeX size={34} /> : <Volume2 size={34} />}
          </span>
        )}
        {paused && <span className="pointer-events-none absolute left-1/2 top-1/2 z-20 grid h-20 w-20 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-black/45"><Play size={34} fill="currentColor" /></span>}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-black/50 to-transparent" />
        <div className="pointer-events-none absolute inset-x-3 top-[62px] z-20 h-[3px] overflow-hidden rounded-full bg-white/25 sm:top-[70px]">
          <div ref={bar} className="h-full origin-left rounded-full bg-white" style={{ transform: 'scaleX(0)' }} />
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/90 via-black/45 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 z-20 p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:p-5">
          {reel.title && reel.title !== reel.product.title && <p className="mb-2 text-sm text-white/85 drop-shadow">{reel.title}</p>}
          <div className="flex items-center gap-3 rounded-2xl bg-white/10 p-2.5 ring-1 ring-white/15 backdrop-blur-md">
            {(reel.product.image?.cardUrl || reel.product.image?.url) && <img src={reel.product.image.cardUrl || reel.product.image.url || ''} alt="" className="h-12 w-12 shrink-0 rounded-xl object-cover" />}
            <div className="min-w-0 flex-1">
              <p className="line-clamp-2 text-sm font-semibold leading-snug">{reel.product.title}</p>
              {price ? <p className="text-sm font-bold text-white/95">{price}</p> : reel.product.moq != null ? <p className="text-xs text-white/75">MOQ {reel.product.moq} {reel.product.unit || 'pcs'}</p> : null}
            </div>
          </div>
          <a href={productHref(reel)} onClick={(e) => { e.preventDefault(); onShop(); }}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-full bg-white px-5 py-3.5 text-[15px] font-bold text-ink-900 shadow-lg transition hover:bg-white/90 active:scale-[.98]"
            data-testid="reels-shop-now">
            <ShoppingBag size={18} /> {shopLabel || 'Shop now · View product'}
          </a>
        </div>
      </div>
    </section>
  );
}
