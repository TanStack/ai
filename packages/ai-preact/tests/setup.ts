import { afterAll } from 'vitest'

// Preact flushes effects from a 35 ms fallback timer that calls
// `cancelAnimationFrame`. Unmounting does not clear it. Let it fire before
// Vitest removes the jsdom globals, or it throws an uncaught ReferenceError.
afterAll(() => new Promise((resolve) => setTimeout(resolve, 50)))
