import { describe, expect, it } from 'vitest';
import { cardHref, requestMatchesFilter, shippingMatchesFilter } from '../../web/src/portal/dashLinks.ts';

describe('dashboard card href (1 vs many)', () => {
  it('opens the request with the quote visible when there is exactly one quote to review', () => {
    expect(cardHref({ filter: 'quotes', target: { kind: 'request', id: 'L1' } })).toBe('#/r/L1?focus=quote');
  });
  it('opens the filtered list when there are several quotes to review', () => {
    expect(cardHref({ filter: 'quotes', target: null })).toBe('#/?filter=quotes');
    expect(cardHref({ filter: 'quotes' })).toBe('#/?filter=quotes');
  });
  it('uses the same notification deep links for a single action / shipment / premium item', () => {
    expect(cardHref({ filter: 'action', target: { kind: 'request', id: 'L2' } })).toBe('#/r/L2');
    expect(cardHref({ filter: 'action', target: { kind: 'shipping', id: 'S1' } })).toBe('#/s/S1');
    expect(cardHref({ filter: 'open', target: { kind: 'premium', id: 'P1' } })).toBe('#/premium/P1');
    expect(cardHref({ filter: 'ships', target: { kind: 'shipping', id: 'S2' } })).toBe('#/s/S2');
    expect(cardHref({ filter: 'orders', target: { kind: 'request', id: 'L3' } })).toBe('#/r/L3?focus=order');
  });
  it('filters list rows for each card', () => {
    expect(requestMatchesFilter({ closed: false, quotesWaiting: 1, stage: 'QUOTE_READY' }, 'quotes')).toBe(true);
    expect(requestMatchesFilter({ closed: false, quotesWaiting: 0, stage: 'SOURCING' }, 'quotes')).toBe(false);
    expect(requestMatchesFilter({ closed: false, quotesWaiting: 0, stage: 'ORDER' }, 'orders')).toBe(true);
    expect(requestMatchesFilter({ closed: true, quotesWaiting: 0, stage: 'DELIVERED' }, 'open')).toBe(false);
    expect(shippingMatchesFilter({ quoteWaiting: true }, 'action')).toBe(true);
    expect(shippingMatchesFilter({ quoteWaiting: false, canReply: false }, 'action')).toBe(false);
    expect(shippingMatchesFilter({ status: 'IN_TRANSIT' }, 'ships')).toBe(true);
    expect(shippingMatchesFilter({ status: 'IN_TRANSIT' }, 'quotes')).toBe(false);
  });
});
