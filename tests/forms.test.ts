/**
 * Три оси модели, которые легко перепутать (см. model/forms.ts):
 * уровень — где узел стоит, kind — какой это файл, форма — что за документ.
 */
import { describe, expect, it } from 'vitest';
import {
  CANVAS_ICON,
  DEFAULT_FORM,
  DOC_FORMS,
  docForm,
  effectiveIcon,
  formIcon,
  formTemplate,
  isDocFormName,
} from '../src/model/forms';

describe('каталог форм', () => {
  it('имена уникальны, подписи заполнены', () => {
    const names = DOC_FORMS.map((f) => f.name);
    expect(new Set(names).size).toBe(names.length);
    expect(DOC_FORMS.every((f) => f.label !== '' && f.hint !== '')).toBe(true);
  });

  it('умолчание — пустой документ: типизация должна быть выбором, а не повинностью', () => {
    expect(DEFAULT_FORM).toBe('plain');
    expect(DOC_FORMS[0].name).toBe('plain');
    expect(formTemplate('plain', 'Что угодно')).toBe('');
  });

  it('ни у пустого документа, ни у заметки нет своей иконки — работает уровень', () => {
    expect(formIcon('plain')).toBeUndefined();
    expect(formIcon('note')).toBeUndefined();
  });

  it('у типизированных форм иконка есть', () => {
    for (const form of DOC_FORMS.filter((f) => f.name !== 'note' && f.name !== 'plain')) {
      expect(form.icon, form.name).toBeTruthy();
    }
  });

  it('неизвестная форма молча становится базовой', () => {
    expect(docForm('выдуманная').name).toBe('plain');
    expect(docForm(undefined).name).toBe('plain');
    expect(isDocFormName('checklist')).toBe(true);
    expect(isDocFormName('выдуманная')).toBe(false);
    expect(isDocFormName(42)).toBe(false);
  });
});

describe('effectiveIcon — приоритет выбора', () => {
  it('явный выбор пользователя главнее всего', () => {
    expect(effectiveIcon({ explicit: 'gem', kind: 'note', form: 'checklist', levelIcon: 'book' })).toBe('gem');
    expect(effectiveIcon({ explicit: 'gem', kind: 'canvas' })).toBe('gem');
  });

  it('канвас — отдельный формат, форма на него не влияет', () => {
    expect(effectiveIcon({ kind: 'canvas', levelIcon: 'book' })).toBe(CANVAS_ICON);
  });

  it('форма важнее уровня: чек-лист остаётся чек-листом на любой глубине', () => {
    expect(effectiveIcon({ kind: 'note', form: 'checklist', levelIcon: 'book' })).toBe('list-checks');
    expect(effectiveIcon({ kind: 'note', form: 'log', levelIcon: 'book' })).toBe('calendar-days');
  });

  it('нетипизированный документ наследует иконку уровня: «книга» информативнее «документа»', () => {
    expect(effectiveIcon({ kind: 'note', form: 'plain', levelIcon: 'book' })).toBe('book');
    expect(effectiveIcon({ kind: 'note', form: 'note', levelIcon: 'book' })).toBe('book');
    expect(effectiveIcon({ kind: 'note', levelIcon: 'book-open' })).toBe('book-open');
  });

  it('без уровня остаётся разумный запасной вариант', () => {
    expect(effectiveIcon({ kind: 'note' })).toBe('file-text');
  });
});

describe('шаблоны содержимого', () => {
  it('заметка — просто заголовок', () => {
    expect(formTemplate('note', 'Сети')).toBe('# Сети\n');
  });

  it('пустой документ не получает вообще ничего', () => {
    expect(formTemplate('plain', 'Сети')).toBe('');
  });

  it('чек-лист приходит с готовым пунктом', () => {
    expect(formTemplate('checklist', 'Задачи')).toContain('- [ ] ');
  });

  it('справка размечена разделами', () => {
    const text = formTemplate('reference', 'Docker');
    expect(text).toContain('## Кратко');
    expect(text).toContain('## Источники');
  });

  it('журнал начинается с сегодняшней даты', () => {
    const text = formTemplate('log', 'Дневник', new Date('2026-08-29T10:00:00Z'));
    expect(text).toContain('## 2026-08-29');
  });

  it('заголовок подставляется во все формы, кроме пустой', () => {
    for (const form of DOC_FORMS.filter((f) => f.name !== 'plain')) {
      expect(formTemplate(form.name, 'Заголовок'), form.name).toContain('# Заголовок');
    }
  });
});

describe('какие виды предлагать в окне создания', () => {
  // Повторяет логику main.allowedForKind: пункт меню «Создать канвас» должен
  // открывать окно уже в канвасе, а не «в документе с возможностью выбрать канвас».
  const allowedForKind = (kind: 'note' | 'canvas' | undefined, levelKinds: ('note' | 'canvas')[]) => {
    if (kind === 'canvas') return ['canvas'];
    if (kind === 'note') return ['document'];
    return levelKinds.includes('canvas') ? ['document', 'canvas', 'folder'] : ['document', 'folder'];
  };

  it('жёстко заданный канвас не оставляет выбора', () => {
    expect(allowedForKind('canvas', ['note', 'canvas'])).toEqual(['canvas']);
  });

  it('жёстко заданная заметка тоже', () => {
    expect(allowedForKind('note', ['note', 'canvas'])).toEqual(['document']);
  });

  it('без ограничения список зависит от схемы уровня', () => {
    expect(allowedForKind(undefined, ['note', 'canvas'])).toEqual(['document', 'canvas', 'folder']);
    expect(allowedForKind(undefined, ['note'])).toEqual(['document', 'folder']);
  });

  it('папка предлагается всегда: она не узел и схеме не подчиняется', () => {
    expect(allowedForKind(undefined, ['note'])).toContain('folder');
  });
});
