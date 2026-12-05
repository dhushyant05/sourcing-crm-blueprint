import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { badgeLabel } from '../lib/live';

/**
 * Floating, draggable chat bubble. Drag it anywhere; on release it snaps to the nearest side edge. It stays clear of the
 * header, the bottom navigation / FABs (mobile) and the safe areas, and remembers its position (localStorage).
 * A tap (no drag) calls onTap. Keyboard: it is a normal button (Enter / Space open the chat).
 */
type Pos = { side: 'left' | 'right'; y: number }; // y = distance from the bottom edge in px
const SIZE = 56, EDGE = 16, TOP_RESERVE = 72;
const bottomReserve = () => (window.innerWidth < 1024 ? 88 : 24);
const clampY = (y: number) => Math.min(Math.max(y, bottomReserve()), Math.max(bottomReserve(), window.innerHeight - TOP_RESERVE - SIZE));

export function loadBubblePos(key: string): Pos | null {
  try { const p = JSON.parse(localStorage.getItem(key) ?? 'null'); if (p && (p.side === 'left' || p.side === 'right') && Number.isFinite(p.y)) return { side: p.side, y: Number(p.y) }; } catch { /* ignore */ }
  return null;
}

export function DraggableBubble({ storageKey = 'se-chat-bubble-v1', onTap, label, children, badge, testId }: {
  storageKey?: string; onTap: () => void; label: string; children: ReactNode; badge?: number; testId?: string;
}) {
  const [pos, setPos] = useState<Pos>(() => loadBubblePos(storageKey) ?? { side: 'right', y: bottomReserve() });
  const prevBadge = useRef(badge ?? 0);
  const [pulse, setPulse] = useState(false);
  useEffect(() => {
    const n = badge ?? 0;
    if (n > prevBadge.current) { setPulse(true); const t = setTimeout(() => setPulse(false), 1400); prevBadge.current = n; return () => clearTimeout(t); }
    prevBadge.current = n;
  }, [badge]);

  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const start = useRef<{ px: number; py: number; moved: boolean; id: number } | null>(null);
  const ref = useRef<HTMLButtonElement>(null);

  useEffect(() => { // keep it on screen after rotation / resize
    const f = () => setPos((p) => ({ ...p, y: clampY(p.y) }));
    f(); addEventListener('resize', f); return () => removeEventListener('resize', f);
  }, []);

  const onDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    start.current = { px: e.clientX, py: e.clientY, moved: false, id: e.pointerId };
    // Capture now so a fast drag that leaves the bubble keeps streaming moves to it.
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  };
  const onMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const s = start.current; if (!s || s.id !== e.pointerId) return;
    if (!s.moved && Math.hypot(e.clientX - s.px, e.clientY - s.py) < 6) return;
    s.moved = true;
    setDrag({ x: Math.min(Math.max(e.clientX - SIZE / 2, 4), window.innerWidth - SIZE - 4), y: Math.min(Math.max(e.clientY - SIZE / 2, 4), window.innerHeight - SIZE - 4) });
  };
  const finish = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    const s = start.current; start.current = null; if (!s) return;
    if (!s.moved) return; // a tap: the click handler opens the chat
    e.preventDefault();
    const cx = e.clientX, side: Pos['side'] = cx < window.innerWidth / 2 ? 'left' : 'right';
    const y = clampY(window.innerHeight - e.clientY - SIZE / 2);
    const next = { side, y };
    setPos(next); setDrag(null);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* private mode */ }
    // swallow the click that follows a drag
    const stop = (ev: Event) => { ev.stopPropagation(); ev.preventDefault(); ref.current?.removeEventListener('click', stop, true); };
    ref.current?.addEventListener('click', stop, true); setTimeout(() => ref.current?.removeEventListener('click', stop, true), 50);
  }, [storageKey]);

  const style: React.CSSProperties = drag
    ? { left: drag.x, top: drag.y, transition: 'none' }
    : { [pos.side]: `calc(${EDGE}px + env(safe-area-inset-${pos.side}, 0px))`, bottom: `calc(${pos.y}px + env(safe-area-inset-bottom, 0px))`, transition: 'left .2s, right .2s, bottom .2s' };
  return (
    <button ref={ref} type="button" data-testid={testId} aria-label={label} data-side={pos.side}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={finish} onPointerCancel={() => { start.current = null; setDrag(null); }}
      onClick={onTap} style={{ ...style, touchAction: 'none', width: SIZE, height: SIZE }}
      className="fixed z-[60] flex cursor-grab select-none items-center justify-center rounded-full bg-brand-600 text-white shadow-lift ring-4 ring-white/70 hover:bg-brand-700 active:cursor-grabbing dark:ring-ink-900/70">
      {children}
      {!!badge && badge > 0 && (
        <span data-testid="support-widget-badge" data-count={badge} className={`absolute -right-1 -top-1 min-w-[20px] rounded-full bg-rose-500 px-1 text-center text-[11px] font-semibold leading-5 text-white ${pulse ? 'se-badge-pulse' : ''}`}>{badgeLabel(badge)}
          {pulse && <span className="absolute inset-0 -z-10 rounded-full bg-rose-400 se-badge-ring" aria-hidden />}
        </span>
      )}
    </button>
  );
}
