import { builtinModules } from 'node:module'
import { defineConfig } from 'vite'

// The node half, as one ESM file.
//
// Everything is inlined except Node's own builtins. That is not a preference: an installed plugin is a
// bare directory under the node's data root with no `node_modules` beside it, so a bare specifier that
// survives the build resolves on the machine that wrote it and fails on every machine that installs it.
// `ssr.noExternal` is the switch — an SSR build externalises dependencies by default, which is exactly
// backwards here.
//
// One file also means a reload covers the whole node half. The host stamps a generation onto the entry's
// URL and re-imports it, but a relative specifier inside that module comes back from Node's cache, so a
// bundle with chunks would need a full node restart for anything outside the entry.
// What a CommonJS dependency's `require` calls resolve to.
//
// systeminformation is CommonJS, so the bundle is full of `require('os')`. Rolldown's own answer is to
// import `createRequire` from `node:module` and build a real `require` out of it, and acorn's plugin
// sandbox refuses `node:module` outright: a bundle that has it can register its own resolver hook and
// undo the containment (acorn docs/security.md). The plugin would not load at all, which is what
// happened. `polyfillRequire: false` turns that import off and leaves the bare `require` calls for us
// to answer.
//
// `process.getBuiltinModule` is the answer, because the sandbox wraps it with the same deny list the
// resolver hook uses. So this shim does not restate which modules are allowed; it asks, and whatever
// the host refuses stays refused.
//
// The refusal comes back as a stub that throws when something touches it, rather than as a throw right
// here. systeminformation loads its Docker file eagerly and that file opens with `require('net')`,
// which the sandbox denies. Nothing in this plugin ever calls a Docker function, so throwing at the
// require would fail the whole plugin over a module it was never going to use.
const requireShim = `
const require = (id) => {
  try {
    return process.getBuiltinModule(id)
  } catch (refusal) {
    return new Proxy({}, { get() { throw refusal } })
  }
}
`

export default defineConfig({
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: true,
    target: 'node22',
    outDir: 'dist',
    emptyOutDir: false,
    minify: false,
    reportCompressedSize: false,
    rollupOptions: {
      input: 'src/node/index.ts',
      external: (id) => builtinModules.includes(id.replace(/^node:/, '')),
      output: { format: 'es', entryFileNames: 'node.js', codeSplitting: false, polyfillRequire: false, banner: requireShim },
    },
  },
})
