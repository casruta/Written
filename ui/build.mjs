import { build } from 'esbuild'
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
const output = 'public'
await mkdir(output, { recursive: true })
const { metafile } = await build({
  entryPoints: { written: 'src/main.ts', style: 'src/written.css' },
  outdir: output,
  bundle: true,
  metafile: true,
  minify: true,
  format: 'iife',
  target: 'chrome110',
  charset: 'utf8',
  loader: { '.woff2': 'dataurl', '.ttf': 'dataurl' },
  legalComments: 'inline',
})
await copyFile('src/written.svg', output + '/written.svg')
const html = (await readFile('src/index.html', 'utf8')).replace(
  'href="written.css"',
  'href="style.css"',
)
await writeFile(output + '/index.html', html)
await mkdir('../build', { recursive: true })
await writeFile(
  '../build/bundle-inputs.json',
  JSON.stringify(Object.keys(metafile.inputs), null, 2),
)
if (process.argv.includes('--standalone')) {
  const icon = 'data:image/svg+xml;base64,' + (await readFile('src/written.svg')).toString('base64')
  const css = await readFile(output + '/style.css', 'utf8')
  const js = (await readFile(output + '/written.js', 'utf8')).replace(/<\/script/gi, '<\\/script')
  const hash = createHash('sha256').update(js).digest('base64')
  const standalone = html
    .replace("script-src 'self'", "script-src 'sha256-" + hash + "'")
    .replaceAll('written.svg', icon)
    .replace('<link rel="stylesheet" href="style.css">', () => '<style>' + css + '</style>')
    .replace('<script src="written.js" defer></script>', '')
    .replace('</body>', () => '<script>' + js + '</script></body>')
  await mkdir('../dist', { recursive: true })
  await writeFile('../dist/Written.html', standalone)
}
