import { defineConfig } from 'vitest/config'
import solid from 'vite-plugin-solid'

// Two kinds of test in one project. The node-half tests are plain functions over plain data; the frame
// test renders the real Solid components in a DOM.
//
// That second kind is only possible because this package owns its own build config. acorn's own suites
// cannot render a component — they run in bare Node with no Solid transform — which is exactly how the
// last version of this frame shipped with every live number stuck on a dash. The bug was one field
// deep in the push payload, and a render test with a fake push would have caught it in a second.
export default defineConfig({
  plugins: [solid()],
  resolve: { conditions: ['development', 'browser'] },
  test: { environment: 'happy-dom' },
})
