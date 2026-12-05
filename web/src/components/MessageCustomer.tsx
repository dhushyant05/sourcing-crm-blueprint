import { Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Customer } from '../lib/types';
import { useApp } from '../lib/store';
import { SeenBadge, useCustomerSeen } from './CustomerSeen';

/** India side / Marketplace Team / super admin: write to the customer of this lead. It lands in the customer's own chat (portal + app). Never shown to China. */
export function MessageCustomer({ leadId }: { leadId: string }) {
  const { api, perms } = useApp(); const { t } = useTranslation();
  const [c, setC] = useState<Customer | null | undefined>(undefined);
  const [text, setText] = useState(''); const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const ok = perms.customers && !!api.messageCustomer;
  const seen = useCustomerSeen([ok ? c?.id : null]);
  useEffect(() => { if (!ok) return; let live = true; setC(undefined); api.leadCustomer(leadId).then((x) => live && setC(x)).catch(() => live && setC(null)); return () => { live = false; }; }, [api, leadId, ok]);
  if (!ok || !c) return null;
  const send = async () => {
    const m = text.trim(); if (!m || busy) return;
    setBusy(true); setMsg(null);
    try {
      const r = await api.messageCustomer!({ leadId, message: m });
      setText('');
      setMsg({ ok: true, text: t('msgCustomer.sent', { defaultValue: 'Sent. {{name}} will see it in their chat; replies appear in Chat → Customer support.', name: r.customerName || c.name }) });
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
    finally { setBusy(false); }
  };
  return (
    <section data-testid="message-customer" className="mt-5 rounded-xl border border-ink-100 p-3 dark:border-ink-800">
      <div className="mb-1 flex items-center gap-2 text-sm font-medium text-ink-900 dark:text-white"><Send size={16} />{t('msgCustomer.title', { defaultValue: 'Message the customer' })}<span className="ml-auto"><SeenBadge info={seen[c.id]} /></span></div>
      <p className="mb-2 text-xs text-ink-500">{t('msgCustomer.blurb', { defaultValue: 'Goes to {{name}} in their Source Easy chat (portal and app). The India ⇄ China chat below stays internal.', name: c.name })}</p>
      <div className="flex gap-2">
        <input data-testid="message-customer-input" className="input flex-1" value={text} maxLength={4000} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void send(); } }} placeholder={t('msgCustomer.placeholder', { defaultValue: 'Write to the customer…' })} />
        <button data-testid="message-customer-send" className="btn-primary" disabled={busy || !text.trim()} onClick={() => void send()}>{t('chat.send')}</button>
      </div>
      {msg && <p data-testid="message-customer-result" className={`mt-2 text-xs ${msg.ok ? 'text-emerald-700' : 'text-rose-600'}`}>{msg.text}</p>}
    </section>
  );
}
