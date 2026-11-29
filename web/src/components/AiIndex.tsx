import { Sparkles } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../lib/store';
import type { AiIndexStatus } from '../lib/api';

/** Super admin: state of the AI search (RAG) product index and the "Rebuild AI index" action. */
export function AiIndexCard() {
  const { api } = useApp();
  const [s, setS] = useState<AiIndexStatus | null>(null), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const load = useCallback(() => api.aiIndex!().then((v) => { setS(v); setErr(null); }).catch((e) => setErr((e as Error).message)), [api]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (!s?.running) return; const t = setInterval(() => void load(), 2000); return () => clearInterval(t); }, [s?.running, load]);
  const rebuild = async () => {
    if (!window.confirm('Re-embed every published product now? This calls the embeddings API once per 16 products.')) return;
    setBusy(true);
    try { await api.aiRebuild!(); await load(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <section className="card mt-6 p-6" data-testid="ai-index">
      <h2 className="flex items-center gap-2 font-semibold text-ink-900 dark:text-white"><Sparkles size={18} className="text-ink-400" />AI search index</h2>
      <p className="mt-1 text-sm text-ink-500">The search bar understands natural language once AI search is switched on (AI_SEARCH_ENABLED and OPENROUTER_API_KEY in the server .env). Products are embedded from public fields only and kept fresh automatically.</p>
      {err && <p className="mt-3 text-sm text-red-600">{err}</p>}
      {s && (
        <div className="mt-4 text-sm text-ink-700 dark:text-ink-200">
          <p>Status: <b data-testid="ai-index-state">{s.enabled ? (s.running ? 'Indexing…' : 'On') : 'Off (no key or disabled)'}</b>
            {s.enabled && <> · Indexed <b>{s.indexed}</b> of <b>{s.published}</b> published products · chat model <code>{s.model}</code> · embeddings <code>{s.embedModel}</code></>}</p>
          {s.lastRun && <p className="mt-1 text-xs text-ink-500">Last run {new Date(s.lastRun.at).toLocaleString()} ({s.lastRun.mode}): {s.lastRun.embedded} embedded, {s.lastRun.removed} removed{s.lastRun.error ? `, error: ${s.lastRun.error}` : ''}</p>}
          <button type="button" className="btn-primary mt-4" disabled={!s.enabled || s.running || busy} onClick={() => void rebuild()}>Rebuild AI index</button>
        </div>
      )}
    </section>
  );
}
