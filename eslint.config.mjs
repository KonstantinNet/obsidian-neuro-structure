/**
 * ESLint поверх tsc: официальные правила Obsidian (внутри — запрет node-модулей,
 * то же свойство §11, что проверяет check-bundle, но на этапе разработки)
 * плюс запрет `any` — недокументированные API проходят через типизированные
 * касты с feature-detect, а не через any.
 */
import tseslint from 'typescript-eslint';
import obsidianmd from 'eslint-plugin-obsidianmd';

export default tseslint.config(
  ...tseslint.configs.recommended,
  ...obsidianmd.configs.recommended,
  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parserOptions: {
        // Типовая информация — для правил obsidianmd вроде await-thenable.
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      // `_x` — принятый в проекте способ пометить сознательно неиспользуемое.
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      // Язык проекта — русский; правило про sentence case русского не понимает
      // и предлагает правки вида «Глава a».
      'obsidianmd/ui/sentence-case': 'off',
    },
  },
  {
    // util-слой гоняется vitest'ом в node, где `window` нет; Prism-модули
    // обязаны класть глобальный Prism туда, где его найдут компоненты грамматик.
    files: ['src/util/**', 'src/ui/prism-*.ts'],
    rules: {
      'obsidianmd/prefer-window-timers': 'off',
      'obsidianmd/no-global-this': 'off',
    },
  },
  {
    // Пустые папки, созданные самим promote/demote: им нечего делать в корзине.
    files: ['src/ops/promote.ts'],
    rules: { 'obsidianmd/prefer-file-manager-trash-file': 'off' },
  },
  {
    // DEFAULT_HIDDEN_FOLDERS — фолбэк без App; настоящий configDir дописывает main.
    files: ['src/model/index-store.ts'],
    rules: { 'obsidianmd/hardcoded-config-path': 'off' },
  },
  {
    // Единственный innerHTML проекта — вывод Prism.highlight, он уже экранирован.
    files: ['src/ui/code-view.ts'],
    rules: { '@microsoft/sdl/no-inner-html': 'off' },
  },
  {
    // Декларативный API настроек появился в Obsidian 1.13, наш minAppVersion — 1.8.7.
    files: ['src/settings.ts'],
    rules: {
      '@typescript-eslint/no-deprecated': 'off',
      'obsidianmd/settings-tab/prefer-setting-definitions': 'off',
    },
  },
  {
    ignores: ['main.js', 'node_modules/**', 'test-vault/**', 'scripts/**', 'tests/**', '*.mjs'],
  },
);
