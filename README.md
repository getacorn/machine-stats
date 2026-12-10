# Machine stats

CPU, memory, network, GPU, and battery for the machine an acorn node runs on, plus a table of the applications
using them and how much of the load each Acorn task is responsible for. A **Machine** item in the left rail lists the metrics with their current values; selecting
one opens the pane.

Live by push. The node half broadcasts on this plugin's own channel about once a second, so the charts
move without the frame polling for them.

Built for Acorn plugin API 5 on the `acorn-1` baseline.

## Install

Settings → Plugins → **Local folder** → **Choose…** → this directory. The node starts it without a
restart. The directory is symlinked rather than copied, so to run a rebuild, turn the plugin's
**Enabled** switch off and on, or turn on **Development mode** on its **Permissions** tab to reload on
every build.

```sh
pnpm install
pnpm build      # dist/node.js and dist/client.js, which the manifest points at
pnpm check      # types, tests, then a build
```

Put the plugin in development mode from the same settings page while you are working on it. Otherwise
every rebuild of `dist/client.js` produces new bytes, and new bytes mean a fresh trust prompt.

## What it shows

- **CPU.** Total, with user and system split out, over three minutes. Load averages. One bar per
  logical core, which on a machine with a performance and efficiency split is where you can see the
  work moving between them.
- **Memory.** Used against total, over three minutes, plus swap. "Used" means the total less what is
  available for a new process to claim — `total - free` reports a healthy machine at 99%, because an
  operating system fills spare memory with cache on purpose.
- **Disk.** Read and write rates across every disk, with the window's peaks, and a bar per volume
  showing how full it is. One row per container rather than per volume: macOS mounts nine filesystems
  for one SSD, and every APFS volume reports the container's free space against its own used, so the
  system volume claims 13% full while the data volume beside it claims 92%. Neither is what anyone
  means, so `size - available` is what it shows.
- **Network.** Upload and download rates on the default interface, with the window's peaks, and the
  machine's own address.
- **GPU.** Utilization and in-use memory. macOS only; see below.
- **Battery.** Charge, what the machine is doing with it, health, and cycle count. Laptops only, and no
  chart: the pane holds three minutes of history, and a battery does not move far enough in three
  minutes to be worth drawing. "Plugged in, not charging" gets said in those words because it is a real
  state, not a fault — it is what macOS does when it is holding the charge back on purpose.
- **Processes.** Grouped by name, so one row is every process an application is running: `node ×45` at
  72% is the row you want, not forty-five rows at 1.6% each. Sort by CPU, memory, energy, or name.
- **Energy.** The column and its sort tab, on macOS only. This is the number Activity Monitor shows as
  Energy Impact: a weighted blend of CPU, idle wake-ups, GPU, and disk, which answers "what is draining
  my battery" better than CPU does. A video call with modest CPU and constant wake-ups outranks a
  compiler that is merely busy. See below for what it costs.
- **Tasks.** CPU, memory, and process count for each Acorn task, with **Open** to go to the task. Expand
  a task to see its heaviest processes, and kill one after a **Yes, kill** confirmation. Below them,
  **Orphaned** lists dev tools still running after the terminal or agent that started them exited, such
  as a `vite` server in an archived task's worktree. macOS and Linux only; see below.

The table is the top twenty by CPU, by memory, and by energy, merged — about thirty-five rows out of
eight hundred. Both rankings, because the busiest and the largest are different sets. There is no way to
reach the eight-hundredth process by name; the node has the data and it simply is not worth pushing
every second.

## Where the numbers come from

[`systeminformation`](https://github.com/sebhildebrandt/systeminformation) for everything except the
GPU: one dependency, no native code, and it reports the same shapes on macOS, Linux, and Windows.

This plugin used to read the machine with `top`, `iostat`, `vm_stat`, `netstat`, and `nettop`, and the
switch was not close:

| Reading | Spawning it | `systeminformation` |
| --- | --- | --- |
| CPU | `iostat`, 1000ms, no per-core figures | 1ms, and every core |
| Processes | `top -l 2`, 1800ms and 790ms of CPU, ten rows | 104ms, all 831 with pid, parent, and user |
| Memory | `vm_stat` plus `sysctl` | 37ms, including `available` |
| Network | `netstat`, differenced by hand | 20ms, rates already computed |
| Disk | not read at all | 21ms for byte rates, 523ms for capacity |

It also deleted six of the seven parsers in this package, which were its riskiest code: a regex over
another program's output is a promise nobody made.

There are three exceptions. GPU utilization is the first: no cross-platform library reports it on Apple
silicon. `ioreg` has it, needs no root, and costs 19 milliseconds, so `src/node/gpu.ts` keeps that
detour. Everywhere else the GPU card hides itself, which is honest: a card reading 0% is a lie about a
number nobody measured.

Per-process energy is the second, and it is the more awkward one. `powermetrics` needs root. `top` has
it as the `power` stat and needs no root, but `top` is what this plugin dropped in the first place: it
costs 0.8 seconds of CPU to start. The measured way out is that starting is nearly all of that cost, and
a second sample adds only 0.1. So `src/node/energy.ts` starts one `top` when a pane opens, leaves it streaming at
`-s 5`, and parses frames as they arrive. That works out to about 0.1 seconds every five, against the
0.15 the main loop already spends every one.

Two consequences worth knowing. `power` is a rate, so the first frame reads zero for everything and gets
dropped, which puts real numbers about ten seconds after boot. And if that `top` ever dies, the column
empties rather than freezing, because a stale energy figure beside a live CPU one looks current and is
not.

The process list is the third. On macOS and Linux, `src/node/processes.ts` runs `ps` itself instead of
calling the library's `processes()`. That function checks whether paths from its own `ps` output exist
on disk, and acorn's plugin worker may read only this plugin's folder. The check threw inside a
child-process callback, where nothing could catch it, and took the worker down a second after boot.
Windows still uses the library, which reads processes another way there. `pnpm verify` runs the sampler
under the same file sandbox so a library call that reads outside the folder fails the build.

**Not here, on any platform: temperature and clock speed.** Both need `powermetrics`, which needs root,
and a plugin that asked for a sudo password to draw a thermometer would be a bad trade.

## How processes are traced to tasks

The idea comes from [claude-load](https://github.com/Gerrux/claude-load), which splits a machine's load by
Claude session. Here the split is by task, in `src/node/tasks.ts`:

- **Agents.** The plugin runs in a worker thread inside the node, so `process.pid` is the node's own pid
  and every agent Acorn starts is one of its children. `lsof` reads each child's working folder, and the
  task whose folder holds it gets the child's whole process tree.
- **Terminals.** Acorn runs terminals inside `tmux`, whose server detaches from the node.
  `tmux list-panes` gives each of Acorn's panes (sessions named `acorn-…`) with its shell and current
  folder.
- **Orphans.** claude-load's rules: a dev-named process whose parent is gone, with at least one
  non-shell dev tool in its tree. claude-load drops trees under 150 MB and 0.3% of the machine's CPU.
  This plugin keeps light ones inside a task's folder or an Acorn worktree, because macOS compresses an
  idle process's memory and a forgotten dev server can weigh 12 MB.

The deepest folder wins, since a project's root task holds every worktree inside the checkout. A
folder inside an `.acorn/worktrees/…` folder that no active task owns belongs to an archived task, not to
the root task around it. Whatever matches no task goes to an **Acorn** row with the node itself.

Kill is limited on purpose. An agent's wrapper and CLI, and a terminal's shell, can't be killed from
here, since that breaks the task's own session. Nothing in the **Acorn** row can be killed either. The
node half checks the pid against the list the pane was shown. It also checks a fresh `ps` for the same
name, then sends `SIGTERM` to the process and everything under it.

This needs the `tasks` and `projects:read` grants for the task list and each project's checkout, and
the `core.tasks:read` scope for **Open**. Windows has no cheap way to read another process's working
folder, so the card is hidden there.

## What it costs

One sample a second while a pane is open, and one every ten seconds the rest of the time, from the
moment the node boots until it shuts down. A sample starts about six processes, costs about 180
milliseconds of mostly-waiting, and pushes about 4 kB. It keeps running with nobody watching, because
"what was this machine doing ten minutes ago" is the question a monitor exists to answer and a loop that
starts when the pane opens cannot answer it. It runs slower then, because on a Mac that is short of
memory each process start holds up the rest of the node.

An open pane calls `/watch` every five seconds, and each call keeps the fast pace for fifteen. The
long-lived `top` behind the energy column runs only while a pane is watching, so the column fills in
about ten seconds after the pane opens.

The buffer holds 180 samples and drops the oldest, so the cost is flat no matter how long the node runs.
That is three minutes at the fast pace and half an hour at the slow one. It is kept in memory and nowhere
else: persisting it would mean a schema and a growing file, to redraw a chart nobody was watching.

One reader is on a slower lane. Enumerating filesystems costs half a second against about twenty
milliseconds for everything else put together, and a volume's capacity changes over hours, so it is read
every ten seconds. Disk *throughput* is not: that is a rate and it costs nothing. The task list rides
the same lane.

Tracing tasks adds one `tmux` call a second, about 13 milliseconds. `lsof` runs only for a process it
has not seen before, and the answer is kept while that pid lives under the same name.

## Layout

```
src/
  wire.ts             the shapes both halves agree on
  node/index.ts       the plugin entry: three routes and the push
  node/sampler.ts     the loop, the ring buffer, and the demand gate
  node/processes.ts   grouping by name and the top-N cut
  node/disk.ts        which volumes are worth showing, and how full they really are
  node/gpu.ts         one of the two platform-specific readers
  node/battery.ts     charge and health, minus the platform's "unknown" sentinels
  node/energy.ts      the other one: a long-lived `top`, parsed as it streams
  node/tasks.ts       which task owns which process, the orphans, and the kill
  client/index.tsx    the entry: inject the stylesheet, connect, render
  client/App.tsx      the pane itself, exported so a test can render it
  client/Tasks.tsx    the Tasks card and its kill confirmation
  client/Chart.tsx    uPlot, wrapped so Solid owns the element and uPlot owns the canvas
  client/bridge.ts    the frame bridge, until acorn-plugin-sdk is published
  client/format.ts    every number's display form, in one place
```

Two build rules, both from acorn's own loaded plugins:

- **Everything is inlined except Node builtins.** An installed plugin is a bare directory with no
  `node_modules` beside it, so a bare specifier that survives the build resolves on the machine that
  wrote it and fails on every machine that installs it. `ssr.noExternal` is the switch, because an SSR
  build externalises dependencies by default.
- **One file per half.** A plugin origin serves exactly one script, so there is nothing for a second
  chunk to be fetched from. It also means a reload covers the whole node half: the host re-imports the
  entry, and a relative import inside it would come back from Node's cache.

`client/bridge.ts` is the part to delete later. It is the frame handshake written out by hand because
`acorn-plugin-sdk` is not on npm yet; when it is, the import changes and the file goes.

## Tests

```sh
pnpm test     # or pnpm check, which is types, tests, a build, then pnpm verify
```

Two kinds of check.

Most are plain functions over plain data: the `ioreg` parser, the process grouping, the volume
selection, the task split, and the number formatting. Two of those exist because the bug happened:

- **`memRss` is in kilobytes.** Every process read as a thousandth of its real size, and a browser
  reporting 4 MB is plausible enough that nobody checks.
- **A share of something is always a fraction, never a percentage.** A chart handed `30` instead of
  `0.3` draws at a hundred times its proper height.

The rest render the real pane in a DOM and drive a fake push through it. That is the check this
plugin most needed: the first version shipped with a perfect layout and a dash where every live number
should have been, because the node half pushed `{ channel, live }` and core delivers a frame to a
plugin's frames as everything *beside* `channel` — so the frame received `{ live: … }` and read one
level too high. Nothing about the layout was wrong, which is exactly why looking at it did not help.

`wire.ts` is shared by both halves now, and `App.tsx` is separate from the entry so it can be mounted
without a MessagePort. Being able to render at all is a consequence of this package owning its own vite
config: acorn's own suites run in bare Node with no Solid transform and cannot do it.

`pnpm verify` is one more check, and it runs against the built file rather than the sources.
`scripts/verify-bundle.mjs` imports `dist/node.js` in a Node process that refuses the same builtins
acorn's plugin sandbox refuses, then asks it for a rail. That check exists because the sources pass
every test in a plain Node process, where every builtin is there for the asking, and the bundle still
failed to import once installed: systeminformation is CommonJS, so the build reached for
`node:module` to answer its `require` calls, and the sandbox refuses that module. See the comment in
`vite.node.config.mts` for what the build does instead.

## Requirements

An acorn node speaking plugin API version 2 on the `acorn-1` baseline. macOS, Linux, and Windows for everything except the GPU
card. Live updates need a host with the plugin channel; without one the pane falls back to polling every
two seconds and carries on, since that is a version difference rather than anything a reader can act on.

## Not published yet

`private: true`, and `files` is already set for the day that changes.
