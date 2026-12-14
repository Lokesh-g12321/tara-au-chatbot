// Reply language: explicit choice, or auto-detect (incl. Indian languages typed in Roman letters).
// Reply-language options shown in the UI. "auto" = answer in whatever language/script the user wrote in.
export const LANGS: Record<string, string> = {
  en: 'English', hi: 'Hindi (Devanagari script)',
  bn: 'Bengali (Bangla script)', mr: 'Marathi (Devanagari script)', te: 'Telugu (Telugu script)', ta: 'Tamil (Tamil script)',
  gu: 'Gujarati (Gujarati script)', kn: 'Kannada (Kannada script)', ml: 'Malayalam (Malayalam script)', pa: 'Punjabi (Gurmukhi script)',
  or: 'Odia (Odia script)', ur: 'Urdu (Urdu script)', as: 'Assamese (Assamese script)',
};
export const LANG_HINT: Record<string, string> = Object.fromEntries(Object.entries(LANGS).map(([k, v]) => [k, `Language preference: reply in ${v}.`]));
LANG_HINT.auto = 'Language: first identify the language of the user\'s latest message, then reply in that same language and the same script. ' +
  'Romanized Indian languages count as that language, not English: e.g. "FD meeda interest entha vastundi" is Telugu in Roman letters, so reply in Telugu written in Roman letters; ' +
  '"evvalavu vatti" is Tamil in Roman letters. Exception: Hindi written in Roman letters (Hinglish, e.g. "kitna interest milega") gets a reply in plain English, never in Hinglish.';

// --- romanized Indian language detection -------------------------------------
// Models often mistake Romanized Telugu/Tamil/etc. for Hindi, so we spot common words and name the language explicitly.
// Hinglish (Hindi in Roman letters) is detected too, but only so the reply can be forced into English.
const ROMAN_LANGS: Record<string, string> = {
  Telugu: 'entha enta ela emi emiti undaa unda undi unnadi ledu kavali cheyali cheyyali vastundi meeda naaku naa mee chesthe avutundi enduku eppudu ekkada',
  Tamil: 'eppadi evvalavu enna irukku irukka venum vendum panna pannanum enakku ungal vatti eppo enga illai sollunga theriyuma',
  Kannada: 'hege eshtu beku illa ide madodu madbeku nanna nimma yaake elli yavaga gottu agutte',
  Malayalam: 'engane ethra venam undo cheyyan enikku ningal entha ille aanu evide eppol kittum',
  Bengali: 'kivabe koto ache achhe korbo korte amar apnar keno kothay hobe parbo bolun',
  Marathi: 'kasa kashi kiti aahe ahe kara majha maza tumcha kuthe kadhi pahije hoil sanga',
  Gujarati: 'kevi ketlu ketla che chhe karvu maru tamaru kya kyare joie thase',
  Punjabi: 'kiddan kinna kinne tuhada sada kithe kado chahida dasso',
  Hinglish: 'kya kaise kitna kitne hai hain mera meri mujhe aap karna chahiye milega kab kahan nahi',
};
const ROMAN_SETS = Object.entries(ROMAN_LANGS).map(([l, w]) => [l, new Set(w.split(' '))] as const);
export function detectRomanLang(text: string): string | null {
  if (/[^\x00-\x7F]/.test(text)) return null; // native script: the model handles it
  const words = text.toLowerCase().match(/[a-z]+/g) || [];
  let best: string | null = null, bestN = 0;
  for (const [lang, set] of ROMAN_SETS) {
    const n = words.filter((w) => set.has(w)).length;
    if (n > bestN) { best = lang; bestN = n; }
  }
  return bestN >= 2 || (bestN === 1 && words.length <= 6) ? best : null;
}

