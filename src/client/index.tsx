// The frame's entry point: everything between this bundle evaluating and the pane being on screen.
//
// Kept apart from App.tsx so the component can be rendered in a test. The two side effects here are the
// reason: a stylesheet injected into the document, and a wait for the MessagePort the host transfers.
import { render } from 'solid-js/web'
import uplotCss from 'uplot/dist/uPlot.min.css?inline'
import ownCss from './styles.css?inline'
import { PLUGIN_ID, type Snapshot } from '../wire.ts'
import { api, connected } from './bridge.ts'
import App from './App.tsx'

// Injected rather than linked: a plugin origin serves one file of ours, so a stylesheet beside it would
// 404. uPlot's own CSS travels the same way.
const style = document.createElement('style')
style.textContent = `${uplotCss}\n${ownCss}`
document.head.append(style)

const root = document.createElement('div')
document.body.append(root)

connected
  .then(async (context) => {
    // The one blocking read: the static facts plus the history behind the charts, so a pane that just
    // mounted draws three minutes of chart rather than one dot that fills in over three minutes.
    const snapshot = await api.get<Snapshot>(`/v1/p/${PLUGIN_ID}/snapshot`)
    render(() => <App snapshot={snapshot} item={context.item} />, root)
  })
  .catch((error: unknown) => {
    console.error(`[${PLUGIN_ID}] failed to start`, error)
    root.className = 'ui-alert'
    root.dataset.variant = 'banner'
    root.dataset.tone = 'danger'
    root.textContent = `Machine stats could not start: ${error instanceof Error ? error.message : String(error)}`
  })
