// What pr.ts and coverage.ts share, so that their test:coverage tasks have the same Nx task hash.

// Nx puts the args after `--` in the task hash. Keep them identical to pr.yml and coverage.yml,
// or a run does not get the cache that another job fills.
export const vitestArgs = [
  '--coverage.reporter=json-summary',
  '--coverage.include=src/**',
]

// The sorted names that `nx show projects --json` printed.
export function projectNames(stdout: string) {
  const names: unknown = JSON.parse(stdout)
  if (!Array.isArray(names)) {
    throw new Error(`nx show projects did not print a JSON array: ${stdout}`)
  }
  return names.map(String).sort()
}
