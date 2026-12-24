import { build } from 'esbuild'
import { readFile, writeFile, mkdir, copyFile, readdir, rm } from 'node:fs/promises'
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
  loader: { '.woff2': 'dataurl', '.ttf': 'dataurl', '.svg': 'text' },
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
// The version for phones: a folder of static files that a browser can install
// and open without a connection.
if (process.argv.includes('--web')) {
  const web = '../dist/web'
  await rm(web, { recursive: true, force: true })
  await mkdir(web, { recursive: true })
  await build({
    entryPoints: { written: 'src/main.ts', style: 'src/written.css' },
    outdir: web,
    bundle: true,
    minify: true,
    format: 'iife',
    target: ['safari16.4', 'chrome110'],
    charset: 'utf8',
    loader: { '.woff2': 'dataurl', '.ttf': 'dataurl', '.svg': 'text' },
    legalComments: 'inline',
  })
  const head = [
    '<link rel="manifest" href="manifest.webmanifest">',
    '<link rel="apple-touch-icon" href="icon-180.png">',
    '<meta name="theme-color" content="#161616">',
    '<meta name="apple-mobile-web-app-title" content="Written">',
    '<meta name="apple-mobile-web-app-status-bar-style" content="default">',
    '<meta name="format-detection" content="telephone=no">',
  ]
  await writeFile(
    web + '/index.html',
    html
      .replace("connect-src 'self'", "connect-src 'self'; manifest-src 'self'; worker-src 'self'")
      .replace('</head>', head.map((line) => '  ' + line + '\n').join('') + '</head>'),
  )
  await copyFile('src/written.svg', web + '/written.svg')
  for (const name of ['manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'])
    await copyFile('web/' + name, web + '/' + name)
  // The version is a hash of every file, so any change reaches the phone.
  const hash = createHash('sha256')
  const names = (await readdir(web)).sort()
  for (const name of names) hash.update(name).update(await readFile(web + '/' + name))
  const worker = (await readFile('web/sw.js', 'utf8'))
    .replace('__VERSION__', hash.digest('hex').slice(0, 16))
    .replace('__FILES__', JSON.stringify(['./', ...names.filter((name) => name !== 'index.html')]))
  await writeFile(web + '/sw.js', worker)
}
