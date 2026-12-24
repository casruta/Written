import icon from '../../build/written.svg'
import { byId } from './views.ts'

// Milliseconds. The last pixel lands at `landed`, then the pixels give way to
// the smooth letter.
const length = 2250
const landed = 1420
const smooth = 260
const flight = 960
const cell = 2

interface Pixel {
  // Both positions are measured from the middle of the window.
  x: number
  y: number
  fromX: number
  fromY: number
  bend: number
  delay: number
  shade: number
}

// The letter comes from the app icon's own file, so the two always match.
const letter = new Path2D(/<path[^>]* d="([^"]+)"/.exec(icon)![1])
const artwork = 64

const clamp = (n: number) => Math.min(1, Math.max(0, n))
const ease = (n: number) => (n < 0.5 ? 4 * n ** 3 : 1 - (2 - 2 * n) ** 3 / 2)

// One pixel for every cell the letter covers, each starting somewhere else.
function scatter(size: number): Pixel[] {
  const cells = size / cell
  const sample = document.createElement('canvas')
  sample.width = sample.height = cells
  const context = sample.getContext('2d', { willReadFrequently: true })!
  context.scale(cells / artwork, cells / artwork)
  context.fill(letter, 'evenodd')
  const { data } = context.getImageData(0, 0, cells, cells)
  const pixels: Pixel[] = []
  for (let i = 0; i < cells * cells; i++) {
    if (data[4 * i + 3] < 128) continue
    const column = i % cells
    const angle = Math.random() * 2 * Math.PI
    const distance = 0.62 * Math.sqrt(Math.random())
    pixels.push({
      x: column * cell - size / 2,
      y: Math.floor(i / cells) * cell - size / 2,
      fromX: Math.cos(angle) * distance * innerWidth,
      fromY: Math.sin(angle) * distance * innerHeight,
      bend: (Math.random() - 0.3) * 0.5,
      // The letter fills in from left to right, the way it would be written.
      delay: (landed - flight) * (0.6 * (column / cells) + 0.4 * Math.random()),
      shade: 0.5 + 0.5 * Math.random(),
    })
  }
  return pixels
}

export function dismissIntro() {
  document.getElementById('intro')?.remove()
}

export function playIntro() {
  const intro = byId('intro')
  const canvas = intro.querySelector('canvas')!
  const context = canvas.getContext('2d')
  // A page loaded in a background tab can have no size yet.
  const size = 2 * cell * Math.round(Math.min(224, innerWidth * 0.5, innerHeight * 0.5) / cell / 2)
  if (!context || size === 0 || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    dismissIntro()
    return
  }
  const pixels = scatter(size)
  const events = new AbortController()
  function finish() {
    events.abort()
    dismissIntro()
  }
  // The animation never gates startup. The same event also reaches the editor.
  for (const name of ['keydown', 'pointerdown', 'wheel', 'beforeinput']) {
    window.addEventListener(name, finish, { capture: true, passive: true, signal: events.signal })
  }

  const color = getComputedStyle(intro).color
  // One clock runs the pixels and the final fade.
  const clock = intro.animate({ opacity: [1, 1, 0], offset: [0, 0.89, 1] }, length)
  clock.onfinish = finish
  window.setTimeout(finish, length + 750)

  function draw() {
    if (!canvas.isConnected) return
    requestAnimationFrame(draw)
    const now = Number(clock.currentTime ?? 0)
    const ratio = devicePixelRatio
    const width = Math.round(innerWidth * ratio)
    const height = Math.round(innerHeight * ratio)
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    const middleX = Math.round(width / 2)
    const middleY = Math.round(height / 2)
    context!.setTransform(ratio, 0, 0, ratio, middleX, middleY)
    context!.clearRect(-innerWidth, -innerHeight, 2 * innerWidth, 2 * innerHeight)
    context!.fillStyle = color

    // The letter covers the pixels before they fade, so its middle never dims.
    const blend = clamp((now - landed) / smooth)
    if (blend < 1) {
      const appear = clamp(now / 220)
      for (const p of pixels) {
        const way = ease(clamp((now - p.delay) / flight))
        const left = 1 - way
        const curve = p.bend * way * left
        const side = cell * (0.55 + 0.45 * way)
        context!.globalAlpha = appear * (p.shade + (1 - p.shade) * way) * Math.min(1, 2 - 2 * blend)
        context!.fillRect(
          p.x + (p.fromX - p.x) * left - (p.fromY - p.y) * curve,
          p.y + (p.fromY - p.y) * left + (p.fromX - p.x) * curve,
          side,
          side,
        )
      }
    }
    if (blend > 0) {
      context!.globalAlpha = Math.min(1, 2 * blend)
      context!.translate(-size / 2, -size / 2)
      context!.scale(size / artwork, size / artwork)
      context!.fill(letter, 'evenodd')
    }
  }
  draw()
}
