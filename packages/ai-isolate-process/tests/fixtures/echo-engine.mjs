// A minimal engine: it does not run the code. It reports what the executor handed it, and calls every tool once.
export function createEngine(options) {
  return {
    async createContext({ bindings, timeout, memoryLimit }) {
      return {
        async execute(code) {
          const results = {}
          for (const name of Object.keys(bindings)) {
            results[name] = await bindings[name].execute({
              from: 'echo-engine',
            })
          }
          return {
            success: true,
            value: {
              options,
              code,
              names: Object.keys(bindings),
              timeout,
              memoryLimit,
              results,
            },
            logs: [],
          }
        },
        async dispose() {},
      }
    },
  }
}
