import { readdir, readFile, access } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url));
const source = path.join(root, 'dist');
async function check(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) await check(file);
    else if (file.endsWith('.js')) {
      const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
      if (result.status !== 0) throw new Error(`Syntax check failed: ${file}`);
      const code = await readFile(file, 'utf8');
      for (const match of code.matchAll(/\bfrom\s+['"](\.\.?\/[^'"]+)['"]/g))
        await access(path.resolve(path.dirname(file), match[1]));
    }
  }
}
await check(source);
const manifest = JSON.parse(await readFile(path.join(source, 'manifest.json'), 'utf8'));
for (const asset of [
  manifest.background.service_worker,
  manifest.action.default_popup,
  ...Object.values(manifest.icons as Record<string, string>),
  ...Object.values(manifest.action.default_icon as Record<string, string>),
])
  await access(path.join(source, asset));
for (const page of ['editor.html', 'library.html', 'popup.html']) {
  const html = await readFile(path.join(source, page), 'utf8');
  for (const match of html.matchAll(/<(?:script|link|img)\b[^>]*(?:src|href)="([^"]+)"/g)) {
    await access(path.join(source, match[1]));
  }
}
console.log('Syntax, module imports and manifest/HTML entry points passed.');
const packageInfo = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
if (manifest.version !== '1.0.0' || packageInfo.version !== manifest.version)
  throw new Error('Keep the release at 1.0.0 until the owner requests a version change.');
for (const page of ['library.html', 'popup.html']) {
  const html = await readFile(path.join(source, page), 'utf8');
  if (!html.includes(`data-app-version>${manifest.version}</span>`))
    throw new Error(`Version label mismatch in ${page}`);
}
console.log('Release version and visible labels: 1.0.0.');

// Ensure each generated manifest icon is a PNG of the declared size.
for (const [size, file] of Object.entries(manifest.icons as Record<string, string>)) {
  const data = await readFile(path.join(source, file));
  if (
    data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
    data.readUInt32BE(16) !== Number(size) ||
    data.readUInt32BE(20) !== Number(size)
  )
    throw new Error(`Invalid generated icon: ${file}`);
}
await access(path.join(source, 'icons/pagescroll.svg'));
console.log('SVG and generated Chrome raster icons passed.');
