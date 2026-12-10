// Which Acorn task is using the machine, and which dev servers outlived the task that started them.
//
// The idea is claude-load's (github.com/Gerrux/claude-load), which splits a machine's load by Claude
// session. In Acorn the unit people think in is the task, so that is what this splits by. Two kinds of
// process belong to a task:
//
//   1. **The node's own children.** This plugin runs in a worker thread inside the node, so
//      `process.pid` is the node's pid, and every agent Acorn starts is a child of it. A child's working
//      folder says which task it is for.
//   2. **Terminal panes.** Acorn runs terminals inside `tmux`, whose server detaches from the node, so a
//      terminal's shell is not under the node at all. `tmux list-panes` names each pane's shell and its
//      current folder, which is cheaper and fresher than asking `lsof`.
//
// A process's whole tree goes with it. The orphan rules are copied from claude-load's `hooks/posix.ts`
// rather than reinvented, because they have been tuned against real machines.
import { execFile } from 'node:child_process'
import { platform } from 'node:os'
import type { Live, OrphanLoad, TaskLoad, TaskProcess } from '../wire.ts'
import { readProcesses, type RawProcess } from './processes.ts'

export type TaskPath = { id: string; title: string; path: string }
export type Pane = { pid: number; path: string }

const KB = 1024
const TIMEOUT_MS = 4_000
/** How many processes each task row lists. */
const TOP = 8
/** Acorn's own tmux sessions, from the terminal plugin's `TMUX_PREFIX`. A person's own tmux shares the
 *  server and is left out. */
const TMUX_PREFIX = 'acorn-'

// From claude-load: a dev-named root is a candidate orphan, a shell alone is not worth reporting, and a
// tree has to weigh something before it earns a row.
const DEV_NAMES =
  /^(node|python[0-9.]*|pythonw|cargo|rustc|rust-analyzer|java|esbuild|pnpm|npm|bash|sh|zsh|fish|git|adb|gradle|tsc|vite|uv|deno|bun|make|ruby|go|gopls|cmake)(\.exe)?$/i
const SHELLS = /^(bash|sh|zsh|fish|powershell|pwsh|cmd|conhost)(\.exe)?$/i
const INIT_NAMES = /^(init|systemd|launchd)$/
const SYSTEM_DIR = /^\/(usr|bin|sbin|lib|lib64|etc|dev|sys|proc|System|Library|Applications|private\/var)(\/|$)/
/** A share of the whole machine, so 0.003 is 0.3% of every core together. */
const ORPHAN_CPU_SHARE = 0.003
const ORPHAN_KB = 150 * 1024
/** A worktree folder under some data root. A folder inside one that no active task owns is an archived
 *  task's, even when the folder also sits inside a project checkout. */
const WORKTREE = /^(.*\/\.acorn\/worktrees\/[^/]+)/

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/** Sum over a tree, every process counted once. */
const sum = (members: readonly RawProcess[]) => ({
  cpu: members.reduce((total, member) => total + member.cpu, 0),
  memory: members.reduce((total, member) => total + member.memRss * KB, 0),
  count: members.length,
})

// ── Who owns what ─────────────────────────────────────────────────────────────────────────────────

export type Ownership = {
  /** The node's direct children, whose working folders say which task each is for. */
  nodeChildren: RawProcess[]
  /** `heavy` is claude-load's weight floor. `attribute` waives it for a tree inside a task's folder. */
  orphans: { root: RawProcess; members: RawProcess[]; heavy: boolean }[]
  tree: Tree
}

type Tree = (pid: number) => { process: RawProcess; depth: number }[]

/** A process with its descendants, depth first. Depth 0 is the process itself. */
export function treeOf(list: readonly RawProcess[]): Tree {
  const byPid = new Map(list.map((entry) => [entry.pid, entry]))
  const children = new Map<number, RawProcess[]>()
  for (const entry of list) {
    if (entry.ppid === entry.pid) continue
    const siblings = children.get(entry.ppid)
    if (siblings) siblings.push(entry)
    else children.set(entry.ppid, [entry])
  }
  return (pid) => {
    const root = byPid.get(pid)
    if (!root) return []
    const out: { process: RawProcess; depth: number }[] = []
    const seen = new Set([pid])
    const stack = [{ process: root, depth: 0 }]
    for (let next = stack.pop(); next; next = stack.pop()) {
      out.push(next)
      for (const child of children.get(next.process.pid) ?? []) {
        if (seen.has(child.pid)) continue
        seen.add(child.pid)
        stack.push({ process: child, depth: next.depth + 1 })
      }
    }
    return out
  }
}

/** The first pass: what is the node's, and which trees have lost their parent. Split from `attribute`
 *  so the caller can look up working folders for only the few processes that need one. */
export function ownership(list: readonly RawProcess[], nodePid: number, cores: number): Ownership {
  const byPid = new Map(list.map((entry) => [entry.pid, entry]))
  const tree = treeOf(list)

  // The node and everything above it are never an orphan. A node started by `pnpm dev` from a terminal
  // that has since closed has a dev-named, parentless ancestor, and killing that tree would kill Acorn.
  const protectedPids = new Set(tree(nodePid).map((entry) => entry.process.pid))
  for (let pid = byPid.get(nodePid)?.ppid; pid && byPid.has(pid) && !protectedPids.has(pid); pid = byPid.get(pid)!.ppid) {
    protectedPids.add(pid)
  }

  const parentDead = (entry: RawProcess): boolean => {
    const parent = byPid.get(entry.ppid)
    return entry.ppid <= 1 || entry.ppid === entry.pid || !parent || INIT_NAMES.test(parent.name)
  }

  const orphans: Ownership['orphans'] = []
  for (const root of list) {
    if (root.pid <= 1 || protectedPids.has(root.pid) || !DEV_NAMES.test(root.name) || !parentDead(root)) continue
    const members = tree(root.pid).map((entry) => entry.process)
    const { cpu } = sum(members)
    const kb = members.reduce((total, member) => total + member.memRss, 0)
    const qualifies = members.some((member) => DEV_NAMES.test(member.name) && !SHELLS.test(member.name))
    if (qualifies) orphans.push({ root, members, heavy: cpu / 100 / cores >= ORPHAN_CPU_SHARE || kb >= ORPHAN_KB })
  }

  return { nodeChildren: list.filter((entry) => entry.ppid === nodePid && entry.pid !== nodePid), orphans, tree }
}

/** The active task whose folder holds `path`, the deepest one when tasks nest: a project's root task
 *  holds every worktree that lives inside the checkout. */
export function taskFor(path: string | undefined, tasks: readonly TaskPath[]): TaskPath | null {
  if (!path) return null
  let match: TaskPath | null = null
  for (const task of tasks) {
    const inside = path === task.path || path.startsWith(`${task.path}/`)
    if (inside && (!match || task.path.length > match.path.length)) match = task
  }
  const worktree = WORKTREE.exec(path)?.[1]
  if (match && worktree && match.path.length < worktree.length) return null
  return match
}

// ── Splitting the load ────────────────────────────────────────────────────────────────────────────

export function attribute(
  owned: Ownership,
  input: { nodePid: number; panes: readonly Pane[]; tasks: readonly TaskPath[]; cwd: (pid: number) => string | undefined },
): { tasks: TaskLoad[]; orphans: OrphanLoad[] } {
  // Each root with how deep its protected processes go. An agent's root is the provider wrapper and its
  // child is the CLI, so two levels are Acorn's. A pane's shell is one. Below those are the commands the
  // agent or the person ran, and those can be killed.
  type Root = { pid: number; protect: number }
  const roots = new Map<string | null, Root[]>()
  const add = (taskId: string | null, root: Root): void => {
    const list = roots.get(taskId)
    if (list) list.push(root)
    else roots.set(taskId, [root])
  }
  for (const child of owned.nodeChildren) add(taskFor(input.cwd(child.pid), input.tasks)?.id ?? null, { pid: child.pid, protect: 2 })
  for (const pane of input.panes) add(taskFor(pane.path, input.tasks)?.id ?? null, { pid: pane.pid, protect: 1 })

  const claimed = new Set<number>()
  const load = (id: string | null, title: string, list: readonly Root[], everyoneProtected: boolean): TaskLoad | null => {
    const members: TaskProcess[] = []
    const raw: RawProcess[] = []
    for (const root of list) {
      for (const { process: entry, depth } of owned.tree(root.pid)) {
        if (claimed.has(entry.pid)) continue
        claimed.add(entry.pid)
        raw.push(entry)
        members.push({ pid: entry.pid, name: entry.name, cpu: entry.cpu, memory: entry.memRss * KB, killable: !everyoneProtected && depth >= root.protect })
      }
    }
    if (!raw.length) return null
    const top = members.sort((a, b) => b.cpu - a.cpu || b.memory - a.memory).slice(0, TOP)
    return { id, title, ...sum(raw), top }
  }

  const tasks: TaskLoad[] = []
  for (const task of input.tasks) {
    const row = load(task.id, task.title, roots.get(task.id) ?? [], false)
    if (row) tasks.push(row)
  }
  tasks.sort((a, b) => b.cpu - a.cpu || b.memory - a.memory)
  // Last, so it takes only what no task claimed: the node itself, its helpers such as this plugin's own
  // `top`, and any agent or terminal outside every task. None of it is killable from here.
  const acorn = load(null, 'Acorn', [{ pid: input.nodePid, protect: 0 }, ...(roots.get(null) ?? [])], true)
  if (acorn) tasks.push(acorn)

  const orphans: OrphanLoad[] = []
  for (const { root, members, heavy } of owned.orphans) {
    const path = input.cwd(root.pid)
    // An unknown or system folder is claude-load's signal that this is the machine's, not someone's work.
    if (!path || path === '/' || SYSTEM_DIR.test(path)) continue
    const task = taskFor(path, input.tasks)
    const worktree = WORKTREE.exec(path)?.[1]
    // Where this differs from claude-load. macOS compresses an idle process's memory, so a dev server
    // left in a task's folder can weigh 12 MB and still be exactly what someone wants to clean up.
    if (!heavy && !task && !worktree) continue
    orphans.push({
      pid: root.pid,
      name: root.name,
      path,
      label: task?.title ?? baseName(worktree ?? path),
      taskId: task?.id ?? null,
      ...sum(members),
    })
  }
  orphans.sort((a, b) => b.cpu - a.cpu || b.memory - a.memory)
  return { tasks, orphans }
}

/** An active task and the folder its processes run in. A task with no branch runs in its project's
 *  checkout; one with a branch has no folder until its worktree is first made, and so nothing running. */
export function taskPaths(
  tasks: readonly { id: string; title: string; projectId: string; branch: string | null; worktreePath: string | null }[],
  checkouts: readonly { id: string; path: string }[],
): TaskPath[] {
  const roots = new Map(checkouts.map((checkout) => [checkout.id, checkout.path]))
  return tasks.flatMap((task) => {
    const path = task.worktreePath ?? (task.branch === null ? roots.get(task.projectId) : undefined)
    return path ? [{ id: task.id, title: task.title, path: path.replace(/\/+$/, '') }] : []
  })
}

// ── Reading working folders ───────────────────────────────────────────────────────────────────────

/** `lsof -a -d cwd -Fn -p …` prints `p<pid>` and then `n<path>` for each process. */
export function parseLsof(stdout: string): Map<number, string> {
  const out = new Map<number, string>()
  let pid = 0
  for (const line of stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('n') && pid) out.set(pid, line.slice(1))
  }
  return out
}

/** `tmux list-panes -a -F '#{session_name}\t#{pane_pid}\t#{pane_current_path}'`, Acorn's sessions only. */
export function parsePanes(stdout: string): Pane[] {
  const out: Pane[] = []
  for (const line of stdout.split('\n')) {
    const [session, pid, path] = line.split('\t')
    if (session?.startsWith(TMUX_PREFIX) && Number(pid) > 0 && path) out.push({ pid: Number(pid), path })
  }
  return out
}

// A fixed argv and no shell, as in processes.ts. Both commands are allowed to fail: `lsof` exits 1 when
// one of the pids has gone, and still prints the rest, and `tmux` exits 1 when no server is running.
const run = (file: string, args: string[]): Promise<string> =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (_error, stdout) => resolve(stdout ?? ''))
  })

const readCwds = async (pids: readonly number[]): Promise<Map<number, string>> =>
  parseLsof(await run('lsof', ['-a', '-d', 'cwd', '-Fn', '-p', pids.join(',')]))

const readPanes = async (): Promise<Pane[]> =>
  parsePanes(await run('tmux', ['list-panes', '-a', '-F', '#{session_name}\t#{pane_pid}\t#{pane_current_path}']))

export type TaskReader = {
  /** Re-read the task list. On the sampler's slow lane, since tasks change over minutes. */
  refresh: () => Promise<void>
  read: (list: readonly RawProcess[]) => Promise<{ tasks: TaskLoad[]; orphans: OrphanLoad[] } | null>
}

export function createTaskReader(load: () => Promise<TaskPath[]>, cores: number): TaskReader {
  let tasks: TaskPath[] = []
  // A process's working folder, kept while the pid lives under the same name, so `lsof` runs only for
  // processes it has not seen. An agent does not change folder once started.
  const cwds = new Map<number, { name: string; cwd: string }>()

  return {
    refresh: async () => {
      tasks = await load()
    },
    read: async (list) => {
      // shortcut: Windows has `ps`'s parents through systeminformation but no cheap working-folder read,
      // so no task split there. Upgrade when someone asks for it on Windows.
      if (platform() === 'win32') return null
      const owned = ownership(list, process.pid, cores)
      const live = new Map(list.map((entry) => [entry.pid, entry.name]))
      for (const [pid, entry] of cwds) if (live.get(pid) !== entry.name) cwds.delete(pid)
      const missing = [...owned.nodeChildren, ...owned.orphans.map((orphan) => orphan.root)].filter((entry) => !cwds.has(entry.pid))
      const [found, panes] = await Promise.all([missing.length ? readCwds(missing.map((entry) => entry.pid)) : new Map<number, string>(), readPanes()])
      // An empty folder is remembered too, so a process `lsof` cannot read is not asked about every second.
      for (const entry of missing) cwds.set(entry.pid, { name: entry.name, cwd: found.get(entry.pid) ?? '' })
      return attribute(owned, { nodePid: process.pid, panes, tasks, cwd: (pid) => cwds.get(pid)?.cwd || undefined })
    },
  }
}

// ── Killing ───────────────────────────────────────────────────────────────────────────────────────

/** End a process and everything under it, if the pane offered it. Two checks first, both claude-load's:
 *  the pid has to be one the last sample listed as killable, and a fresh `ps` has to show it still
 *  running under the same name, so a pid the system has handed to something else is left alone.
 *
 *  A refusal is a result rather than an HTTP error, because the host's frame bridge replaces an error
 *  response's body with its status code, and the pane wants to say why. */
export async function killTree(
  pid: number,
  name: string,
  live: Live | null,
  read: () => Promise<{ list: RawProcess[] }> = readProcesses,
): Promise<{ ended: number } | { error: string }> {
  const offered =
    live?.orphans?.some((orphan) => orphan.pid === pid && orphan.name === name) ||
    live?.tasks?.some((task) => task.top.some((entry) => entry.pid === pid && entry.name === name && entry.killable))
  if (!offered) return { error: 'It is no longer in the list this pane can kill from.' }

  const { list } = await read()
  const current = list.find((entry) => entry.pid === pid)
  if (!current || current.name !== name) return { error: 'It has already exited.' }

  const members = treeOf(list)(pid).map((entry) => entry.process.pid)
  let ended = 0
  for (const member of members) {
    try {
      process.kill(member, 'SIGTERM')
      ended += 1
    } catch {
      // Gone between the read and the signal, or not ours to signal. The rest of the tree still goes.
    }
  }
  return { ended }
}
