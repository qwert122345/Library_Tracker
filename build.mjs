import * as esbuild from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';

const watch = process.argv.includes('--watch');

// Figma's plugin sandbox is conservative about newer syntax (?. / ??), so down-level to es2017.
const options = {
  entryPoints: ['src/code.ts'],
  outfile: 'dist/code.js',
  bundle: true,
  target: 'es2017',
  format: 'iife',
  logLevel: 'info',
};

async function copyUi() {
  await mkdir('dist', { recursive: true });
  await copyFile('ui.html', 'dist/ui.html');
}

if (watch) {
  const ctx = await esbuild.context({
    ...options,
    plugins: [{ name: 'copy-ui', setup: (b) => b.onEnd(copyUi) }],
  });
  await ctx.watch();
} else {
  await esbuild.build(options);
  await copyUi();
}
