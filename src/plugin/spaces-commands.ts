/**
 * Пространства объявляются из дерева: «Сделать пространством», «Убрать
 * пространство», заготовка `spaces.yaml`, снятие числовых префиксов.
 *
 * Правится **текст** yaml, а не разобранный документ: пересборка через
 * сериализатор стёрла бы комментарии и порядок, написанные человеком.
 */
import { Notice, normalizePath } from 'obsidian';
import type NeuroStructurePlugin from '../main';
import {
  SPACES_FILE,
  appendSpaceBlock,
  removeSpaceBlock,
  setNumberPrefix,
  spaceBlock,
  spacesTemplate,
} from '../model/spaces';
import { stripNumberPrefixes } from '../ops/reorder';
import { existsRaw, readRaw, writeRaw } from '../util/adapter-io';
import { isVaultRoot } from '../util/paths';

/**
 * Объявить папку управляемым пространством.
 *
 * Без этого иерархия работала только внутри папок, перечисленных в
 * `spaces.yaml`: «Превратить в узел» на папке из корня отвечала «узлом ей
 * стать негде», и обойти это можно было только правкой файла руками.
 */
export async function commandMakeSpace(plugin: NeuroStructurePlugin, folderPath: string): Promise<void> {
  const path = normalizePath(folderPath);
  const current = (await readRaw(plugin.app.vault.adapter, SPACES_FILE)) ?? '';
  const next =
    current.trim() === '' ? `spaces:\n${spaceBlock(path)}` : appendSpaceBlock(current, path);
  if (next === null) {
    new Notice(`«${path}» уже пространство`, 3000);
    return;
  }

  await writeRaw(plugin.app.vault.adapter, SPACES_FILE, next);
  await plugin.reloadSpaces();
  plugin.index.rebuild();
  plugin.requestRender();
  new Notice(
    isVaultRoot(path)
      ? 'Всё хранилище стало пространством — иерархия работает от корня'
      : `«${path}» стало пространством — иерархия здесь работает`,
    5000,
  );
}

/** Обратное действие: папка снова обычная, файлы остаются на месте. */
export async function commandUnmakeSpace(plugin: NeuroStructurePlugin, folderPath: string): Promise<void> {
  const path = normalizePath(folderPath);
  const current = await readRaw(plugin.app.vault.adapter, SPACES_FILE);
  const next = current === null ? null : removeSpaceBlock(current, path);
  if (next === null) {
    new Notice(`«${path}» не описано в ${SPACES_FILE}`, 4000);
    return;
  }

  await writeRaw(plugin.app.vault.adapter, SPACES_FILE, next);
  await plugin.reloadSpaces();
  plugin.index.rebuild();
  plugin.requestRender();
  new Notice(`«${path}» больше не пространство. Файлы остались на месте.`, 5000);
}

/**
 * Убрать числовые префиксы из имён узлов и выключить их на будущее.
 *
 * Префиксы держат порядок в файловой системе, но видны в графе, поиске и
 * переключателе — там, где Obsidian показывает имя файла. Порядок при этом
 * не теряется: он живёт в `ns-order`.
 */
export async function commandStripPrefixes(plugin: NeuroStructurePlugin): Promise<void> {
  await plugin.runOp(async () => {
    const renamed = await stripNumberPrefixes(plugin.ops());

    // Чтобы не вернулись при следующей перестановке.
    plugin.settings.numberPrefix = false;
    const yaml = await readRaw(plugin.app.vault.adapter, SPACES_FILE);
    if (yaml !== null) await writeRaw(plugin.app.vault.adapter, SPACES_FILE, setNumberPrefix(yaml, false));
    await plugin.persist();
    await plugin.reloadSpaces();
    plugin.index.rebuild();
    plugin.requestRender();

    new Notice(
      renamed === 0 ? 'Префиксов не было — ничего не переименовано' : `Префиксы убраны: ${renamed}`,
      5000,
    );
    return renamed;
  }, '');
}

export async function createSpacesFile(plugin: NeuroStructurePlugin): Promise<void> {
  if (await existsRaw(plugin.app.vault.adapter, SPACES_FILE)) {
    new Notice('.neuro/spaces.yaml уже существует', 3000);
    return;
  }
  const first = plugin.settings.roots[0] ?? 'Знания';
  await writeRaw(plugin.app.vault.adapter, SPACES_FILE, spacesTemplate(first));
  await plugin.reloadSpaces();
  plugin.index.rebuild();
  plugin.requestRender();
  new Notice('Создан .neuro/spaces.yaml', 3000);
}
