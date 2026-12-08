import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import sharp from 'sharp';

/** Chrome's manifest requires raster icons. The SVG is the only source asset. */
export async function buildIcons(source: string, output: string): Promise<void> {
  const icon = path.join(source, 'icons', 'pagescroll.svg');
  const directory = path.join(output, 'icons');
  await mkdir(directory, { recursive: true });
  await Promise.all(
    [16, 32, 48, 128].map(size =>
      sharp(icon, { density: 144 })
        .resize(size, size)
        .png()
        .toFile(path.join(directory, `${size}.png`)),
    ),
  );
}
