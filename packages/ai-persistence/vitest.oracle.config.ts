// Runs only the oracle files, for the gap check (oracle-gaps --config).
import base from './vite.config'

export default {
  ...base,
  test: { ...base.test, include: ['tests/**/*.oracle.test.ts'] },
}
