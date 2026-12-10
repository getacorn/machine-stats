// Load the built node half the way acorn's sandbox loads it, and ask it for a rail.
//
// The host runs a loaded plugin in a worker that refuses a list of Node builtins, and a bundle that
// reaches for one of them fails to import. Nothing in the vitest suite sees that: the tests run the
// TypeScript sources in a plain Node process, where every builtin is there for the asking. So the
// failure was silent until the plugin was installed, and read as `could not import isolated node
// entrypoint`.
//
// systeminformation is what makes this a real risk. It is CommonJS, so the bundle carries whatever
// `require` calls it happens to contain, and it reaches for `net` at the top of a file it loads for
// Docker and never uses here.
//
// Deliberately not a vitest file, for the same reason the sibling plugin's verifier is not: what is
// under test is the built artefact, and a test that transformed the sources would be testing something
// the host never loads.

import { spawnSync } from 'node:child_process'

// Copied from acorn's `packages/node-core/src/server/plugins/nodePluginWorker.ts`. `child_process` is
// absent because this plugin's manifest asks for `exec` and the host grants it.
const denied = [
  'cluster', 'module', 'vm', 'inspector', 'repl', 'sqlite', 'worker_threads',
  'net', 'http', 'https', 'http2', 'tls', 'dgram', 'dns', 'quic',
]

const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
  const { registerHooks } = await import('node:module')
  const denied = new Set(${JSON.stringify(denied)})
  const refuse = (id) => { throw new Error(\`acorn: may not load builtin '\${id}'\`) }
  // Both doors the host closes: the resolver hook for an \`import\`, and \`getBuiltinModule\` for the
  // \`require\` the bundle's CommonJS dependencies make.
  registerHooks({ resolve(specifier, context, next) {
    if (denied.has(specifier.replace(/^node:/, ''))) refuse(specifier)
    return next(specifier, context)
  } })
  const real = process.getBuiltinModule.bind(process)
  process.getBuiltinModule = (id) => denied.has(id.replace(/^node:/, '')) ? refuse(id) : real(id)
  const plugin = await import('./dist/node.js')
  const response = await plugin.handle(new Request('http://plugin/rail'))
  const body = await response.json()
  console.log('STATUS:' + response.status + ' ROWS:' + body.items.length)
`], { encoding: 'utf8' })

const match = /STATUS:(\d+) ROWS:(\d+)/.exec(result.stdout)
if (!match || match[1] !== '200' || match[2] === '0') {
  console.log('FAIL sandbox: the bundle did not load and answer /rail')
  console.log(result.stderr.trim() || result.stdout.trim())
  process.exit(1)
}
console.log(`ok   sandbox: the bundle imports under the host's deny list and answers /rail with ${match[2]} rows`)

// The deny list is half the sandbox. The other half is Node's permission model: the host's worker may
// read only the plugin's own folder, and a file read anywhere else throws. That crashed this plugin a
// second after boot, from inside a library callback nothing could catch, so the second check starts the
// sampler under the same flags and lets it run long enough to take a few samples.
const sampled = spawnSync(process.execPath, [
  '--permission', `--allow-fs-read=${process.cwd()}`, '--allow-child-process',
  '--input-type=module', '-e', `
  const plugin = await import('./dist/node.js')
  plugin.default.init({ routes: { fetch() {} }, events: { send() {} } })
  await new Promise((resolve) => setTimeout(resolve, 3000))
  const body = await (await plugin.handle(new Request('http://plugin/snapshot'))).json()
  console.log('PROCESSES:' + (body.processes?.length ?? 0))
  process.exit(0)
`], { encoding: 'utf8', timeout: 20_000 })

const processes = /PROCESSES:(\d+)/.exec(sampled.stdout)
if (!processes || processes[1] === '0') {
  console.log('FAIL permissions: the sampler did not survive three seconds under the host\'s file sandbox')
  console.log(sampled.stderr.trim() || sampled.stdout.trim())
  process.exit(1)
}
console.log(`ok   permissions: the sampler runs under the host's file sandbox and reports ${processes[1]} process rows`)
