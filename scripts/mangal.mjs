// Фід Mangalzavod для Prom.ua.
// node mangal.mjs <feed.xml> <feed-uk.xml> <price.csv> <out.xml>
//   feed.xml    — фід Mangalzavod (uk+ru, з описами)
//   feed-uk.xml — той самий фід лише українською без описів: звідси українські назви категорій
//   price.csv   — вкладка «усі товари» Google-таблиці прайсу: Код, …, МРЦ, Ціна A, Ціна B, …
// Правила (як для Atlantmarket):
//   - ціна на Prom = МРЦ з прайсу (ціна у фіді буває нижча за МРЦ — тоді заробіток < 23%);
//   - прибрати «стару ціну» oldprice (у фіді завищена на 25–42% — несправжня знижка);
//   - прибрати товари, яких немає в прайсі, без МРЦ/ціни B, і де ціна B нижча за МРЦ менш ніж на MIN% (22.5);
//   - прибрати казани та чавун (знижка −23% на чавун не діє), ножі й холодну зброю, приховану групу;
//   - не більше 10 фото; назви категорій — українською; лише категорії з товарами.
import fs from 'node:fs';
const [feedPath, ukPath, pricePath, outPath, minArg] = process.argv.slice(2);
const MIN = minArg ? +minArg : 22.5;
let xml = fs.readFileSync(feedPath, 'utf8');
const t = (b, n) => ((b.match(new RegExp(`<${n}(?=[\\s>])[^>]*>([\\s\\S]*?)</${n}>`)) || [])[1] || '').trim();

function csv(s) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"' && s[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; } else if (c !== '\r') cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
const rows = csv(fs.readFileSync(pricePath, 'utf8'));
const h = rows[0].map((x) => x.trim());
const iCode = h.indexOf('Код'), iMrc = h.findIndex((x) => /^МРЦ/.test(x)), iB = h.findIndex((x) => /^Ціна B/.test(x));
if (iCode < 0 || iMrc < 0 || iB < 0) throw new Error('Прайс: не знайшла колонки Код / МРЦ / Ціна B: ' + h.join(' | '));
const num = (v) => +String(v || '').replace(/[\s\u00a0]/g, '').replace(',', '.');
const price = new Map();
for (const r of rows.slice(1)) if (r[iCode]) price.set(r[iCode].trim(), { m: num(r[iMrc]), b: num(r[iB]) });
if (price.size < 1000) throw new Error('Прайс підозріло малий: ' + price.size);

const ukNames = new Map([...fs.readFileSync(ukPath, 'utf8').matchAll(/<category\b[^>]*\bid="(\d+)"[^>]*>([^<]*)<\/category>/g)].map((m) => [m[1], m[2].trim()]));
const cats = new Map();
for (const m of xml.matchAll(/<category\b([^>]*)>([^<]*)<\/category>/g)) {
  const id = m[1].match(/\bid="(\d+)"/)[1];
  cats.set(id, { name: m[2].trim(), parent: (m[1].match(/parentId="(\d+)"/) || [])[1] });
}
const root = (id) => { let c = cats.get(id), last = c, g = 0; while (c && g++ < 10) { last = c; c = cats.get(c.parent); } return last ? last.name : ''; };

const removed = { notInPrice: [], noPrice: [], lowMargin: [], castIron: [], blade: [], hidden: [] };
let kept = 0, inStock = 0, priceChanged = 0, picsCut = 0;
const usedCats = new Set();
xml = xml.replace(/<offer\b[^>]*>[\s\S]*?<\/offer>\s*/g, (o) => {
  const id = (o.match(/\bid="([^"]+)"/) || [])[1], name = t(o, 'name_ua') || t(o, 'name'), sku = t(o, 'vendorCode'), catId = t(o, 'categoryId');
  const row = { id, sku, name };
  const r = root(catId);
  if (!cats.has(catId) || /^(Скрытая|Прихована)/.test(r)) { removed.hidden.push(row); return ''; }
  if (/^Казан/.test(r) || /чавун/i.test(name)) { removed.castIron.push(row); return ''; }
  if (/(^|\s)н[iі]ж(\s|$)/i.test(name) || /^\s*(сокира|мачете|кинджал)/i.test(name)) { removed.blade.push(row); return ''; }
  const p = price.get(sku);
  if (!p) { removed.notInPrice.push(row); return ''; }
  if (!(p.m > 0 && p.b > 0)) { removed.noPrice.push(row); return ''; }
  const d = (p.m - p.b) / p.m * 100;
  if (d < MIN) { removed.lowMargin.push({ ...row, d: d.toFixed(1) }); return ''; }
  if (+t(o, 'price') !== p.m) priceChanged++;
  o = o.replace(/<price>[^<]*<\/price>/, `<price>${p.m}</price>`).replace(/\s*<oldprice>[^<]*<\/oldprice>/, '');
  let n = 0;
  o = o.replace(/\s*<picture>[^<]*<\/picture>/g, (m) => (++n > 10 ? (picsCut++, '') : m));
  if (/available="true"/.test(o)) inStock++;
  kept++; usedCats.add(catId);
  return o;
});

// Різновиди (group_id): Prom приймає групу, лише якщо варіанти відрізняються не більш ніж 2 характеристиками
// («перевищений ліміт унікальних характеристик (3)» — відкидає половину групи). Таким групам прибираємо
// group_id — варіанти стають окремими товарами (назви в них і так різні: колір, довжина).
const groups = new Map();
for (const [, attrs, body] of xml.matchAll(/<offer\b([^>]*)>([\s\S]*?)<\/offer>/g)) {
  const g = (attrs.match(/\bgroup_id="([^"]+)"/) || [])[1];
  if (!g) continue;
  const params = new Map([...body.matchAll(/<param name="([^"]+)"[^>]*>([^<]*)<\/param>/g)].map((m) => [m[1], m[2].trim()]));
  if (!groups.has(g)) groups.set(g, []);
  groups.get(g).push(params);
}
const ungroup = new Set();
for (const [g, list] of groups) {
  const keys = new Set(list.flatMap((p) => [...p.keys()]));
  const varying = [...keys].filter((k) => new Set(list.map((p) => p.get(k) ?? '∅')).size > 1);
  if (varying.length > 2) ungroup.add(g);
}
let ungrouped = 0;
xml = xml.replace(/(<offer\b[^>]*?)\s+group_id="([^"]+)"/g, (m, pre, g) => (ungroup.has(g) ? (ungrouped++, pre) : m));

const keep = new Set();
for (const id of usedCats) { let c = id, g = 0; while (c && cats.has(c) && g++ < 10) { keep.add(c); c = cats.get(c).parent; } }
xml = xml.replace(/<category\b([^>]*)>([^<]*)<\/category>\s*/g, (c, attrs) => {
  const id = attrs.match(/\bid="(\d+)"/)[1];
  if (!keep.has(id)) return '';
  return c.replace(/>[^<]*</, `>${ukNames.get(id) || cats.get(id).name}<`);
});

fs.writeFileSync(outPath, xml);
console.log(JSON.stringify({ kept, inStock, priceChanged, picsCut, ungroupedGroups: ungroup.size, ungrouped, categories: keep.size, removed: Object.fromEntries(Object.entries(removed).map(([k, v]) => [k, v.length])) }));
fs.writeFileSync(outPath.replace(/\.xml$/, '.removed.json'), JSON.stringify(removed, null, 1));
