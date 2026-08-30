import esbuild from 'esbuild';
import process from 'node:process';
import builtins from 'builtin-modules';
import esbuildSvelte from 'esbuild-svelte';
import { sveltePreprocess } from 'svelte-preprocess';

const banner = `/*
Neuro Structure — сборка esbuild. Исходники: https://github.com/neuro/obsidian-neuro-structure
*/`;

const prod = process.argv[2] === 'production';

/**
 * §11: format cjs + platform browser + всё окружение Obsidian во external.
 * Ни одного node-встроенного модуля в бандле — иначе плагин не запустится на телефоне.
 */
const context = await esbuild.context({
  banner: { js: banner },
  entryPoints: ['src/main.ts'],
  bundle: true,
  plugins: [
    esbuildSvelte({
      compilerOptions: { css: 'injected', dev: !prod },
      preprocess: sveltePreprocess(),
    }),
  ],
  external: [
    'obsidian',
    'electron',
    '@codemirror/autocomplete',
    '@codemirror/collab',
    '@codemirror/commands',
    '@codemirror/language',
    '@codemirror/lint',
    '@codemirror/search',
    '@codemirror/state',
    '@codemirror/view',
    '@lezer/common',
    '@lezer/highlight',
    '@lezer/lr',
    ...builtins,
  ],
  format: 'cjs',
  target: 'es2018',
  logLevel: 'info',
  sourcemap: prod ? false : 'inline',
  treeShaking: true,
  platform: 'browser',
  outfile: 'main.js',
  minify: prod,
});

if (prod) {
  await context.rebuild();
  process.exit(0);
} else {
  await context.watch();
}
