// Copies pdf.js font, cmap, ICC and wasm data into public/pdfjs so the app
// works fully offline (no CDN requests) on the web and in the desktop app.
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules', 'pdfjs-dist');
const dest = join(root, 'public', 'pdfjs');

for (const dir of ['cmaps', 'standard_fonts', 'iccs', 'wasm']) {
  const from = join(src, dir);
  if (!existsSync(from)) continue;
  mkdirSync(join(dest, dir), { recursive: true });
  cpSync(from, join(dest, dir), { recursive: true });
}
console.log('pdf.js assets copied to public/pdfjs');
