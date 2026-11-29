import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Loader2, Search, Sparkles } from 'lucide-react';
import { publicCatalog } from './api';
import { ProductCard } from './ProductCard';
import type { Product } from './types';

/** AI search (RAG) client. Every AI affordance is gated on /api/search/ai/status; while it reports disabled, nothing changes. */
export type AiStatus = { enabled: boolean; rag: boolean; examples: string[] };
export type AiChip = { kind: string; label: string };
export type AiResult = {
  enabled: boolean; aiUsed: boolean; fallback: 'disabled' | 'error' | 'limit' | null; query: string;
  understood: string | null; chips: AiChip[]; refinements: string[]; data: Product[]; total: number;
  retrieval: { mode: string; relaxed: string[] } | null;
};
export type Suggestion = { type: 'product' | 'category'; label: string; slug: string };

const OFF: AiStatus = { enabled: false, rag: false, examples: [] };
let statusP: Promise<AiStatus> | null = null;
export function fetchAiStatus(): Promise<AiStatus> {
  statusP ??= fetch('/api/search/ai/status').then((r) => (r.ok ? r.json() : OFF)).then((j) => ({ enabled: j?.enabled === true, rag: j?.rag === true, examples: Array.isArray(j?.examples) ? j.examples.filter((x: unknown) => typeof x === 'string').slice(0, 8) : [] })).catch(() => OFF);
  return statusP;
}
export function useAiStatus(): AiStatus {
  const [s, setS] = useState<AiStatus>(OFF);
  useEffect(() => { let on = true; void fetchAiStatus().then((v) => { if (on) setS(v); }); return () => { on = false; }; }, []);
  return s;
}

export async function aiSearch(q: string, signal?: AbortSignal): Promise<AiResult> {
  const r = await fetch('/api/search/ai', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ q, limit: 24 }), signal });
  if (!r.ok) throw new Error(r.status === 429 ? 'rate' : 'failed');
  return r.json();
}

function go(path: string) { history.pushState({}, '', path); dispatchEvent(new PopStateEvent('popstate')); }
export const aiSearchPath = (q: string) => `/search?q=${encodeURIComponent(q)}`;

/** Rotating example prompts as placeholder text (paused while the shopper is typing). */
export function useRotatingPlaceholder(examples: string[], active: boolean, fallback: string) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (!active || examples.length < 2) return;
    if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t = setInterval(() => setI((x) => (x + 1) % examples.length), 3600);
    return () => clearInterval(t);
  }, [active, examples.length]);
  return active && examples.length ? examples[i % examples.length]! : fallback;
}

/** Typeahead for the search bar (titles and categories only; no model call on the server). */
export function useSuggestions(q: string, enabled: boolean) {
  const [list, setList] = useState<Suggestion[]>([]);
  useEffect(() => {
    const t = q.trim();
    if (!enabled || t.length < 2) { setList([]); return; }
    const ctl = new AbortController();
    const h = setTimeout(() => {
      fetch(`/api/search/ai/suggest?q=${encodeURIComponent(t)}`, { signal: ctl.signal }).then((r) => (r.ok ? r.json() : { data: [] }))
        .then((j) => setList(Array.isArray(j?.data) ? j.data.slice(0, 9) : [])).catch(() => undefined);
    }, 180);
    return () => { clearTimeout(h); ctl.abort(); };
  }, [q, enabled]);
  return list;
}

export function SuggestList({ items, active, onPick }: { items: Suggestion[]; active: number; onPick: (s: Suggestion) => void }) {
  if (!items.length) return null;
  return (
    <ul role="listbox" data-testid="ai-suggest" className="absolute left-0 right-0 top-full z-40 mt-2 overflow-hidden rounded-2xl border border-ink-100 bg-white py-1 text-sm shadow-lift">
      {items.map((s, i) => (
        <li key={`${s.type}-${s.slug}`} role="option" aria-selected={i === active}>
          <button type="button" onMouseDown={(e) => { e.preventDefault(); onPick(s); }}
            className={`flex w-full items-center gap-2 px-4 py-2 text-left ${i === active ? 'bg-warm-50' : 'hover:bg-warm-50'}`}>
            <Search size={14} className="shrink-0 text-ink-300" />
            <span className="min-w-0 flex-1 truncate text-ink-800">{s.label}</span>
            <span className="shrink-0 rounded-full bg-ink-50 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-ink-500">{s.type === 'category' ? 'Category' : 'Product'}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

const chipTone: Record<string, string> = {
  translated: 'bg-violet-50 text-violet-700 ring-violet-100', price: 'bg-emerald-50 text-emerald-700 ring-emerald-100',
  moq: 'bg-amber-50 text-amber-700 ring-amber-100', category: 'bg-sky-50 text-sky-700 ring-sky-100',
};
function Chip({ c }: { c: AiChip }) {
  return <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium ring-1 ${chipTone[c.kind] ?? 'bg-white text-ink-700 ring-ink-200'}`}>{c.label}</span>;
}

/** /search?q=…: AI results with the "AI understood" summary and chips. Any failure shows the normal keyword results instead. */
export function AiSearchPage({ query }: { query: string }) {
  const status = useAiStatus();
  const [res, setRes] = useState<AiResult | null>(null);
  const [plain, setPlain] = useState<{ data: Product[]; note: string } | null>(null);
  const [busy, setBusy] = useState(true);
  const seq = useRef(0);
  useEffect(() => {
    const q = query.trim();
    if (!q) { setBusy(false); setRes(null); setPlain(null); return; }
    const my = ++seq.current; const ctl = new AbortController();
    setBusy(true); setRes(null); setPlain(null);
    void (async () => {
      try {
        const r = await aiSearch(q, ctl.signal);
        if (my !== seq.current) return;
        if (r.aiUsed) setRes(r); else setPlain({ data: r.data, note: r.fallback === 'limit' ? 'AI search is busy right now, so these are standard results.' : 'Showing standard search results.' });
      } catch (e) {
        if (my !== seq.current || (e as Error).name === 'AbortError') return;
        try { const p = await publicCatalog.products({ q, limit: 48 }); if (my === seq.current) setPlain({ data: p.data, note: (e as Error).message === 'rate' ? 'You are searching quickly. Showing standard results for now.' : 'AI search is unavailable, showing standard results.' }); }
        catch { if (my === seq.current) setPlain({ data: [], note: 'Search is unavailable right now. Please try again.' }); }
      } finally { if (my === seq.current) setBusy(false); }
    })();
    return () => ctl.abort();
  }, [query]);
  const q = query.trim();
  const data = res?.data ?? plain?.data ?? [];
  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6" data-testid="ai-search-page">
      <div className="flex items-center gap-2 text-sm text-ink-500"><Sparkles size={16} className="text-warm-500" />{status.enabled || res ? 'AI search' : 'Search'}</div>
      <h1 className="mt-1 text-2xl font-semibold tracking-tight text-ink-800 sm:text-3xl">{q ? <>Results for “{q}”</> : 'Search products'}</h1>
      {busy && (
        <div data-testid="ai-loading" role="status" className="mt-6">
          <div className="flex items-center gap-2 rounded-2xl border border-warm-100 bg-warm-50 px-4 py-3 text-sm text-ink-700">
            <Loader2 size={16} className="animate-spin text-warm-500" /><span>Understanding your search and finding the best matches…</span>
          </div>
          <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {Array.from({ length: 8 }, (_, i) => <div key={i} className="animate-pulse overflow-hidden rounded-xl border border-ink-100 bg-white"><div className="aspect-square bg-ink-100" /><div className="space-y-2 p-3"><div className="h-3 w-3/4 rounded bg-ink-100" /><div className="h-3 w-1/3 rounded bg-ink-100" /></div></div>)}
          </div>
        </div>
      )}
      {!busy && res && (
        <section className="mt-5 rounded-2xl border border-warm-100 bg-gradient-to-br from-warm-50 to-white p-4" data-testid="ai-understood">
          <p className="flex items-start gap-2 text-sm text-ink-800"><Sparkles size={16} className="mt-0.5 shrink-0 text-warm-500" /><span><span className="font-semibold">AI understood: </span>{res.understood}</span></p>
          {res.chips.length > 0 && <div className="mt-3 flex flex-wrap gap-2" data-testid="ai-chips">{res.chips.map((c, i) => <Chip key={`${c.kind}-${i}`} c={c} />)}</div>}
          {res.retrieval && res.retrieval.relaxed.length > 0 && <p className="mt-3 text-xs text-ink-500">No exact match, so we relaxed: {res.retrieval.relaxed.join(', ')}.</p>}
        </section>
      )}
      {!busy && plain && <p className="mt-5 rounded-xl bg-ink-50 px-4 py-3 text-sm text-ink-600" data-testid="ai-fallback-note">{plain.note}</p>}
      {!busy && (
        <>
          <p className="mt-4 text-sm text-ink-500">{data.length} product{data.length === 1 ? '' : 's'}</p>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{data.map((p) => <ProductCard key={p.id} product={p} />)}</div>
          {!data.length && <p className="mt-10 text-ink-500" data-testid="ai-empty">No products match that search yet. Try fewer words, or <button type="button" className="text-brand-700 underline" onClick={() => go('/#quote')}>tell us what you need</button> and we will source it.</p>}
          {res && res.refinements.length > 0 && (
            <div className="mt-8" data-testid="ai-refinements">
              <h2 className="text-sm font-semibold text-ink-800">Try also</h2>
              <div className="mt-2 flex flex-wrap gap-2">
                {res.refinements.map((r) => <button key={r} type="button" onClick={() => go(aiSearchPath(r))} className="inline-flex items-center gap-1.5 rounded-full border border-ink-200 bg-white px-3 py-1.5 text-sm text-ink-700 hover:border-warm-500 hover:text-brand-700"><Sparkles size={12} className="text-warm-500" />{r}</button>)}
              </div>
            </div>
          )}
          {q && <button type="button" onClick={() => go(`/products?q=${encodeURIComponent(q)}`)} className="mt-8 inline-flex items-center gap-1 text-sm text-brand-700 hover:underline">Search all products for “{q}” <ArrowRight size={14} /></button>}
        </>
      )}
    </div>
  );
}
