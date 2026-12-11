import { normAr, normDigits } from './util';

/**
 * Arabic → English product names for a nuts / spices / coffee / dates shop, without internet.
 * A shop glossary covers the usual words; English word order is rebuilt
 * ("لوز محمص" → "Roasted Almonds", "قهوة عربية بالهيل" → "Arabic Coffee with Cardamom").
 * Words not in the glossary come back in `unknown` (spelled in Latin letters meanwhile) so the
 * screen can look them up online.
 */

// class: n noun · a describing word (goes before its noun in English) · p package · u unit
type Cls = 'n' | 'a' | 'p' | 'u';
const RAW = `
لوز=Almonds:n|كاجو=Cashews:n|فستق=Pistachios:n|فستق حلبي=Pistachios:n|فول سوداني=Peanuts:n|فستق سوداني=Peanuts:n|بندق=Hazelnuts:n
جوز=Walnuts:n|عين جمل=Walnuts:n|جوز الهند=Coconut:n|جوز هند=Coconut:n|بيكان=Pecans:n|بقان=Pecans:n|مكاديميا=Macadamia:n|صنوبر=Pine Nuts:n
كستناء=Chestnuts:n|فستق برازيلي=Brazil Nuts:n|مكسرات=Nuts:n|مكسرات مشكلة=Mixed Nuts:n|مكس=Mix:n|كوكتيل=Cocktail:n
لب=Seeds:n|بذور=Seeds:n|بزر=Seeds:n|بذر=Seeds:n|لب ابيض=White Seeds:n|لب سوري=Syrian Seeds:n|دوار الشمس=Sunflower:a|عباد الشمس=Sunflower:a
بذور دوار الشمس=Sunflower Seeds:n|قرع=Pumpkin:a|بطيخ=Watermelon:a|حمص=Chickpeas:n|قضامة=Roasted Chickpeas:n|ذرة=Corn:n|فشار=Popcorn:n
زبيب=Raisins:n|تين=Figs:n|مشمش=Apricots:n|قمر الدين=Apricot Paste:n|برقوق=Prunes:n|خوخ=Peaches:n|كرز=Cherries:n|توت=Berries:n
توت بري=Cranberries:n|كرانبري=Cranberries:n|مانجو=Mango:n|اناناس=Pineapple:n|كيوي=Kiwi:n|فراولة=Strawberries:n|موز=Banana:n|تفاح=Apple:n
جوجي=Goji Berries:n|فواكه=Fruits:n|فواكه مجففة=Dried Fruits:n|مجفف=Dried:a|مجففة=Dried:a
تمر=Dates:n|تمور=Dates:n|رطب=Rutab Dates:n|عجوة=Ajwa:a|سكري=Sukkari:a|خلاص=Khalas:a|صقعي=Sagai:a|مجدول=Medjool:a|مجهول=Medjool:a
برحي=Barhi:a|صفاوي=Safawi:a|خضري=Khudri:a|دبس=Molasses:n|دبس تمر=Date Syrup:n|معجون تمر=Date Paste:n|عجينة=Paste:n|عجينة تمر=Date Paste:n
قهوة=Coffee:n|بن=Coffee:n|حبوب قهوة=Coffee Beans:n|بن حب=Whole Bean Coffee:n|قهوة عربية=Arabic Coffee:n|قهوة سعودية=Saudi Coffee:n
قهوة تركية=Turkish Coffee:n|قهوة مختصة=Specialty Coffee:n|قهوة مختصه=Specialty Coffee:n|اسبريسو=Espresso:n|كابتشينو=Cappuccino:n|لاتيه=Latte:n
شاي=Tea:n|شاي اخضر=Green Tea:n|شاي احمر=Black Tea:n|كرك=Karak:n|شاي كرك=Karak Tea:n
هيل=Cardamom:n|حبهان=Cardamom:n|زعفران=Saffron:n|قرنفل=Cloves:n|مسمار=Cloves:n|خولاني=Khawlani:a|هرري=Harari:a|شقراء=Blonde:a|شقرا=Blonde:a|اشقر=Blonde:a
تحميص=Roast:n|تحميص فاتح=Light Roast:a|تحميص متوسط=Medium Roast:a|تحميص غامق=Dark Roast:a|فاتح=Light:a|غامق=Dark:a|متوسط=Medium:a
محمص=Roasted:a|محمصة=Roasted:a|مشوي=Roasted:a|ني=Raw:a|نيء=Raw:a|نيئ=Raw:a|خام=Raw:a|مطحون=Ground:a|مطحونة=Ground:a|ناعم=Fine:a|خشن=Coarse:a
حب=Whole:a|حبوب=Beans:n
بهارات=Spices:n|بهار=Spice:n|بهارات مشكلة=Mixed Spices:n|سبع بهارات=Seven Spices:n|كمون=Cumin:n|كركم=Turmeric:n|قرفة=Cinnamon:n|دارسين=Cinnamon:n
زنجبيل=Ginger:n|فلفل=Pepper:n|فلفل اسود=Black Pepper:n|فلفل ابيض=White Pepper:n|فلفل احمر=Red Pepper:n|شطة=Chili:n|بابريكا=Paprika:n
كزبرة=Coriander:n|شمر=Fennel:n|يانسون=Anise:n|ينسون=Anise:n|كراوية=Caraway:n|حبة البركة=Black Seed:n|حبة سوداء=Black Seed:n|سمسم=Sesame:n
زعتر=Zaatar:n|سماق=Sumac:n|ملح=Salt:n|ملح بحري=Sea Salt:n|ليمون=Lemon:n|لومي=Dried Lime:n|لومي اسود=Black Lime:n|ورق غار=Bay Leaves:n
ورق الغار=Bay Leaves:n|نعناع=Mint:n|ميرمية=Sage:n|مرمية=Sage:n|بابونج=Chamomile:n|كركديه=Hibiscus:n|حلبة=Fenugreek:n|جوزة الطيب=Nutmeg:n
جوز الطيب=Nutmeg:n|بسباسة=Mace:n|محلب=Mahleb:n|مستكة=Mastic:n|مسكة=Mastic:n|فانيلا=Vanilla:n|كاري=Curry:n|ماسالا=Masala:n|ثوم=Garlic:n|بصل=Onion:n
كبسة=Kabsa:a|مندي=Mandi:a|برياني=Biryani:a|شاورما=Shawarma:a|مشاوي=Grill:a|دجاج=Chicken:a|لحم=Meat:a|سمك=Fish:a|رز=Rice:a|ارز=Rice:a
حلاوة=Halawa:n|حلاوة طحينية=Tahini Halawa:n|طحينة=Tahini:n|حلويات=Sweets:n|حلا=Sweets:n|معمول=Maamoul:n|كعك=Kaak:n|بسكويت=Biscuits:n
شوكولاتة=Chocolate:n|شوكولاته=Chocolate:n|شوكولا=Chocolate:n|شكولاتة=Chocolate:n|كاكاو=Cocoa:n|ملبس=Sugar-Coated Almonds:n|ملبن=Malban:n
راحة=Turkish Delight:n|حلقوم=Turkish Delight:n|راحة حلقوم=Turkish Delight:n|نوجا=Nougat:n|كراميل=Caramel:n|عسل=Honey:n|سكر=Sugar:n
سكر نبات=Rock Sugar:n|مربى=Jam:n|سمن=Ghee:n|زيت=Oil:n|زيت زيتون=Olive Oil:n|زيتون=Olives:n|جبن=Cheese:n|حليب=Milk:n|بودرة=Powder:n|مسحوق=Powder:n
مملح=Salted:a|مالح=Salted:a|حار=Spicy:a|حلو=Sweet:a|مدخن=Smoked:a|مقرمش=Crunchy:a|مغطى=Coated:a|محلى=Sweetened:a|عضوي=Organic:a|طبيعي=Natural:a
فاخر=Premium:a|ممتاز=Premium:a|سوبر=Super:a|جامبو=Jumbo:a|كبير=Large:a|وسط=Medium:a|صغير=Small:a|مقشر=Peeled:a|بقشر=In-Shell:a|بقشره=In-Shell:a
بدون ملح=Unsalted:a|بدون سكر=Sugar-Free:a|بدون قشر=Shelled:a|مكرمل=Caramelized:a|محشي=Stuffed:a|محشو=Stuffed:a|مقلي=Fried:a|طازج=Fresh:a|جديد=New:a
مشكل=Mixed:a|مشكلة=Mixed:a|ابيض=White:a|بيضاء=White:a|احمر=Red:a|حمراء=Red:a|اسود=Black:a|سوداء=Black:a|اصفر=Yellow:a|ذهبي=Golden:a|اخضر=Green:a|خضراء=Green:a
سوري=Syrian:a|تركي=Turkish:a|ايراني=Iranian:a|امريكي=American:a|هندي=Indian:a|سعودي=Saudi:a|يمني=Yemeni:a|افغاني=Afghan:a|مغربي=Moroccan:a
مصري=Egyptian:a|استرالي=Australian:a|اسباني=Spanish:a|صيني=Chinese:a|برازيلي=Brazilian:a|كولومبي=Colombian:a|اثيوبي=Ethiopian:a|كيني=Kenyan:a
القصيم=Qassim:a|المدينة=Madinah:a|الاحساء=Al-Ahsa:a|الخرج=Al-Kharj:a|جازان=Jazan:a|اليمن=Yemen:a|خولان=Khawlan:a|هدية=Gift:a|هدايا=Gift:a
كيس=Bag:p|اكياس=Bags:p|علبة=Box:p|علب=Boxes:p|عبوة=Pack:p|عبوات=Packs:p|برطمان=Jar:p|مرطبان=Jar:p|قارورة=Bottle:p|زجاجة=Bottle:p|ظرف=Sachet:p
كرتون=Carton:p|سطل=Tub:p|صندوق=Box:p|سلة=Basket:p|طبق=Tray:p|صحن=Plate:p
منديل=Tissues:n|مناديل=Tissues:n|كوب=Cup:n|اكواب=Cups:n|كاسات=Cups:n|فنجان=Cup:n|فناجين=Cups:n|دلة=Dallah:n|ترمس=Thermos:n|ماء=Water:n|مياه=Water:n
غ=g:u|غم=g:u|غرام=g:u|جرام=g:u|جم=g:u|ج=g:u|كغ=kg:u|كيلو=kg:u|كجم=kg:u|كلغ=kg:u|كيلوغرام=kg:u|كيلوجرام=kg:u|ك=kg:u|مل=ml:u|لتر=L:u|ل=L:u
حبه=pcs:u|حبات=pcs:u|قطعه=pcs:u|قطع=pcs:u
`;
const DICT = new Map<string, { en: string; c: Cls }>();
for (const item of RAW.split(/[|\n]/)) {
  const m = item.trim().match(/^(.+)=(.+):([napu])$/);
  if (m) DICT.set(normAr(m[1]), { en: m[2], c: m[3] as Cls });
}
const MAX_PHRASE = 3;
const SIZES: Record<string, string> = { 'نص كيلو': '½ kg', 'نصف كيلو': '½ kg', 'ربع كيلو': '¼ kg', 'ربع': '¼ kg', 'نص': '½ kg' };

// ---- Latin spelling for words outside the glossary (brand names, rare varieties)
const LAT: Record<string, string> = {
  'ا': 'a', 'أ': 'a', 'إ': 'i', 'آ': 'aa', 'ب': 'b', 'ت': 't', 'ث': 'th', 'ج': 'j', 'ح': 'h', 'خ': 'kh', 'د': 'd', 'ذ': 'dh', 'ر': 'r', 'ز': 'z',
  'س': 's', 'ش': 'sh', 'ص': 's', 'ض': 'd', 'ط': 't', 'ظ': 'z', 'ع': 'a', 'غ': 'gh', 'ف': 'f', 'ق': 'q', 'ك': 'k', 'ل': 'l', 'م': 'm', 'ن': 'n',
  'ه': 'h', 'ة': 'a', 'ى': 'a', 'ء': '', 'ؤ': 'o', 'ئ': 'e',
};
export function latinize(word: string): string {
  const w = word.replace(/[ً-ْـ]/g, '').replace(/^ال(?=..)/, '');
  let out = ''; let prevCons = false;
  for (let i = 0; i < w.length; i++) {
    const ch = w[i]; const last = i === w.length - 1;
    if (ch === 'و' || ch === 'ي') {
      const vowel = ch === 'و' ? (last ? 'u' : 'oo') : (last ? 'i' : 'ee');
      if (i === 0 || !prevCons) { out += ch === 'و' ? 'w' : 'y'; prevCons = true; } else { out += vowel; prevCons = false; }
      continue;
    }
    const l = LAT[ch]; if (l === undefined) { out += ch; prevCons = false; continue; }
    const vowelish = l === 'a' || l === 'i' || l === 'aa' || l === '' || l === 'o' || l === 'e';
    if (!vowelish && prevCons && out.length <= 2) out += 'a'; // only the first consonant pair gets a helper vowel
    out += l; prevCons = !vowelish;
  }
  return out ? out[0].toUpperCase() + out.slice(1) : word;
}

export const title = (s: string) => s.replace(/(^|[\s-])([a-z])/g, (_, a, b) => a + b.toUpperCase());

type Head = { kind: 'n' | 'w' | 'f' | 'p'; words: string[]; adj: string[] };

export function arToEn(arabic: string): { en: string; unknown: string[] } {
  const text = normDigits(arabic).replace(/[()،,\-–_/]+/g, ' ').replace(/(\d+(?:\.\d+)?)/g, ' $1 ').replace(/\s+/g, ' ').trim();
  if (!text) return { en: '', unknown: [] };
  const toks = text.split(' ');
  const nouns: Head = { kind: 'n', words: [], adj: [] };
  const tail: Head[] = []; let head: Head | null = null;
  const sizes: string[] = []; const unknown: string[] = [];
  let pendingNum: string | null = null; let mode: 'w' | 'f' | null = null;
  const look = (w: string) => DICT.get(normAr(w)) || DICT.get(normAr(w).replace(/^ال/, ''));

  const addNoun = (en: string) => {
    if (mode) { head = { kind: mode, words: [en], adj: [] }; tail.push(head); mode = null; return; }
    nouns.words.push(en); head = nouns;
  };
  const addAdj = (en: string) => { (head || nouns).adj.push(en); };

  for (let i = 0; i < toks.length;) {
    const t = toks[i];
    if (/^\d+(\.\d+)?$/.test(t)) { if (pendingNum) sizes.push(pendingNum); pendingNum = t; i++; continue; }
    // longest phrase first (فول سوداني, قهوة عربية, نص كيلو …)
    let hit: { en: string; c: Cls } | undefined; let len = 0;
    for (let n = Math.min(MAX_PHRASE, toks.length - i); n >= 1 && !hit; n--) {
      const ph = toks.slice(i, i + n).join(' ');
      if (SIZES[normAr(ph)] !== undefined || SIZES[ph] !== undefined) { sizes.push(SIZES[ph] ?? SIZES[normAr(ph)]); i += n; len = -1; break; }
      const d = look(ph); if (d) { hit = d; len = n; }
    }
    if (len === -1) continue;
    if (hit) {
      i += len;
      if (hit.c === 'u') { sizes.push(`${pendingNum ?? (hit.en === 'kg' ? '1' : '')} ${hit.en}`.trim()); pendingNum = null; continue; }
      if (hit.c === 'p') { head = { kind: 'p', words: [hit.en], adj: [] }; tail.push(head); continue; }
      if (hit.c === 'a') { if (mode) addNoun(hit.en); else addAdj(hit.en); continue; }
      addNoun(hit.en); continue;
    }
    i++;
    const nw = normAr(t);
    if (nw === 'و') { if (mode === null && head === nouns) nouns.words.push('&'); continue; }
    if (nw === 'مع') { mode = 'w'; continue; }
    if (nw === 'من') { mode = 'f'; continue; }
    if (nw === 'بدون') { mode = null; continue; }
    // prefixes: بال/ب (with), و (and), ال (the)
    const pre = [['بال', 'w'], ['ب', 'w'], ['وال', '&'], ['و', '&'], ['ال', '']] as const;
    let done = false;
    for (const [p, kind] of pre) {
      if (!nw.startsWith(p) || nw.length <= p.length + 1) continue;
      const d = look(t.slice(p.length)); if (!d || d.c === 'u') continue;
      if (kind === 'w') { mode = 'w'; if (d.c === 'a') { addNoun(d.en); } else if (d.c === 'p') { head = { kind: 'p', words: [d.en], adj: [] }; tail.push(head); mode = null; } else addNoun(d.en); }
      else if (kind === '&') { if (head === nouns && d.c === 'n') { nouns.words.push('&'); addNoun(d.en); } else if (d.c === 'a') addAdj(d.en); else addNoun(d.en); }
      else { if (d.c === 'a') addAdj(d.en); else addNoun(d.en); }
      done = true; break;
    }
    if (done) continue;
    // not in the glossary: spell it in Latin letters; after a noun it is usually a variety or brand ("قهوة شاجي")
    unknown.push(t);
    const lat = latinize(t);
    if (mode) addNoun(lat); else if (head) addAdj(lat); else addNoun(lat);
  }
  if (pendingNum) sizes.push(pendingNum);

  const group = (h: Head) => [...h.adj, ...h.words].join(' ');
  const out: string[] = [];
  if (nouns.words.length || nouns.adj.length) out.push(group(nouns));
  for (const h of tail.filter((x) => x.kind === 'w')) out.push('with ' + group(h));
  for (const h of tail.filter((x) => x.kind === 'f')) out.push('from ' + group(h));
  out.push(...sizes);
  for (const h of tail.filter((x) => x.kind === 'p')) out.push(group(h));
  const en = title(out.join(' ').replace(/\s+/g, ' ').replace(/^& | &$/g, '').trim())
    .replace(/\bWith\b/g, 'with').replace(/\bFrom\b/g, 'from').replace(/(\d+(?:\.\d+)?|½|¼) (G|Kg|Ml|Pcs)\b/g, (_, n, u) => `${n} ${u.toLowerCase()}`);
  return { en, unknown };
}
