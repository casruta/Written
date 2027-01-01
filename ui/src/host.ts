// The production host exposes narrow file-dialog and recovery operations.
// A browser version uses downloads and local browser storage for previews.
export type Startup = { snapshot: string; filename: string; warning: string; hasLaunch: boolean; updated: string }
export type Choice = { name: string; base64: string }
export interface Host {
  Restore(): Promise<Startup>
  Ready(): Promise<void>
  Finish(): Promise<void>
  RememberWindow(): Promise<void>
  CheckUpdate(): Promise<{ current: string; latest: string }>
  InstallUpdate(): Promise<void>
  Restart(): Promise<void>
  Remember(snapshot: string): Promise<void>
  ChosenLayers?(): Promise<string>
  Choose(fromLaunch: boolean): Promise<Choice>
  Begin(useChosen: boolean, plainText: boolean, snapshot: string): Promise<void>
  Capture(encoded: string): Promise<string>
  Save(encoded: string, suggestion: string, asCopy: boolean): Promise<string>
  Export(text: string, suggestion: string, kind: 'md' | 'pdf'): Promise<string>
}
interface Runtime {
  WindowMinimise(): void
  WindowToggleMaximise(): void
  WindowIsMaximised(): Promise<boolean>
  WindowSetTitle(value: string): void
  EventsOn(name: string, handler: () => void): void
}
declare global {
  interface Window {
    go?: { main?: { Desktop?: Host } }
    runtime?: Runtime
    wails?: { flags: { borderThickness: number } }
    WailsInvoke?(message: string): void
  }
}
export function toBase64(bytes: Uint8Array) {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 16384)
    bin += String.fromCharCode(...bytes.subarray(i, i + 16384))
  return btoa(bin)
}
export function fromBase64(text: string) {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
}

function download(data: BlobPart, name: string, type: string) {
  const a = document.createElement('a')
  a.download = name
  a.href = URL.createObjectURL(new Blob([data], { type }))
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 20000)
}
// The share sheet is how iOS saves a file, sends it or opens it elsewhere.
// Returns false when the author closes it without choosing anything.
async function handOver(data: BlobPart, name: string, type: string) {
  const file = new File([data], name, { type })
  if (!touch || !navigator.canShare?.({ files: [file] })) {
    download(data, name, type)
    return true
  }
  try {
    await navigator.share({ files: [file] })
    return true
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') return false
    throw err
  }
}
const key = 'written.preview.v1'
const browserHost: Host = {
  async Restore() {
    return {
      snapshot: localStorage.getItem(key) || '',
      filename: '',
      warning: '',
      hasLaunch: false,
      updated: '',
    }
  },
  async Ready() {},
  async Finish() {},
  async RememberWindow() {},
  // Only the Windows app shows the update button.
  async CheckUpdate() {
    return { current: '', latest: '' }
  },
  async InstallUpdate() {},
  async Restart() {},
  async Remember(snapshot) {
    localStorage.setItem(key, snapshot)
  },
  async Begin(_, _plainText, snapshot) {
    localStorage.setItem(key, snapshot)
  },
  async Capture(encoded) {
    const name = 'Written ' + new Date().toISOString().replace(/[:.]/g, '-') + '.png'
    download(fromBase64(encoded), name, 'image/png')
    return name
  },
  async Choose() {
    return new Promise<Choice>((resolve, reject) => {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = '.docx,.md,.txt'
      input.oncancel = () => resolve({ name: '', base64: '' })
      input.onchange = async () => {
        try {
          const file = input.files?.[0]
          if (!file) return resolve({ name: '', base64: '' })
          if (file.size > 24 * 1024 * 1024) throw Error('Choose a file smaller than 24 MB.')
          resolve({ name: file.name, base64: toBase64(new Uint8Array(await file.arrayBuffer())) })
        } catch (e) {
          reject(e)
        }
      }
      input.click()
    })
  },
  async Save(encoded, suggestion) {
    const name = suggestion + '.docx'
    const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    return (await handOver(fromBase64(encoded), name, type)) ? name : ''
  },
  async Export(text, suggestion, kind) {
    if (kind === 'pdf') {
      window.print()
      return ''
    }
    const name = suggestion + '.md'
    return (await handOver(text, name, 'text/markdown;charset=utf-8')) ? name : ''
  },
}
export const native = Boolean(window.go?.main?.Desktop)
export const touch = !native && matchMedia('(pointer: coarse)').matches
export const host = window.go?.main?.Desktop ?? browserHost
export const runtime = window.runtime
