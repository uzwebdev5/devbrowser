/**
 * Local (offline) language guess for the "translate this page?" offer. No text leaves the device for it. It is a
 * coarse heuristic (script + common words) for the eight supported languages, not a general language identifier.
 */
const WORDS: Record<string, string[]> = {
  en: ['the', 'and', 'of', 'to', 'is', 'in', 'that', 'for', 'with', 'are', 'this', 'you', 'not', 'on', 'it'],
  de: ['der', 'die', 'und', 'das', 'ist', 'nicht', 'mit', 'ein', 'eine', 'für', 'auf', 'den', 'von', 'zu', 'sich'],
  fr: ['le', 'la', 'les', 'des', 'est', 'une', 'et', 'pour', 'que', 'dans', 'pas', 'sur', 'avec', 'qui', 'vous'],
  es: ['el', 'la', 'los', 'las', 'de', 'que', 'y', 'en', 'un', 'una', 'es', 'por', 'con', 'para', 'del'],
  tr: ['ve', 'bir', 'bu', 'için', 'ile', 'değil', 'ama', 'çok', 'gibi', 'daha', 'da', 'de', 'olarak', 'kadar', 'veya'],
  uz: ['va', 'bu', 'uchun', 'bilan', 'bir', 'ham', 'emas', 'lekin', 'men', 'siz', 'yoki', 'bo‘lib', "bo'lib", 'qilib', 'haqida', 'bugun', 'ning', 'lar'],
};

export function detectLocalLanguage(sample: string): { lang: string; confident: boolean } | null {
  const text = sample.slice(0, 4000);
  const letters = text.match(/\p{L}/gu);
  if (!letters || letters.length < 20) return null;
  let cyr = 0;
  let han = 0;
  let latin = 0;
  for (const ch of letters) {
    if (/\p{Script=Cyrillic}/u.test(ch)) cyr++;
    else if (/\p{Script=Han}/u.test(ch)) han++;
    else if (/\p{Script=Latin}/u.test(ch)) latin++;
  }
  const n = letters.length;
  if (han / n > 0.3) return { lang: 'zh', confident: true };
  if (cyr / n > 0.5) {
    // Uzbek in Cyrillic uses ў қ ғ ҳ; Russian does not.
    return { lang: /[ўқғҳЎҚҒҲ]/.test(text) ? 'uz' : 'ru', confident: true };
  }
  if (latin / n < 0.5) return null;
  const tokens = text.toLowerCase().match(/[\p{L}‘'’]+/gu) ?? [];
  const score: Record<string, number> = {};
  for (const [lang, words] of Object.entries(WORDS)) {
    const set = new Set(words);
    score[lang] = tokens.reduce((a, t) => a + (set.has(t) ? 1 : 0), 0);
  }
  // Character hints
  if (/[ğşı]/i.test(text)) score['tr'] = (score['tr'] ?? 0) + 3;
  if (/o[‘'’`]|g[‘'’`]/i.test(text)) score['uz'] = (score['uz'] ?? 0) + 3;
  if (/[ñ¿¡]/.test(text)) score['es'] = (score['es'] ?? 0) + 3;
  if (/[äöüß]/i.test(text)) score['de'] = (score['de'] ?? 0) + 3;
  if (/[àâçèêëîôùû]/i.test(text)) score['fr'] = (score['fr'] ?? 0) + 3;
  const ranked = Object.entries(score).sort((a, b) => b[1] - a[1]);
  const [best, second] = ranked;
  if (!best || best[1] < 4) return null;
  return { lang: best[0], confident: best[1] >= (second?.[1] ?? 0) * 1.5 };
}

/** Lower-case base code: `zh-CN` -> `zh`, `uz_Latn` -> `uz`. */
export function baseLang(code: string): string {
  return code.trim().toLowerCase().split(/[-_]/)[0] ?? '';
}
