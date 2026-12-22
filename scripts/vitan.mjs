// Фід Vitan для Prom: увесь асортимент з тематичних фідів https://vitan.in.ua/price/ (знижка дилера −23% на все).
// Ціна на Prom = РРЦ: для акційних товарів це <oldprice> (у фіді акційна ціна нижча за РРЦ і навіть за оптову),
// для решти — <price>. Без oldprice й «Акції», ≤10 фото, назва ≤130, без товарів без фото.
// node vitan.mjs <prom.xml> <out.xml> <тема>=<фід.xml> ...
import fs from 'fs';

const [, , feedF, outF, ...themes] = process.argv;
const tag = (s, t) => { const m = s.match(new RegExp(`<${t}>([^<]*)</${t}>`)); return m ? m[1] : ''; };
const esc = (s) => s.replace(/&(?!(amp|lt|gt|quot|apos|#\d+);)/g, '&amp;').replace(/</g, '&lt;');

// Категорії: тема (назва фіду) › підкатегорія з тематичного фіду. Перший фід, де є товар, виграє.
const cats = new Map(); // "Тема|Підкатегорія" -> {id, name, parent}
const getCat = (theme, sub) => {
  if (!cats.has(theme)) cats.set(theme, { id: String(cats.size + 1), name: theme });
  if (!sub || sub === theme) return cats.get(theme).id;
  const k = theme + '|' + sub;
  if (!cats.has(k)) cats.set(k, { id: String(cats.size + 1), name: sub, parent: cats.get(theme).id });
  return cats.get(k).id;
};
const catOf = new Map(); // vendorCode -> categoryId
for (const arg of themes) {
  const i = arg.indexOf('='), theme = arg.slice(0, i), x = fs.readFileSync(arg.slice(i + 1), 'utf8');
  const names = new Map([...x.matchAll(/<category id="(\d+)"[^>]*>([^<]*)</g)].map((m) => [m[1], m[2].trim()]));
  for (const m of x.matchAll(/<offer [^>]*>([\s\S]*?)<\/offer>/g)) {
    const vc = tag(m[1], 'vendorCode');
    if (vc && !catOf.has(vc)) catOf.set(vc, getCat(theme, names.get(tag(m[1], 'categoryId'))));
  }
}

const isBlade = (name) => /(^|\s)(н[iі]ж|нож[іi]в|ножем|сокира|мачете)(\s|$|[,.)])/i.test(name);

const xml = fs.readFileSync(feedF, 'utf8');
const seen = new Set();
const out = [];
const stat = { feed: 0, noTheme: 0, noPhoto: 0, blade: 0, dup: 0, noPrice: 0, kept: 0, inStock: 0, promoToRrc: 0, picsCut: 0, namesCut: 0 };
for (const m of xml.matchAll(/<offer ([^>]*)>([\s\S]*?)<\/offer>/g)) {
  stat.feed++;
  let [, attrs, body] = m;
  body = body.replace(/\\(&apos;|')/g, '$1'); // у фіді Vitan буває «м\'який»
  const vc = tag(body, 'vendorCode');
  // Товари без тематичного фіду — переважно деталі димарів, водостоків, вентиляції (лише в загальному prom.xml).
  // Але там же лежать і кілька акційних табуретів/столів/стільців — їх беремо в «Меблі».
  const nm0 = tag(body, 'name');
  const fb = /^(табурет)/i.test(nm0) ? 'Табурети' : /^(журнальний стіл|стіл|столик)/i.test(nm0) ? 'Столи'
    : /^(стілець|крісло)/i.test(nm0) ? 'Стільці' : /^комплект/i.test(nm0) ? 'Комплекти' : '';
  const cid = catOf.get(vc) || (fb && getCat('Меблі', fb));
  if (!cid) { stat.noTheme++; continue; }
  if (!catOf.has(vc)) stat.fallbackCat = (stat.fallbackCat || 0) + 1;
  if (seen.has(vc)) { stat.dup++; continue; }
  if (!/<picture>/.test(body)) { stat.noPhoto++; continue; }
  let name = tag(body, 'name');
  if (isBlade(name)) { stat.blade++; continue; }
  const price = +tag(body, 'price'), old = +tag(body, 'oldprice') || 0;
  const rrc = old > price ? old : price;
  if (!rrc) { stat.noPrice++; continue; }
  if (rrc !== price) stat.promoToRrc++;
  seen.add(vc);

  const avail = /available="true"/.test(attrs);
  if (avail) stat.inStock++;
  attrs = attrs.replace(/available="[^"]*"/, `available="${avail}"`).replace(/\s*in_stock="[^"]*"/, '');

  body = body.replace(/<price>[^<]*<\/price>/, `<price>${rrc}</price>`)
    .replace(/\s*<oldprice>[^<]*<\/oldprice>/g, '')
    .replace(/\s*<param name="Акція"[^>]*>[^<]*<\/param>/g, '');

  if (name.length > 130) {
    stat.namesCut++;
    const cut = name.slice(0, 130).replace(/\s+\S*$/, '').replace(/[\s,;(–-]+$/, '');
    body = body.replace(/<name>[^<]*<\/name>/, `<name>${cut}</name>`);
    name = cut;
  }
  let pi = 0;
  body = body.replace(/\s*<picture>([^<]*)<\/picture>/g, (s, u) => (++pi > 10 ? '' : s.replace(u, u.replace(/ /g, '%20'))));
  if (pi > 10) stat.picsCut++;

  if (/<categoryId>/.test(body)) body = body.replace(/<categoryId>[^<]*<\/categoryId>/, `<categoryId>${cid}</categoryId>`);
  else body = body.replace(/(<\/currencyId>)/, `$1\n<categoryId>${cid}</categoryId>`);

  out.push(`<offer ${attrs.trim()}>${body}</offer>`);
  stat.kept++;
}

if (stat.kept < 500) throw new Error(`Vitan: замало товарів (${stat.kept})`);
const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
const res = `<?xml version="1.0" encoding="UTF-8"?>
<yml_catalog date="${now}">
<shop>
<name>VITAN</name>
<currencies><currency id="UAH" rate="1"/></currencies>
<categories>
${[...cats.values()].map((c) => `<category id="${c.id}"${c.parent ? ` parentId="${c.parent}"` : ''}>${esc(c.name)}</category>`).join('\n')}
</categories>
<offers>
${out.join('\n')}
</offers>
</shop>
</yml_catalog>
`;
fs.writeFileSync(outF, res);
console.log(JSON.stringify(stat));
