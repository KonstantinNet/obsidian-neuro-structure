/**
 * Синхронизация версий при `npm version <patch|minor|major>`:
 * npm уже поднял версию в package.json — переносим её в manifest.json и
 * дописываем в versions.json (карта «версия плагина → минимальный Obsidian»,
 * по ней Obsidian решает, кому предлагать обновление).
 */
import { readFileSync, writeFileSync } from 'node:fs';

const targetVersion = process.env.npm_package_version;
if (!targetVersion) {
  console.error('Запускается только через `npm version …`');
  process.exit(1);
}

const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
const { minAppVersion } = manifest;
manifest.version = targetVersion;
writeFileSync('manifest.json', JSON.stringify(manifest, null, 2) + '\n');

const versions = JSON.parse(readFileSync('versions.json', 'utf8'));
versions[targetVersion] = minAppVersion;
writeFileSync('versions.json', JSON.stringify(versions, null, 2) + '\n');

console.log(`manifest.json и versions.json → ${targetVersion} (minAppVersion ${minAppVersion})`);
