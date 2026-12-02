// Собирает TOAST UI Editor вместе с ProseMirror в один файл src/vendor/,
// т.к. npm-сборка редактора ожидает ProseMirror как внешние модули.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'src', 'vendor');
const dist = path.join(root, 'node_modules', '@toast-ui', 'editor', 'dist');

fs.mkdirSync(outDir, { recursive: true });

await build({
  stdin: {
    contents: `
      const Editor = require('@toast-ui/editor');
      require('@toast-ui/editor/dist/i18n/ru-ru');
      window.toastui = { Editor };
    `,
    resolveDir: root,
    loader: 'js',
  },
  bundle: true,
  minify: true,
  format: 'iife',
  platform: 'browser',
  target: 'chrome120',
  outfile: path.join(outDir, 'toastui-editor.js'),
  logLevel: 'info',
});

for (const css of ['toastui-editor.css', 'theme/toastui-editor-dark.css']) {
  fs.copyFileSync(path.join(dist, css), path.join(outDir, path.basename(css)));
}
console.log('vendor: CSS скопированы в src/vendor');
