/**
 * Реестр метаданных: одна запись на путь.
 *
 * Раньше это были три карты в `data.json`, и переименование их не трогало —
 * метка, иконка, описание и uid оставались висеть под старым путём, а из дерева
 * пропадали. Поэтому `remap` здесь — не удобство, а обязанность.
 */
import { describe, expect, it } from 'vitest';
import { META_VERSION, MetaRegistry } from '../src/model/meta-registry';

describe('патч', () => {
  it('undefined не трогает поле, null убирает', () => {
    const r = new MetaRegistry();
    r.patch('a', { icon: 'book', label: 'red' });
    r.patch('a', { label: null });
    expect(r.get('a')).toEqual({ icon: 'book' });
  });

  it('опустевшая запись исчезает целиком: пустой объект потом примут за данные', () => {
    const r = new MetaRegistry();
    r.patch('a', { icon: 'book' });
    r.patch('a', { icon: null });
    expect(r.get('a')).toBeNull();
    expect(r.size).toBe(0);
  });

  it('патч без единого определённого поля ничего не меняет', () => {
    const r = new MetaRegistry();
    r.patch('a', { icon: 'book' });
    const before = r.revision;
    r.patch('a', {});
    expect(r.revision).toBe(before);
  });
});

describe('переезд пути', () => {
  it('переносит саму запись', () => {
    const r = new MetaRegistry();
    r.patch('Знания/Папка', { label: 'green' });
    expect(r.remap('Знания/Папка', 'Знания/Другая')).toBe(true);
    expect(r.get('Знания/Папка')).toBeNull();
    expect(r.get('Знания/Другая')).toEqual({ label: 'green' });
  });

  it('переносит всё, что лежало внутри переименованной папки', () => {
    const r = new MetaRegistry();
    r.patch('Знания/Старая', { label: 'green' });
    r.patch('Знания/Старая/файл.md', { icon: 'image' });
    r.patch('Знания/Старая/внутри/ещё.md', { label: 'red' });
    r.remap('Знания/Старая', 'Знания/Новая');

    expect(r.paths().sort()).toEqual([
      'Знания/Новая',
      'Знания/Новая/внутри/ещё.md',
      'Знания/Новая/файл.md',
    ]);
  });

  it('не трогает соседа с похожим началом имени', () => {
    const r = new MetaRegistry();
    r.patch('Знания/Глава', { label: 'green' });
    r.patch('Знания/Глава 2', { label: 'red' });
    r.remap('Знания/Глава', 'Знания/Книга');

    expect(r.get('Знания/Глава 2')).toEqual({ label: 'red' });
    expect(r.get('Знания/Книга')).toEqual({ label: 'green' });
  });

  it('переезд в тот же путь — не событие', () => {
    const r = new MetaRegistry();
    r.patch('a', { label: 'red' });
    expect(r.remap('a', 'a')).toBe(false);
  });
});

describe('чтение файла', () => {
  it('битые записи молча отбрасываются: потерять метку легче, чем не загрузиться', () => {
    const r = MetaRegistry.parse({
      version: 1,
      entries: {
        'ok.md': { label: 'red', order: 10 },
        'мусор.md': 'строка вместо объекта',
        'пусто.md': {},
        'частично.md': { label: 42, icon: 'book' },
      },
    });
    expect(r.get('ok.md')).toEqual({ label: 'red', order: 10 });
    expect(r.get('мусор.md')).toBeNull();
    expect(r.get('пусто.md')).toBeNull();
    expect(r.get('частично.md')).toEqual({ icon: 'book' });
  });

  it('читает и формат без обёртки — на случай правки руками', () => {
    const r = MetaRegistry.parse({ 'a.md': { label: 'red' } });
    expect(r.get('a.md')).toEqual({ label: 'red' });
  });

  it('свежепрочитанный реестр не считается изменённым — лишней записи не будет', () => {
    const r = MetaRegistry.parse({ entries: { 'a.md': { label: 'red' } } });
    expect(r.revision).toBe(0);
  });

  it('мусор вместо файла даёт пустой реестр, а не исключение', () => {
    expect(MetaRegistry.parse(null).size).toBe(0);
    expect(MetaRegistry.parse('строка').size).toBe(0);
  });
});

describe('запись файла', () => {
  it('ключи отсортированы: файл читают и правят руками, diff должен быть коротким', () => {
    const r = new MetaRegistry();
    r.patch('я.md', { label: 'red' });
    r.patch('а.md', { label: 'green' });
    expect(Object.keys(r.toJSON().entries)).toEqual(['а.md', 'я.md']);
    expect(r.toJSON().version).toBe(META_VERSION);
  });
});

describe('миграция из data.json', () => {
  it('три старые карты сливаются в одну', () => {
    const r = new MetaRegistry();
    r.merge({ 'Папка': { label: 'green' } });
    r.merge({ 'файл.md': { icon: 'image' } });
    r.merge({ 'схема.canvas': { uid: 'U1', order: 10 } });

    expect(r.size).toBe(3);
    expect(r.get('схема.canvas')).toEqual({ uid: 'U1', order: 10 });
  });

  it('уже переехавшая запись не затирается старой', () => {
    const r = MetaRegistry.parse({ entries: { 'a.md': { label: 'red' } } });
    r.merge({ 'a.md': { label: 'green' } });
    expect(r.get('a.md')).toEqual({ label: 'red' });
  });
});

describe('уборка', () => {
  it('записи без файла на диске удаляются', () => {
    const r = new MetaRegistry();
    r.patch('есть.md', { label: 'red' });
    r.patch('удалён.md', { label: 'green' });
    expect(r.prune((p) => p === 'есть.md')).toBe(1);
    expect(r.paths()).toEqual(['есть.md']);
  });
});
