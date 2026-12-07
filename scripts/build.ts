import { compile } from 'tailwindcss';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildIcons } from './icons.js';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../../', import.meta.url));
const source = path.join(root, 'src');
const output = path.join(root, 'dist');
const tailwindDir = path.dirname(require.resolve('tailwindcss/package.json'));

async function filesIn(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  return (await Promise.all(entries.map(entry => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? filesIn(file) : [file];
  }))).flat();
}

// All class names are static strings in HTML or TypeScript. Extract complete candidates,
// including variants and arbitrary values, then let Tailwind validate them.
const candidates = new Set<string>();
for (const file of await filesIn(source)) {
  if (!/\.(html|ts)$/.test(file)) continue;
  const content = await readFile(file, 'utf8');
  if (file.endsWith('.html')) {
    for (const match of content.matchAll(/\bclass="([^"]*)"/g)) {
      for (const token of match[1].split(/\s+/)) candidates.add(token.replaceAll('&#x27;', "'").replaceAll('&gt;', '>').replaceAll('&amp;', '&'));
    }
  } else {
    for (const match of content.matchAll(/(['"])([^\n]*?)\1/g)) {
      for (const token of match[2].split(/\s+/)) candidates.add(token);
    }
  }
}
const cssPath = path.join(source, 'styles', 'tailwind.css');
const compiler = await compile(await readFile(cssPath, 'utf8'), {
  base: path.dirname(cssPath),
  async loadStylesheet(id, base) {
    const file = id === 'tailwindcss' ? path.join(tailwindDir, 'index.css') : path.resolve(base, id);
    return { content: await readFile(file, 'utf8'), base: path.dirname(file), path: file };
  }
});
const css = compiler.build([...candidates].filter(Boolean));
await rm(output, { recursive: true, force: true });
await cp(source, output, { recursive: true, filter: file => file !== path.join(source, 'styles') && !file.endsWith('.ts') && file !== path.join(source, 'types') });
await cp(path.join(root, '.build', 'src'), output, { recursive: true, filter: file => file !== path.join(root, '.build', 'src', 'types') });
await buildIcons(source, output);
await mkdir(path.join(output, 'assets'), { recursive: true });
await writeFile(path.join(output, 'assets', 'app.css'), css);
for (const name of ['README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'TAILWIND-LICENSE.txt']) {
  await cp(path.join(root, name), path.join(output, name));
}
console.log(`Built ${path.relative(root, output)}/ (${Buffer.byteLength(css)} CSS bytes).`);
