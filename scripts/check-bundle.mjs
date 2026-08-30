/**
 * §11 — чек-лист мобильной совместимости, автоматизированный.
 * Нарушение любого пункта = плагин не запустится на телефоне, поэтому
 * проверка встроена в `npm run build` и валит сборку.
 */
import { readFileSync } from 'node:fs';

const bundle = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));

const problems = [];

// 1. Ни одного require, кроме `obsidian`.
const requires = [...bundle.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]);
const forbidden = requires.filter((r) => r !== 'obsidian');
if (forbidden.length > 0) problems.push(`Запрещённые require: ${[...new Set(forbidden)].join(', ')}`);

// 2. Никаких node-специфичных глобалов.
for (const token of ['__dirname', '__filename', 'process.platform', 'process.env', 'process.cwd']) {
  if (bundle.includes(token)) problems.push(`В бандле встречается ${token}`);
}

// 3. Импорты node: тоже недопустимы.
if (/from\s*["']node:/.test(bundle) || /require\(\s*["']node:/.test(bundle)) {
  problems.push('Импорт из node: в бандле');
}

// 4. Манифест обязан разрешать мобилку.
if (manifest.isDesktopOnly !== false) problems.push('manifest.isDesktopOnly должен быть false');
if (!manifest.minAppVersion) problems.push('manifest.minAppVersion не задан');

// 5. Ветвление UI по платформе должно существовать — иначе тач-таргеты не адаптируются.
if (!bundle.includes('isMobile')) problems.push('Нет ветвления по Platform.isMobile');

if (problems.length > 0) {
  console.error('Проверка мобильной совместимости (§11) не пройдена:');
  for (const p of problems) console.error('  • ' + p);
  process.exit(1);
}

console.log(`§11 ok: require только «obsidian», node-глобалов нет, isDesktopOnly=false (${(bundle.length / 1024).toFixed(0)} КБ)`);
