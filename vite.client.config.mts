import { defineConfig } from 'vite'
import solid from 'vite-plugin-solid'

// The frame, as one browser file.
//
// A plugin origin serves exactly four paths and `/client.js` is the only one that is ours, so there is
// nothing for a second chunk to be fetched from — hence `inlineDynamicImports`. `ssr: false` is stated
// rather than assumed: this is a browser bundle and must never inherit SSR externalisation.
//
// The frame owns its realm, so its Solid graph is its own and independent of the shell's. That is the
// arrangement acorn's own loaded plugins use (`apps/node/scripts/build-plugin.mjs`).
export default defineConfig({
  plugins: [solid()],
  build: {
    ssr: false,
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: false,
    minify: false,
    reportCompressedSize: false,
    cssCodeSplit: false,
    rollupOptions: {
      input: 'src/client/index.tsx',
      output: { format: 'es', entryFileNames: 'client.js', codeSplitting: false },
    },
  },
})
