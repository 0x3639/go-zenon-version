import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const root = new URL('../', import.meta.url);
const file = (path: string) => new URL(path, root);
const mark = await readFile(file('assets/brand/mark.svg'), 'utf8');
await mkdir(file('public'), { recursive: true });
await writeFile(file('public/logo.svg'), mark);
await writeFile(file('public/favicon.svg'), mark);
const raster = (svg: string, width: number, background?: string) => new Resvg(svg, {
  fitTo: { mode: 'width', value: width }, background,
  font: { fontFiles: [fileURLToPath(file('assets/brand/Giphurs.ttf'))], loadSystemFonts: false, defaultFontFamily: 'Giphurs' },
}).render().asPng();

for (const [name, size] of [['favicon-32.png', 32], ['favicon-48.png', 48], ['apple-touch-icon.png', 180], ['icon-192.png', 192], ['icon-512.png', 512]] as const)
  await writeFile(file(`public/${name}`), raster(mark, size, '#0d0d0d'));

// ICO supports PNG payloads. Keep the standard three desktop icon sizes together.
const sizes = [16, 32, 48];
const images = sizes.map(size => raster(mark, size));
const directory = Buffer.alloc(6 + sizes.length * 16);
directory.writeUInt16LE(1, 2); directory.writeUInt16LE(sizes.length, 4);
let offset = directory.length;
images.forEach((png, i) => {
  const at = 6 + i * 16;
  directory[at] = sizes[i]; directory[at + 1] = sizes[i];
  directory.writeUInt16LE(1, at + 4); directory.writeUInt16LE(32, at + 6);
  directory.writeUInt32LE(png.length, at + 8); directory.writeUInt32LE(offset, at + 12);
  offset += png.length;
});
await writeFile(file('public/favicon.ico'), Buffer.concat([directory, ...images]));

// Social preview in the dashboard's colors: type on the page bed, constellation on an ink panel.
const center = { x: 896, y: 315 };
const dots = Array.from({ length: 37 }, (_, i) => {
  const angle = i * 2.399963;
  const radius = 62 + Math.sqrt(i / 36) * 138;
  return { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius, color: i % 6 ? '#48a326' : '#1f8aff' };
});
const zenon = mark.replace(/<svg[^>]*>/, '').replace('</svg>', '');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
<rect width="1200" height="630" fill="#030303"/>
<rect x="656" y="64" width="480" height="502" rx="40" fill="#bfbfbf"/><rect x="656" y="66" width="480" height="500" rx="40" fill="#0d0d0d"/>
<g fill="none" stroke="#262626">${[80, 140, 205].map(r => `<circle cx="${center.x}" cy="${center.y}" r="${r}"/>`).join('')}</g>
<g stroke="#8a8a8a" stroke-opacity=".22">${dots.map(d => `<line x1="${center.x}" y1="${center.y}" x2="${d.x}" y2="${d.y}"/>`).join('')}</g>
${dots.map(d => `<circle cx="${d.x}" cy="${d.y}" r="6" fill="${d.color}"/>`).join('')}
<circle cx="${center.x}" cy="${center.y}" r="30" fill="#0d0d0d" stroke="#73eb48" stroke-width="3"/><circle cx="${center.x}" cy="${center.y}" r="10" fill="#73eb48"/>
<g transform="translate(64 64)">${zenon}</g>
<g font-family="Giphurs" fill="#fafafa">
<text x="146" y="106" font-size="30">Zenon <tspan fill="#a1a1a1">Observatory</tspan></text>
<text x="64" y="286" font-size="68" letter-spacing="-1.4">A clearer view</text>
<text x="64" y="364" font-size="68" letter-spacing="-1.4">of the network.</text>
<text x="64" y="428" font-size="25" fill="#a1a1a1">Discover Zenon peers and see which</text><text x="64" y="462" font-size="25" fill="#a1a1a1">go-zenon versions they report.</text>
<text x="64" y="562" font-size="20" fill="#73eb48">0x3639.com/go-zenon-version</text>
</g></svg>`;
await writeFile(file('public/og-image.svg'), svg);
await writeFile(file('public/og-image.png'), raster(svg, 1200));
console.log('Generated the shared Z mark, social preview, and favicon sizes.');
