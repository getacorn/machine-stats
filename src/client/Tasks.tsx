// The Tasks card: what each Acorn task is running, and the dev servers left behind when a task's
// terminal or agent went away. The split itself happens in the node half (src/node/tasks.ts); this only
// draws it, and asks the node half to kill a process when someone confirms.
import { createSignal, Index, Show } from 'solid-js'
import { PLUGIN_ID, type OrphanLoad, type TaskLoad } from '../wire.ts'
import { api, ui } from './bridge.ts'
import { bytes, percent } from './format.ts'

const ROUTE = `/v1/p/${PLUGIN_ID}`

type Target = { pid: number; name: string }

export default function Tasks(props: { tasks: TaskLoad[]; orphans: OrphanLoad[] }) {
  // Both keyed by identity, never by row position. The rows re-sort every second, and a confirmation
  // held by position would move to whichever process slid into that row, which is the wrong one to kill.
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set())
  const [confirming, setConfirming] = createSignal<Target | null>(null)

  const key = (task: TaskLoad): string => task.id ?? 'acorn'
  const toggle = (task: TaskLoad): void => {
    setOpen((current) => {
      const next = new Set(current)
      if (!next.delete(key(task))) next.add(key(task))
      return next
    })
  }

  const kill = async (target: Target): Promise<void> => {
    setConfirming(null)
    try {
      const result = await api.post<{ ended: number } | { error: string }>(`${ROUTE}/kill`, target)
      if ('error' in result) await ui.toast(`Could not kill ${target.name}`, result.error)
      else await ui.toast(`Killed ${target.name}`, result.ended === 1 ? undefined : `${result.ended} processes ended`)
    } catch (error) {
      await ui.toast(`Could not kill ${target.name}`, error instanceof Error ? error.message : String(error))
    }
  }

  const killControl = (target: () => Target) => (
    <Show
      when={confirming()?.pid === target().pid}
      fallback={
        <button class="ui-btn" data-variant="ghost" data-size="xs" data-tone="danger" type="button" onClick={() => setConfirming(target())}>
          Kill
        </button>
      }
    >
      <span class="ms-confirm">
        {/* The held target, not the row's: by the time this is pressed the row may hold another process. */}
        <button class="ui-btn" data-variant="solid" data-size="xs" data-tone="danger" type="button" onClick={() => void kill(confirming()!)}>
          Yes, kill
        </button>
        <button class="ui-btn" data-variant="ghost" data-size="xs" type="button" onClick={() => setConfirming(null)}>
          Cancel
        </button>
      </span>
    </Show>
  )

  const running = () => props.tasks.filter((task) => task.id !== null).length

  return (
    <section class="ui-card ms-card ms-tasks" id="ms-tasks" data-focused="true">
      <div class="ms-card-head">
        <h2 class="ms-card-title">Tasks</h2>
        <span class="ms-detail">{running() === 1 ? '1 task running something' : `${running()} tasks running something`}</span>
      </div>
      <div class="ui-table-scroll" data-scroll>
        <table class="ui-table" data-size="sm">
          <thead>
            <tr>
              <th>Task</th>
              <th class="ms-right ms-col-num">CPU</th>
              <th class="ms-right ms-col-num">Memory</th>
              <th class="ms-right ms-col-num">Processes</th>
              <th class="ms-col-action" />
            </tr>
          </thead>
          <tbody>
            {/* `Index`, as in the process table: these rows are rebuilt every second. */}
            <Index each={props.tasks}>
              {(task) => (
                <>
                  <tr>
                    <td>
                      <button
                        class="ui-btn ms-disclosure"
                        data-variant="bare"
                        data-size="xs"
                        type="button"
                        aria-expanded={open().has(key(task()))}
                        onClick={() => toggle(task())}
                      >
                        <span aria-hidden="true">{open().has(key(task())) ? '▾' : '▸'}</span>
                        {task().title}
                      </button>
                    </td>
                    <td class="ms-right ms-mono">{percent(task().cpu / 100, 1)}</td>
                    <td class="ms-right ms-mono">{bytes(task().memory)}</td>
                    <td class="ms-right ms-mono">{task().count}</td>
                    <td class="ms-right">
                      <Show when={task().id}>
                        {(id) => (
                          <button class="ui-btn" data-variant="ghost" data-size="xs" type="button" onClick={() => void ui.openTask(id()).catch(() => {})}>
                            Open
                          </button>
                        )}
                      </Show>
                    </td>
                  </tr>
                  <Show when={open().has(key(task()))}>
                    <Index each={task().top}>
                      {(entry) => (
                        <tr class="ms-child">
                          <td>
                            {entry().name}
                            <span class="ms-instances">{entry().pid}</span>
                          </td>
                          <td class="ms-right ms-mono">{percent(entry().cpu / 100, 1)}</td>
                          <td class="ms-right ms-mono">{bytes(entry().memory)}</td>
                          <td />
                          <td class="ms-right">{entry().killable ? killControl(() => ({ pid: entry().pid, name: entry().name })) : null}</td>
                        </tr>
                      )}
                    </Index>
                  </Show>
                </>
              )}
            </Index>
          </tbody>
        </table>
      </div>

      <Show when={props.orphans.length}>
        <h3 class="ms-card-title">Orphaned</h3>
        <p class="ms-note">Dev tools still running after the terminal or agent that started them exited.</p>
        <div class="ui-table-scroll" data-scroll>
          <table class="ui-table" data-size="sm">
            <thead>
              <tr>
                <th>Where</th>
                <th class="ms-col-process">Process</th>
                <th class="ms-right ms-col-num">CPU</th>
                <th class="ms-right ms-col-num">Memory</th>
                <th class="ms-col-action" />
              </tr>
            </thead>
            <tbody>
              <Index each={props.orphans}>
                {(orphan) => (
                  <tr>
                    <td title={orphan().path}>{orphan().label}</td>
                    <td>
                      {orphan().name}
                      <Show when={orphan().count > 1}>
                        <span class="ms-instances">+{orphan().count - 1}</span>
                      </Show>
                    </td>
                    <td class="ms-right ms-mono">{percent(orphan().cpu / 100, 1)}</td>
                    <td class="ms-right ms-mono">{bytes(orphan().memory)}</td>
                    <td class="ms-right">{killControl(() => ({ pid: orphan().pid, name: orphan().name }))}</td>
                  </tr>
                )}
              </Index>
            </tbody>
          </table>
        </div>
      </Show>
    </section>
  )
}
