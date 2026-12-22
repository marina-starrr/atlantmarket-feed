// Фід Vitan для Prom: лише товари з прайсу дилера, ціна = РРЦ з прайсу.
// node vitan.mjs <prom.xml> <vitan-rrc.json> <out.xml> [<feed з підкатегоріями>...]
import fs from 'fs';

const [, , feedF, rrcF, outF, ...catFeeds] = process.argv;
const xml = fs.readFileSync(feedF, 'utf8');
const { rrc } = JSON.parse(fs.readFileSync(rrcF, 'utf8'));
const tag = (s, t) => { const m = s.match(new RegExp(`<${t}>([^<]*)</${t}>`)); return m ? m[1] : ''; };
const esc = (s) => s.replace(/&(?!(amp|lt|gt|quot|apos|#\d+);)/g, '&amp;').replace(/</g, '&lt;');

// Підкатегорії з тематичних фідів Vitan (у prom.xml в частини товарів категорії немає).
const cats = new Map(); // назва -> id
const catOf = new Map(); // vendorCode -> назва
const catId = (n) => { if (!cats.has(n)) cats.set(n, String(cats.size + 1)); return cats.get(n); };
for (const f of catFeeds) {
  const x = fs.readFileSync(f, 'utf8');
  const names = new Map([...x.matchAll(/<category id="(\d+)"[^>]*>([^<]*)</g)].map((m) => [m[1], m[2].trim()]));
  for (const m of x.matchAll(/<offer [^>]*>([\s\S]*?)<\/offer>/g)) {
    const n = names.get(tag(m[1], 'categoryId'));
    if (n && !catOf.has(tag(m[1], 'vendorCode'))) catOf.set(tag(m[1], 'vendorCode'), n);
  }
}
const guessCat = (name) =>
  /табурет/i.test(name) ? 'Табурети' : /стіл|столик/i.test(name) ? 'Столи' :
  /шезлонг/i.test(name) ? 'Шезлонги' : /розкладачк|ліжк/i.test(name) ? 'Розкладачки' :
  /крісл/i.test(name) ? 'Крісла' : 'Кемпінгові стільці';

const isBlade = (name) => /(^|\s)(н[iі]ж|нож[іi]в|ножем|сокира|мачете)(\s|$|[,.)])/i.test(name);

const seen = new Set();
const out = [];
const stat = { feed: 0, notInPrice: 0, blade: 0, dup: 0, kept: 0, inStock: 0, priceChanged: 0, picsCut: 0, namesCut: 0, guessedCat: 0 };
for (const m of xml.matchAll(/<offer ([^>]*)>([\s\S]*?)<\/offer>/g)) {
  stat.feed++;
  let [, attrs, body] = m;
  body = body.replace(/\\(&apos;|')/g, '$1'); // у фіді Vitan буває «м\'який»
  const vc = tag(body, 'vendorCode');
  if (!rrc[vc]) { stat.notInPrice++; continue; }
  if (seen.has(vc)) { stat.dup++; continue; }
  let name = tag(body, 'name');
  if (isBlade(name)) { stat.blade++; continue; }
  seen.add(vc);

  const avail = /available="true"/.test(attrs);
  if (avail) stat.inStock++;
  attrs = attrs.replace(/available="[^"]*"/, `available="${avail}"`).replace(/\s*in_stock="[^"]*"/, '');

  if (+tag(body, 'price') !== rrc[vc]) stat.priceChanged++;
  body = body.replace(/<price>[^<]*<\/price>/, `<price>${rrc[vc]}</price>`)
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

  let cn = catOf.get(vc);
  if (!cn) { cn = guessCat(name); stat.guessedCat++; }
  body = body.replace(/<categoryId>[^<]*<\/categoryId>/, `<categoryId>${catId(cn)}</categoryId>`);
  if (!/<categoryId>/.test(body)) body = body.replace(/(<\/currencyId>)/, `$1\n<categoryId>${catId(cn)}</categoryId>`);

  out.push(`<offer ${attrs.trim()}>${body}</offer>`);
  stat.kept++;
}

if (stat.kept < 50) throw new Error(`Vitan: замало товарів (${stat.kept})`);
const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
const res = `<?xml version="1.0" encoding="UTF-8"?>
<yml_catalog date="${now}">
<shop>
<name>VITAN</name>
<currencies><currency id="UAH" rate="1"/></currencies>
<categories>
${[...cats].map(([n, id]) => `<category id="${id}">${esc(n)}</category>`).join('\n')}
</categories>
<offers>
${out.join('\n')}
</offers>
</shop>
</yml_catalog>
`;
fs.writeFileSync(outF, res);
console.log(JSON.stringify(stat));
