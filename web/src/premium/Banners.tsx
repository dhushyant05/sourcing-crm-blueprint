import { useEffect, useState } from 'react';
import type { PremiumBanner } from './api';

/** Promo banners inside the premium section: one at a time, auto-advancing; mobile artwork on small screens. */
export function PremiumBanners({ banners }: { banners: PremiumBanner[] }) {
  const [i, setI] = useState(0);
  useEffect(() => { if (banners.length < 2) return; const t = setInterval(() => setI((x) => (x + 1) % banners.length), 6000); return () => clearInterval(t); }, [banners.length]);
  if (!banners.length) return null;
  const b = banners[i % banners.length];
  const img = (
    <picture>
      {b.mobileUrl && <source media="(max-width: 640px)" srcSet={b.mobileUrl} />}
      <img src={b.imageUrl} alt={b.title || 'Source Easy offer'} className="aspect-[2/1] w-full rounded-2xl object-cover sm:aspect-[4/1]" />
    </picture>
  );
  return (
    <div className="relative" data-testid="premium-banners">
      {b.link ? <a href={b.link}>{img}</a> : img}
      {banners.length > 1 && <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 gap-1.5">{banners.map((x, k) => <button key={x.id} aria-label={`Banner ${k + 1}`} onClick={() => setI(k)} className={`h-2 rounded-full transition-all ${k === i ? 'w-6 bg-white' : 'w-2 bg-white/60'}`} />)}</div>}
    </div>
  );
}
