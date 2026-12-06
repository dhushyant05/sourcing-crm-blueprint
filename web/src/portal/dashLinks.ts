/** Dashboard summary-card destinations. One item → the notification deep link; several → a filtered list. */
export type DashFilter = 'open' | 'action' | 'quotes' | 'orders' | 'ships';
export type DashCardKey = 'openRequests' | 'awaitingAction' | 'quotesToReview' | 'ordersInProgress' | 'shipments';
export type DashTarget = { kind: string; id?: string | null };

export const DASH_CARDS: { key: DashCardKey; filter: DashFilter; label: string }[] = [
  { key: 'openRequests', filter: 'open', label: 'Open requests' },
  { key: 'awaitingAction', filter: 'action', label: 'Awaiting your action' },
  { key: 'quotesToReview', filter: 'quotes', label: 'Quotes to review' },
  { key: 'ordersInProgress', filter: 'orders', label: 'Orders in progress' },
  { key: 'shipments', filter: 'ships', label: 'Shipments' },
];

export const DASH_FILTER_LABEL: Record<DashFilter, string> = {
  open: 'Open requests',
  action: 'Awaiting your action',
  quotes: 'Quotes to review',
  orders: 'Orders in progress',
  ships: 'Shipments',
};

export const DASH_FILTERS = DASH_CARDS.map((c) => c.filter);

export type CardLink = { filter: DashFilter; target?: DashTarget | null };

/** Hash to open for a summary card: a single record, or the list with that filter. */
export function cardHref(link: CardLink): string {
  const t = link.target;
  if (t?.kind === 'request' && t.id) {
    if (link.filter === 'quotes') return `#/r/${t.id}?focus=quote`;
    if (link.filter === 'orders' || link.filter === 'ships') return `#/r/${t.id}?focus=order`;
    return `#/r/${t.id}`;
  }
  if (t?.kind === 'shipping' && t.id) return `#/s/${t.id}`;
  if (t?.kind === 'premium' && t.id) return `#/premium/${t.id}`;
  if (t?.kind === 'support') return '#/support';
  return `#/?filter=${link.filter}`;
}

export function isDashFilter(v: string | null | undefined): v is DashFilter {
  return !!v && (DASH_FILTERS as string[]).includes(v);
}

export function requestMatchesFilter(r: { closed?: boolean; quotesWaiting?: number; stage?: string }, filter?: string | null): boolean {
  if (!filter) return true;
  const quotes = Number(r.quotesWaiting ?? 0);
  const stage = r.stage ?? '';
  if (filter === 'open') return !r.closed;
  if (filter === 'quotes' || filter === 'action') return quotes > 0;
  if (filter === 'orders') return stage === 'ORDER' || stage === 'SHIPPED';
  if (filter === 'ships') return stage === 'SHIPPED';
  return true;
}

export function shippingMatchesFilter(r: { quoteWaiting?: boolean; canReply?: boolean; status?: string }, filter?: string | null): boolean {
  if (!filter) return true;
  const waiting = !!r.quoteWaiting || !!r.canReply;
  if (filter === 'action') return waiting;
  if (filter === 'ships' || filter === 'open') return !['REJECTED', 'CANCELLED', 'DELIVERED'].includes(String(r.status ?? ''));
  if (filter === 'quotes' || filter === 'orders') return false;
  return true;
}
