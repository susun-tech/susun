import { resolve } from 'path'
import { defineConfig } from 'vitest/config'

// The tests that use real database servers (named by the SUSUN_TEST_ variables) share one database
// on each, where they make and drop tables: run side by side, one's catalog query can meet a table
// another is dropping. They run one file at a time, after the rest.
const SERVERS = [
  'src/**/*.conformance.test.ts',
  'src/main/db/ssh.test.ts',
  'src/main/db/tls.test.ts'
]

export default defineConfig({
  resolve: {
    alias: { '@shared': resolve('src/shared'), '@renderer': resolve('src/renderer/src') }
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts'],
          exclude: SERVERS,
          sequence: { groupOrder: 0 }
        }
      },
      {
        extends: true,
        test: {
          name: 'servers',
          include: SERVERS,
          fileParallelism: false,
          sequence: { groupOrder: 1 }
        }
      }
    ]
  }
})
