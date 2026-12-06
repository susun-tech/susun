// Times the two type checkers, tsrs and TypeScript's own tsc, on both TypeScript projects, and
// prints a Markdown table of each one's median: `pnpm typecheck:times` (Node runs this TypeScript
// as it is). The release workflow puts the table on its run's summary page, so the runs show how
// the two compare from version to version. Both take well under a second here, which a workflow
// step's own duration, in whole seconds, can't show.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const RUNS = 10
const CHECKERS = ['tsrs', 'tsc']
const PROJECTS = ['tsconfig.node.json', 'tsconfig.web.json']

// Runs a checker from node_modules/.bin (a .cmd file on Windows, which needs a shell).
function run(checker: string, args: string[]): string {
  const windows = process.platform === 'win32'
  const file = join('node_modules', '.bin', windows ? `${checker}.cmd` : checker)
  return execFileSync(file, args, { encoding: 'utf8', shell: windows })
}

// The median time, in milliseconds, of checking a project. A type error fails the run.
function time(checker: string, project: string): number {
  const times: number[] = []
  for (let i = 0; i < RUNS; i++) {
    const start = performance.now()
    run(checker, ['--noEmit', '-p', project, '--composite', 'false'])
    times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  return Math.round((times[RUNS / 2 - 1] + times[RUNS / 2]) / 2)
}

const lines = [
  `Median of ${RUNS} runs, in milliseconds, on ${process.platform} ${process.arch}.`,
  '',
  `| Checker | Version | ${PROJECTS.join(' | ')} |`,
  `| --- | --- | ${PROJECTS.map(() => '---:').join(' | ')} |`
]
for (const checker of CHECKERS) {
  const version = run(checker, ['--version'])
    .trim()
    .replace(/^Version /, '')
  const times = PROJECTS.map((project) => time(checker, project))
  lines.push(`| ${checker} | ${version} | ${times.join(' | ')} |`)
}
console.log(lines.join('\n'))
