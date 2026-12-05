/**
 * Email HTML sanitising and small parsing helpers for the in-app mailbox.
 * Received HTML is untrusted: scripts, styles that load things, forms, iframes, event handlers and javascript: URLs are
 * removed. Remote images never load automatically: their URL moves to data-src (the client only restores it when the user
 * clicks "Show images"); 1x1 tracking pixels are dropped entirely; inline cid: images point at our attachment URL.
 */
import sanitizeHtml from 'sanitize-html';

const ALLOWED_TAGS = [
  'a', 'abbr', 'b', 'blockquote', 'br', 'caption', 'center', 'code', 'col', 'colgroup', 'dd', 'del', 'div', 'dl', 'dt', 'em', 'font',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'ins', 'li', 'ol', 'p', 'pre', 's', 'small', 'span', 'strike', 'strong',
  'sub', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul',
];
const SAFE_CSS = /^[#(),.%\-\w\s'"!]*$/;
const CSS_PROPS = ['color', 'background-color', 'font-weight', 'font-style', 'font-size', 'font-family', 'text-align', 'text-decoration',
  'line-height', 'padding', 'padding-left', 'padding-right', 'padding-top', 'padding-bottom', 'margin', 'margin-left', 'margin-right',
  'margin-top', 'margin-bottom', 'border', 'border-collapse', 'width', 'max-width', 'height', 'vertical-align', 'white-space'];

export interface SanitizeResult { html: string; remoteImages: boolean }

/** `cid` maps Content-ID (without <>) to a URL we serve (an attachment of this message). */
export function sanitizeEmailHtml(html: string, cid: Record<string, string> = {}): SanitizeResult {
  let remote = false;
  const out = sanitizeHtml(String(html ?? '').slice(0, 2_000_000), {
    allowedTags: ALLOWED_TAGS,
    disallowedTagsMode: 'discard',
    allowedAttributes: {
      '*': ['style', 'align', 'valign', 'dir', 'title', 'width', 'height', 'bgcolor', 'colspan', 'rowspan', 'cellpadding', 'cellspacing', 'border'],
      a: ['href', 'target', 'rel', 'name'],
      img: ['src', 'alt', 'data-src', 'data-blocked'],
      font: ['color', 'face', 'size'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['https', 'http', 'data'] },
    allowProtocolRelative: false,
    allowedStyles: { '*': Object.fromEntries(CSS_PROPS.map((p) => [p, [SAFE_CSS]])) },
    transformTags: {
      a: (tag, attribs) => ({ tagName: 'a', attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer nofollow' } }),
      img: (tag, attribs) => {
        const src = String(attribs.src ?? '').trim();
        const a: Record<string, string> = { alt: attribs.alt ?? '' };
        if (attribs.width) a.width = attribs.width; if (attribs.height) a.height = attribs.height;
        if (attribs.style) a.style = attribs.style;
        if (/^cid:/i.test(src)) {
          const url = cid[src.slice(4).replace(/^<|>$/g, '').toLowerCase()];
          return url ? { tagName: 'img', attribs: { ...a, src: url } } : { tagName: 'span', attribs: {}, text: '' };
        }
        if (/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(src) && src.length < 300_000) return { tagName: 'img', attribs: { ...a, src } };
        if (/^https?:\/\//i.test(src)) {
          const tiny = (Number(attribs.width) <= 2 && Number(attribs.height) <= 2) || /(width|height)\s*:\s*[01]px/i.test(String(attribs.style ?? ''));
          if (tiny) return { tagName: 'span', attribs: {}, text: '' }; // tracking pixel
          remote = true;
          return { tagName: 'img', attribs: { ...a, 'data-src': src, 'data-blocked': '1' } };
        }
        return { tagName: 'span', attribs: {}, text: '' };
      },
    },
  });
  return { html: out, remoteImages: remote };
}

/** Our own composer output: same rules (users can paste anything), images allowed only from data:/our attachments. */
export function sanitizeComposerHtml(html: string): string {
  return sanitizeEmailHtml(html).html;
}

export function htmlToText(h: string): string {
  return String(h ?? '').replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h\d|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export const escapeHtml = (s: string) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const textToHtml = (t: string) => escapeHtml(t).replace(/\r?\n/g, '<br>');

export const snippetOf = (text: string) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 180);

/** "Re: Fwd: Hello" → "hello" (subject used as a last-resort thread key). */
export const normSubject = (s: string) => String(s ?? '').replace(/^\s*((re|fw|fwd|aw|wg|sv|回复|答复|转发)\s*(\[\d+\])?\s*[:：]\s*)+/i, '').replace(/\s+/g, ' ').trim().toLowerCase();

export const angleIds = (v: unknown): string[] => String(v ?? '').match(/<[^<>\s]+>/g) ?? [];
export const angle = (v: unknown): string | null => { const s = String(v ?? '').trim(); if (!s) return null; return s.startsWith('<') ? s : `<${s}>`; };

const EMAIL_RE = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;
export const isEmail = (s: string) => EMAIL_RE.test(s);
/** "A <a@x>, b@y" or ["a@x"] → [{email,name}] (lower-cased, de-duplicated, max 50). */
export function parseAddressList(v: unknown): { email: string; name: string | null }[] {
  const out: { email: string; name: string | null }[] = [];
  const push = (email: string, name: string | null) => { const e = email.trim().toLowerCase(); if (isEmail(e) && !out.some((x) => x.email === e)) out.push({ email: e, name: name?.trim().replace(/^"|"$/g, '').slice(0, 120) || null }); };
  const items = Array.isArray(v) ? v : String(v ?? '').split(/[,;](?=(?:[^"]*"[^"]*")*[^"]*$)/);
  for (const it of items) {
    if (it && typeof it === 'object') { push(String((it as any).email ?? (it as any).address ?? ''), (it as any).name ?? null); continue; }
    const s = String(it ?? ''); const m = /^(.*)<([^>]+)>\s*$/.exec(s);
    if (m) push(m[2]!, m[1]!); else push(s, null);
  }
  return out.slice(0, 50);
}
