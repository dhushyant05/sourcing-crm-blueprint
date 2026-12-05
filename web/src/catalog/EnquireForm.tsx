import type { Product } from './types';
import { RequestGate } from '../components/RequestGate';
import type { QuoteType } from './quoteForm';

/**
 * Product / general enquiry slot. Anonymous enquiries are closed: visitors are asked to log in or register, and signed-in
 * customers raise the request in the portal (product and quantity are carried over to the form).
 */
export function EnquireForm({ product, inquiryNote, defaultQty, defaultKind }: {
  product?: Product; onDone?: () => void; inquiryNote?: string; defaultQty?: string; defaultKind?: QuoteType;
}) {
  return <RequestGate kind={defaultKind === 'SHIPPING' ? 'SHIPPING' : 'SOURCING'}
    prefill={product ? { product: product.title, quantity: defaultQty, message: inquiryNote ? `Selected: ${inquiryNote}` : undefined } : undefined} />;
}
