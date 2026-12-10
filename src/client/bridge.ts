// The frame's only door: one MessagePort the host transfers in.
//
// Written out here rather than imported from `acorn-plugin-sdk`, which is not published yet. When it
// is, this file is deleted and `connect` comes from there — the wire protocol is versioned and the
// shapes below are it, so the swap is an import change.
//
// The frame has no network at all (`connect-src 'none'`): no fetch, no XHR, no WebSocket. Everything
// goes through `send` below.

const PLUGIN_BRIDGE_VERSION = 1

export type FrameContext = {
  surface: string
  target: string
  nodeId: string
  projectId?: string
  /** Which rail row addressed this pane, when one did. */
  item?: string
  theme: string
  style: string
}

type Reply = { id: number; ok: true; status: number; body: unknown } | { id: number; ok: false; error: { code: string; message: string } }

type Appearance = { theme: string; style: string }

const pending = new Map<number, (reply: Reply) => void>()
const channelListeners = new Set<(payload: unknown) => void>()
const selectListeners = new Set<(item: string) => void>()
const appearanceListeners = new Set<(appearance: Appearance) => void>()

let port: MessagePort | null = null
let seq = 0

function applyAppearance(message: { theme: string; style: string; tokens?: Record<string, string> }): void {
  const root = document.documentElement
  root.dataset.theme = message.theme
  root.dataset.style = message.style
  // Mandatory, not polite: the host's own stylesheet is served at this origin but its token values are
  // not, so a frame that skips this renders every `var(--bg)` as nothing.
  for (const [token, value] of Object.entries(message.tokens ?? {})) root.style.setProperty(token, value)
  for (const listener of appearanceListeners) listener({ theme: message.theme, style: message.style })
}

export const connected: Promise<FrameContext> = new Promise((resolve, reject) => {
  addEventListener('message', (event: MessageEvent) => {
    // No origin check to get wrong: a message with no transferred port is not the handshake, and the
    // port itself is unforgeable.
    const data = event.data as { acornBridge?: number } | null
    if (!data || typeof data !== 'object') return
    if (data.acornBridge !== PLUGIN_BRIDGE_VERSION) {
      if ('acornBridge' in data) reject(new Error(`unsupported bridge version ${data.acornBridge}`))
      return
    }
    const transferred = event.ports[0]
    if (!transferred) return
    port = transferred
    port.onmessage = (message: MessageEvent) => receive(message.data, resolve)
    port.start()
  })
})

function receive(message: Record<string, unknown>, resolve: (context: FrameContext) => void): void {
  if (typeof message.id === 'number') {
    const waiting = pending.get(message.id)
    pending.delete(message.id)
    waiting?.(message as unknown as Reply)
    return
  }
  switch (message.kind) {
    case 'ready':
      // The host arms a ten-second deadline when it transfers the port and paints a placeholder if
      // nothing comes back, because a bundle that throws at module scope is otherwise a blank rectangle.
      port?.postMessage({ kind: 'connected' })
      resolve(message.context as FrameContext)
      return
    case 'appearance':
      applyAppearance(message as unknown as { theme: string; style: string; tokens: Record<string, string> })
      return
    case 'event':
      for (const listener of channelListeners) listener(message.payload)
      return
    case 'select':
      for (const listener of selectListeners) listener(message.item as string)
      return
    default:
      return
  }
}

const send = <T>(message: Record<string, unknown>): Promise<T> =>
  new Promise((resolve, reject) => {
    if (!port) return reject(new Error('the bridge is not connected'))
    const id = ++seq
    pending.set(id, (reply) => {
      if (reply.ok) resolve(reply.body as T)
      else reject(new Error(`${reply.error.code}: ${reply.error.message}`))
    })
    port.postMessage({ ...message, id })
  })

export const api = {
  get: <T>(path: string): Promise<T> => send<T>({ kind: 'api', method: 'GET', path }),
  post: <T>(path: string, body: unknown): Promise<T> => send<T>({ kind: 'api', method: 'POST', path, body }),
}

export const ui = {
  toast: (title: string, detail?: string): Promise<void> => send({ kind: 'ui', op: 'toast', title, detail }),
  copy: (text: string): Promise<void> => send({ kind: 'ui', op: 'copy', text }),
  /** Needs the `core.tasks:read` scope, and works only from a click: the host refuses it otherwise. */
  openTask: (taskId: string): Promise<void> => send({ kind: 'ui', op: 'openTask', taskId }),
}

/** Subscribe to a channel the manifest declared. Rejects on a host that does not have it, which is the
 *  signal to fall back to polling. */
export async function subscribe(channel: string, listener: (payload: unknown) => void): Promise<void> {
  channelListeners.add(listener)
  try {
    await send({ kind: 'subscribe', channel })
  } catch (error) {
    channelListeners.delete(listener)
    throw error
  }
}

export const onSelect = (listener: (item: string) => void): void => void selectListeners.add(listener)
export const onAppearance = (listener: (appearance: Appearance) => void): void => void appearanceListeners.add(listener)
