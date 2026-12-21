// Готує фід Atlantmarket до імпорту на Prom.ua.
// Запуск: node clean.mjs <вхідний.xml> <вихідний.xml>
import fs from 'node:fs';

const [src, dst] = process.argv.slice(2);
let xml = fs.readFileSync(src, 'utf8');
const stats = { dup: 0, banned: 0, pics: 0, longName: 0, renamed: 0, spaces: 0 };

// Категорії, які Prom забороняє (перцеві/газові балончики).
const bannedCats = new Set();
for (const m of xml.matchAll(/<category id="(\d+)"[^>]*>([^<]*)<\/category>/g))
  if (/балончик/i.test(m[2])) bannedCats.add(m[1]);

// 1. Категорії: portal_id у постачальника = id батька, а для Prom це id
//    категорії порталу — через це товари падають не туди. Прибираємо.
//    Заборонені категорії теж прибираємо.
xml = xml.replace(/<category\b[^>]*>[^<]*<\/category>\s*/g, (c) => {
  const id = (c.match(/\bid="(\d+)"/) || [])[1];
  if (bannedCats.has(id)) return '';
  return c.replace(/\s+portal_id="[^"]*"/, '');
});
const catIds = new Set([...xml.matchAll(/<category id="(\d+)"/g)].map((m) => m[1]));
// parentId на неіснуючу категорію — прибираємо
xml = xml.replace(/<category\b[^>]*>/g, (c) =>
  c.replace(/\s+parentId="(\d+)"/, (a, p) => (catIds.has(p) ? a : '')));

// Скорочення задовгих назв (ліміт Prom — 130 символів).
const shorten = (n) => {
  const rules = [
    [/\(УМБ Litheli Power Bank /g, '(УМБ '],
    [/ кемпінговий з алюмінієвою/g, ' з алюмінієвою'],
    [/^Ніж складаний кишеньковий /, 'Ніж складаний '],
    [/\s{2,}/g, ' '],
    [/,\s*\(/g, ' ('],
  ];
  for (const [re, to] of rules) { if (n.length <= 130) break; n = n.replace(re, to); }
  if (n.length > 130) { // запасний варіант: обрізати по слову
    n = n.slice(0, 130).replace(/[\s,;(/-]+\S*$/, '');
    const open = (n.match(/\(/g) || []).length - (n.match(/\)/g) || []).length;
    if (open > 0) n = n.replace(/\s*\([^()]*$/, '');
  }
  return n;
};

// 2. Товари
const seen = new Set();
xml = xml.replace(/<offer\b[^>]*>[\s\S]*?<\/offer>\s*/g, (o) => {
  const id = (o.match(/<offer id="([^"]+)"/) || [])[1];
  if (seen.has(id)) { stats.dup++; return ''; }          // дублікати id
  seen.add(id);
  const cat = (o.match(/<categoryId>(\d+)<\/categoryId>/) || [])[1];
  if (bannedCats.has(cat) || /<name>[^<]*балончик/i.test(o)) { stats.banned++; return ''; }

  let n = 0;                                               // максимум 10 фото
  o = o.replace(/<picture>([^<]*)<\/picture>\s*/g, (p, url) => {
    if (++n > 10) { if (n === 11) stats.pics++; return ''; }
    if (/ /.test(url)) { stats.spaces++; return p.replace(url, url.replace(/ /g, '%20')); }
    return p;
  });

  o = o.replace(/<name>([\s\S]*?)<\/name>/, (m, name) => {
    let x = name;
    if (/на зброю/i.test(x)) { x = x.replace(/на зброю/gi, 'на планку'); stats.renamed++; }
    if (x.length > 130) { x = shorten(x); stats.longName++; }
    return `<name>${x}</name>`;
  });
  return o;
});

fs.writeFileSync(dst, xml);
console.log('Товарів у результаті:', seen.size - stats.banned);
console.log(stats);
