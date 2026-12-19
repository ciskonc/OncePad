// Test-only DOM polyfills. Loaded by vitest for every test file (see `setupFiles` in
// vitest.config.ts); every branch is guarded, so tests running in the default `node`
// environment are unaffected.
//
// Why this exists: jsdom 25 implements neither `Range.prototype.getClientRects` nor
// `Range.prototype.getBoundingClientRect`. CodeMirror 6 measures text ranges from an
// asynchronous timer (its DOM observer). When that callback runs after a test has already
// finished, the missing method throws an uncaught TypeError; vitest counts it as a run-level
// error and exits 1 even though every test passed. The number of such errors varied from run
// to run (0-8), which made `npm test` non-deterministic from the M1 close round onwards.
// Returning empty geometry keeps the measurement path alive without pretending to do layout.

if (typeof Range !== 'undefined') {
  const proto = Range.prototype as unknown as {
    getClientRects?: () => DOMRectList
    getBoundingClientRect?: () => DOMRect
  }

  if (typeof proto.getClientRects !== 'function') {
    const emptyRects = {
      length: 0,
      item: () => null,
      [Symbol.iterator]: function* emptyRectIterator() {
        // no rects to yield
      },
    } as unknown as DOMRectList
    proto.getClientRects = () => emptyRects
  }

  if (typeof proto.getBoundingClientRect !== 'function') {
    const emptyRect = {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: 0,
      right: 0,
      width: 0,
      height: 0,
      toJSON: () => ({}),
    } as unknown as DOMRect
    proto.getBoundingClientRect = () => emptyRect
  }
}
