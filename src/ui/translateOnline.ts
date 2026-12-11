import { arToEn, latinize, title } from '../core/translate';

/**
 * Online help for words the shop glossary does not know (MyMemory: free, no account, about 5,000
 * characters a day per connection). Answers are remembered on the device, so each word is asked once.
 */
const KEY = 'souq-pos:tr';
let memo: Record<string, string> | null = null;
const cache = () => { if (!memo) { try { memo = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { memo = {}; } } return memo!; };

export async function translateWord(ar: string): Promise<string | null> {
  const c = cache(); if (c[ar]) return c[ar];
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 3500);
  try {
    const r = await fetch(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(ar)}&langpair=ar|en`, { signal: ctl.signal });
    const j = await r.json();
    let en = String(j?.responseData?.translatedText || '').trim().replace(/[.]+$/, '');
    if (Number(j?.responseStatus) !== 200 || !en || /[\u0600-\u06FF]/.test(en) || /MYMEMORY|QUERY|INVALID|LIMIT|WARNING/i.test(en) || en.length > 40) return null;
    c[ar] = en; try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* storage full: still fine */ }
    return en;
  } catch { return null; } finally { clearTimeout(timer); }
}

/** English name from the shop glossary, at once and offline; `unknown` = words worth asking online. */
export function englishName(arabic: string): { now: string; unknown: string[] } {
  const r = arToEn(arabic); const c = cache();
  let now = r.en; const unknown: string[] = [];
  for (const w of r.unknown) {
    if (c[w]) now = now.replace(latinize(w), title(c[w])); // looked up before: use it straight away
    else if (w.replace(/[ً-ْـ]/g, '').length >= 3 && unknown.length < 3) unknown.push(w);
  }
  return { now, unknown };
}

/** Same name with the unknown words looked up online; null when nothing better was found. */
export async function improveEnglish(arabic: string): Promise<string | null> {
  const { now, unknown } = englishName(arabic);
  let en = now; let changed = false;
  for (const w of unknown) {
    const tr = await translateWord(w);
    if (tr) { en = en.replace(latinize(w), title(tr)); changed = true; }
  }
  return changed ? en : null;
}
