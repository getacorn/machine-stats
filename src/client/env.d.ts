// A stylesheet imported as a string. `?inline` rather than a plain CSS import because a plugin origin
// serves exactly one file of ours: a separate `.css` emitted beside `client.js` would 404, so uPlot's
// stylesheet has to travel inside the bundle and be injected at boot.
declare module '*?inline' {
  const content: string
  export default content
}
