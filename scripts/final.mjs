// Фінальний фід для Prom: з очищеного фіду прибирає
//  1) товари, де знижка від РРЦ у дилерському прайсі менша за MIN (за замовчуванням 22.5%,
//     щоб не викидати «23% з округленням» — 22,7–22,9%);
//  2) ножі та холодну зброю (на Prom — лише з висновком експерта): розділ «Ножі»,
//     назви «Ніж…», сокири, мачете, леза до ножів;
//  3) товари з нульовою ціною в прайсі та товари, яких у прайсі немає (маржу не перевірити);
// Наявність (available) береться з прайсу: «0» — немає, «<10»/«>10» — є.
// Прайс: повний дилерський atlantmarket-pricelist.xml (<item><Артикул><Наличие><РРЦ><Цена>).
// і порожні після цього категорії.
// node final.mjs <clean.xml> <price.xml> <out.xml> [MIN%]
import fs from 'node:fs';
const [cleanPath, pricePath, outPath, minArg] = process.argv.slice(2);
const MIN = minArg ? +minArg : 22.5;
let xml = fs.readFileSync(cleanPath, 'utf8');
const px = fs.readFileSync(pricePath, 'utf8');
const t = (b, n) => ((b.match(new RegExp(`<${n}(?=[\\s>])[^>]*>([\\s\\S]*?)</${n}>`)) || [])[1] || '').replace(/^<!\[CDATA\[|\]\]>$/g, '').trim();

const price = new Map();
for (const [, b] of px.matchAll(/<item>([\s\S]*?)<\/item>/g))
  price.set(t(b, 'Артикул'), { p: +t(b, 'Цена'), r: +t(b, 'РРЦ'), st: t(b, 'Наличие') });
if (price.size < 1000) throw new Error('Прайс підозріло малий: ' + price.size);

const cats = new Map();
for (const m of xml.matchAll(/<category\b([^>]*)>([^<]*)<\/category>/g)) {
  const id = m[1].match(/\bid="(\d+)"/)[1];
  cats.set(id, { name: m[2], parent: (m[1].match(/parentId="(\d+)"/) || [])[1] });
}
const rootName = (id) => { let c = cats.get(id), last = c, g = 0; while (c && g++ < 10) { last = c; c = cats.get(c.parent); } return last ? last.name : ''; };

const catPath = (id) => { const p = []; let c = cats.get(id), g = 0; while (c && g++ < 10) { p.push(c.name); c = cats.get(c.parent); } return p.join(' / '); };
// Prom показує «лише на сайті продавця» (потрібен висновок експерта) і ножі, і все з розділів ножів —
// чохли, кліпси, підвіски (перевірено звітом імпорту 21.12.2026) — тож прибираємо весь розділ.
const isBlade = (name, catId) =>
  /^Ножі/.test(rootName(catId)) || /(^|\s)н[оі]ж/i.test(catPath(catId)) ||
  /(^|\s)(н[iі]ж|нож[іi]в|ножем)(\s|$)/i.test(name) ||   // «Ніж …», «Набір ножів …»; «(ложка, виделка, ніж)» Prom пропускає
  /^\s*(сокира|мачете|лезо для ножа)/i.test(name);
// Приладдя до зброї («мастило для зброї» Brunox Prom пропускає): ліхтарі до пістолета, кріплення на планку (Пікатіні), виносні тактичні кнопки
const isWeaponGear = (name) => /до пістолета|до зброї|на зброю|на планку|пікатін|виносна тактична кнопка/i.test(name);
const exclude = JSON.parse(fs.readFileSync(new URL('./atlantmarket-exclude.json', import.meta.url), 'utf8'));
const exOffers = new Set(exclude.offers), exPics = new Set(exclude.pictures);

const removed = { lowMargin: [], blade: [], weaponGear: [], excluded: [], noPrice: [], notInPrice: [] };
let kept = 0, inStock = 0;
const usedCats = new Set();
xml = xml.replace(/<offer\b[^>]*>[\s\S]*?<\/offer>\s*/g, (o) => {
  const name = t(o, 'name'), catId = t(o, 'categoryId'), sku = t(o, 'barcode'), id = o.match(/id="([^"]+)"/)[1];
  const row = { id, sku, name };
  if (isBlade(name, catId)) { removed.blade.push(row); return ''; }
  if (isWeaponGear(name)) { removed.weaponGear.push(row); return ''; }
  if (exOffers.has(id)) { removed.excluded.push(row); return ''; }
  o = o.replace(/\s*<picture>([^<]*)<\/picture>/g, (m, u) => (exPics.has(u.trim()) ? '' : m));
  const pr = price.get(sku);
  if (!pr) { removed.notInPrice.push(row); return ''; }
  if (!(pr.p > 0 && pr.r > 0)) { removed.noPrice.push(row); return ''; }
  const d = (pr.r - pr.p) / pr.r * 100;
  if (d < MIN) { removed.lowMargin.push({ ...row, d: d.toFixed(1) }); return ''; }
  const av = pr.st !== '0' && pr.st !== '';
  if (av) inStock++;
  kept++; usedCats.add(catId);
  return o.replace(/(<offer\b[^>]*?)\s+available="[^"]*"/, '$1').replace(/<offer\b/, `<offer available="${av}"`);
});

// Залишаємо лише категорії з товарами та їхніх предків
const keep = new Set();
for (const id of usedCats) { let c = id, g = 0; while (c && cats.has(c) && g++ < 10) { keep.add(c); c = cats.get(c).parent; } }
xml = xml.replace(/<category\b[^>]*>[^<]*<\/category>\s*/g, (c) => (keep.has(c.match(/\bid="(\d+)"/)[1]) ? c : ''));

fs.writeFileSync(outPath, xml);
console.log(JSON.stringify({ kept, inStock, categories: keep.size, removed: Object.fromEntries(Object.entries(removed).map(([k, v]) => [k, v.length])) }));
fs.writeFileSync(outPath.replace(/\.xml$/, '.removed.json'), JSON.stringify(removed, null, 1));
