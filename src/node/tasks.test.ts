import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Live } from '../wire.ts'
import type { RawProcess } from './processes.ts'
import { attribute, killTree, ownership, parseLsof, parsePanes, taskFor, taskPaths, type TaskPath } from './tasks.ts'

const NODE = 100
const MB = 1024

const proc = (pid: number, ppid: number, name: string, cpu = 0, memMb = 10): RawProcess => ({ pid, ppid, name, cpu, memRss: memMb * MB })

// Shaped like this machine on the day this was written: the project's root task holds the checkout, and
// every other task's worktree lives inside it, under the dev data root.
const REPO = '/Users/sam/acorn'
const WORKTREES = `${REPO}/apps/node/.acorn/worktrees`
const tasks: TaskPath[] = [
  { id: 'main', title: 'Main', path: REPO },
  { id: 'feat', title: 'Add search', path: `${WORKTREES}/sam-acorn-search` },
]

describe('taskFor', () => {
  it('picks the deepest task when one task folder holds another', () => {
    expect(taskFor(`${WORKTREES}/sam-acorn-search/apps/site`, tasks)?.id).toBe('feat')
    expect(taskFor(`${REPO}/apps/site`, tasks)?.id).toBe('main')
  })

  it('gives an archived worktree to nobody, even though it sits inside the root task', () => {
    // Without this the Main task would collect every dev server left behind by an archived task.
    expect(taskFor(`${WORKTREES}/sam-acorn-old-acorn-archive/apps/site`, tasks)).toBeNull()
  })

  it('does not match a folder that only shares a prefix', () => {
    expect(taskFor('/Users/sam/acorn-cloud', tasks)).toBeNull()
  })
})

describe('attribute', () => {
  const list = [
    proc(1, 0, 'launchd'),
    proc(NODE, 1, 'node', 5, 300),
    // An agent in the search task: the provider wrapper, its CLI, and a dev server the agent started.
    proc(200, NODE, 'node', 1, 80),
    proc(201, 200, 'claude', 20, 400),
    proc(202, 201, 'vite', 30, 200),
    // One of the node's own helpers, in no task.
    proc(300, NODE, 'caffeinate'),
    // A terminal in the root task: tmux's server, the pane's shell, and what the person ran in it.
    proc(400, 1, 'tmux'),
    proc(401, 400, 'zsh'),
    proc(402, 401, 'pnpm', 2, 100),
  ]
  const cwds = new Map([
    [200, `${WORKTREES}/sam-acorn-search`],
    [300, '/'],
  ])
  const split = () =>
    attribute(ownership(list, NODE, 8), { nodePid: NODE, panes: [{ pid: 401, path: REPO }], tasks, cwd: (pid) => cwds.get(pid) })

  it('sums each task over its whole tree, busiest first, with Acorn last', () => {
    const { tasks: rows } = split()
    expect(rows.map((row) => [row.id, row.count, row.cpu])).toEqual([
      ['feat', 3, 51],
      ['main', 2, 2],
      [null, 2, 5],
    ])
    expect(rows[0]!.memory).toBe(680 * MB * 1024)
  })

  it('protects the processes a task runs through, and offers the rest', () => {
    const { tasks: rows } = split()
    const killable = (id: string | null) =>
      Object.fromEntries(rows.find((row) => row.id === id)!.top.map((entry) => [entry.name, entry.killable]))
    // The agent's wrapper and CLI are Acorn's to stop. The dev server it started is not.
    expect(killable('feat')).toEqual({ node: false, claude: false, vite: true })
    expect(killable('main')).toEqual({ zsh: false, pnpm: true })
    // Nothing in Acorn's own row is killable, the node least of all.
    expect(killable(null)).toEqual({ node: false, caffeinate: false })
  })
})

describe('orphans', () => {
  const find = (list: RawProcess[], cwd: Record<number, string>, nodePid = NODE) =>
    attribute(ownership(list, nodePid, 8), { nodePid, panes: [], tasks, cwd: (pid) => cwd[pid] }).orphans

  it('finds a heavy dev server whose parent exited, and names the task by its folder', () => {
    const list = [proc(NODE, 1, 'node'), proc(500, 1, 'node', 0, 200), proc(501, 500, 'esbuild', 1, 20)]
    expect(find(list, { 500: `${REPO}/apps/site` })).toMatchObject([{ pid: 500, label: 'Main', taskId: 'main', count: 2 }])
  })

  it('names an archived worktree by its folder', () => {
    const list = [proc(NODE, 1, 'node'), proc(500, 1, 'vite', 0, 200)]
    expect(find(list, { 500: `${WORKTREES}/sam-acorn-old-acorn-archive/apps/site` })).toMatchObject([
      { label: 'sam-acorn-old-acorn-archive', taskId: null },
    ])
  })

  it('keeps a light tree inside a task, where claude-load would drop it', () => {
    const list = [proc(NODE, 1, 'node'), proc(500, 1, 'pnpm', 0, 6), proc(501, 500, 'node', 0, 6)]
    expect(find(list, { 500: `${WORKTREES}/sam-acorn-search` })).toMatchObject([{ pid: 500, taskId: 'feat' }])
  })

  it('leaves out light trees elsewhere, shells alone, apps, and system folders', () => {
    const list = [
      proc(NODE, 1, 'node'),
      proc(500, 1, 'node', 0, 20),
      proc(501, 1, 'zsh', 0, 400),
      proc(502, 1, 'Slack', 50, 900),
      proc(503, 1, 'node', 0, 400),
    ]
    expect(find(list, { 500: '/tmp/scratch', 501: REPO, 502: REPO, 503: '/' })).toEqual([])
  })

  it('never offers the node, or a parentless runner above it', () => {
    // `pnpm dev` from a terminal that has since closed: killing that tree would kill Acorn.
    const list = [proc(600, 1, 'pnpm', 0, 400), proc(NODE, 600, 'node', 0, 400)]
    expect(find(list, { 600: REPO, [NODE]: REPO })).toEqual([])
  })
})

describe('parsers', () => {
  it('reads working folders from lsof', () => {
    expect(parseLsof('p14614\nfcwd\nn/Users/sam/acorn\np97454\nfcwd\nn/tmp/a b\n')).toEqual(
      new Map([
        [14614, '/Users/sam/acorn'],
        [97454, '/tmp/a b'],
      ]),
    )
  })

  it("keeps only Acorn's own tmux panes", () => {
    expect(parsePanes('acorn-340c\t19407\t/Users/sam/acorn\nwork\t555\t/Users/sam\n')).toEqual([{ pid: 19407, path: '/Users/sam/acorn' }])
  })

  it('gives a branchless task its checkout, and a worktree task its worktree', () => {
    const active = [
      { id: 'main', title: 'Main', projectId: 'p', branch: null, worktreePath: null },
      { id: 'feat', title: 'Feat', projectId: 'p', branch: 'feat', worktreePath: '/w/feat/' },
      { id: 'later', title: 'Later', projectId: 'p', branch: 'later', worktreePath: null },
    ]
    expect(taskPaths(active, [{ id: 'p', path: '/repo' }])).toEqual([
      { id: 'main', title: 'Main', path: '/repo' },
      { id: 'feat', title: 'Feat', path: '/w/feat' },
    ])
  })
})

describe('killTree', () => {
  afterEach(() => vi.restoreAllMocks())

  const live = {
    tasks: [{ id: 'feat', title: 'Feat', cpu: 0, memory: 0, count: 2, top: [{ pid: 202, name: 'vite', cpu: 0, memory: 0, killable: true }, { pid: 201, name: 'claude', cpu: 0, memory: 0, killable: false }] }],
    orphans: [{ pid: 500, name: 'node', path: REPO, label: 'Main', taskId: 'main', cpu: 0, memory: 0, count: 1 }],
  } as unknown as Live

  it('ends the process and everything under it', async () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const read = async () => ({ list: [proc(202, 201, 'vite'), proc(203, 202, 'esbuild'), proc(204, 1, 'other')] })
    expect(await killTree(202, 'vite', live, read)).toEqual({ ended: 2 })
    expect(kill.mock.calls.map(([pid]) => pid).sort()).toEqual([202, 203])
  })

  it('refuses a process the pane did not offer', async () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const read = async () => ({ list: [proc(201, 200, 'claude')] })
    expect(await killTree(201, 'claude', live, read)).toHaveProperty('error')
    expect(await killTree(999, 'vite', live, read)).toHaveProperty('error')
    expect(kill).not.toHaveBeenCalled()
  })

  it('refuses a pid the system has since given to something else', async () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const read = async () => ({ list: [proc(500, 1, 'Safari')] })
    expect(await killTree(500, 'node', live, read)).toEqual({ error: 'It has already exited.' })
    expect(kill).not.toHaveBeenCalled()
  })
})
