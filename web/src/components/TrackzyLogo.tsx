import { useEffect } from 'react';

// Official Trackzy logo assets (public/trackzy-*.png), trimmed from the artwork the owner supplied.
// - /trackzy-logo.png      full stacked logo (pin illustration + "Trackzy" wordmark), for hero / cards
// - /trackzy-logo-wide.png horizontal lockup (illustration beside the wordmark), for headers and banners
// - /trackzy-icon.png      the pin illustration alone, for compact badges and the trackzy.in favicon

/** Horizontal Trackzy lockup. className sets the height, e.g. "h-10". */
export function TrackzyLogoWide({ className = 'h-10', alt = 'Trackzy' }: { className?: string; alt?: string }) {
  return <img src="/trackzy-logo-wide.png" alt={alt} width={1200} height={420} decoding="async" className={'w-auto object-contain ' + className} data-testid="trackzy-logo-wide" />;
}

/** Full stacked Trackzy logo. className sets the height, e.g. "h-48". */
export function TrackzyLogoFull({ className = 'h-48', alt = 'Trackzy' }: { className?: string; alt?: string }) {
  return <img src="/trackzy-logo.png" alt={alt} width={679} height={790} decoding="async" className={'w-auto object-contain ' + className} data-testid="trackzy-logo" />;
}

/** Trackzy pin mark, for compact badges. Decorative by default (alt=""). */
export function TrackzyMark({ className = 'h-6 w-6', alt = '' }: { className?: string; alt?: string }) {
  return <img src="/trackzy-icon.png" alt={alt} width={256} height={256} decoding="async" className={'shrink-0 object-contain ' + className} data-testid="trackzy-mark" />;
}

export const isTrackzyHost = () => typeof location !== 'undefined' && /^(www\.)?trackzy\.in$/i.test(location.hostname);

/** On trackzy.in the browser tab shows the Trackzy favicon and title instead of Source Easy's. */
export function useTrackzyTab(title = 'Trackzy — Shipping & China Drop & Ship') {
  useEffect(() => {
    if (!isTrackzyHost()) return;
    const prevTitle = document.title;
    document.title = title;
    const links = [...document.head.querySelectorAll<HTMLLinkElement>('link[rel~="icon"], link[rel="apple-touch-icon"]')];
    const saved = links.map((l) => ({ l, href: l.getAttribute('href'), sizes: l.getAttribute('sizes'), type: l.getAttribute('type') }));
    for (const l of links) {
      l.removeAttribute('type');
      if (l.rel === 'apple-touch-icon') { l.setAttribute('href', '/trackzy-icon-180.png'); l.setAttribute('sizes', '180x180'); }
      else { l.setAttribute('href', l.getAttribute('sizes') === '32x32' ? '/trackzy-icon-32.png' : '/trackzy-icon.png'); if (l.getAttribute('sizes') === 'any') l.setAttribute('sizes', '256x256'); }
    }
    return () => {
      document.title = prevTitle;
      for (const { l, href, sizes, type } of saved) {
        if (href) l.setAttribute('href', href);
        if (sizes) l.setAttribute('sizes', sizes); else l.removeAttribute('sizes');
        if (type) l.setAttribute('type', type);
      }
    };
  }, [title]);
}
