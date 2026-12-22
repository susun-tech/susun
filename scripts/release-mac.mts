// The Mac half of a release, on the user's Mac: GitHub builds the others (release.yml).
// `build` makes the installers, signed and notarized, and checks them; `upload` checks them again
// and adds them to the tag's draft release. It never publishes.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const REPO = 'susun-tech/susun'
const PROFILE = 'susun-notary'
const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }
const tag = `v${version}`
const images = ['arm64', 'x64'].map((arch) => `dist/susun-${version}-${arch}.dmg`)
const zips = ['arm64', 'x64'].map((arch) => `dist/susun-${version}-${arch}.zip`)
const files = [
  ...images,
  ...zips,
  ...zips.map((zip) => `${zip}.blockmap`),
  // What the app's updater reads to find a new version on a Mac.
  'dist/latest-mac.yml'
]

function run(command: string, args: string[], env: Record<string, string> = {}): void {
  execFileSync(command, args, { stdio: 'inherit', env: { ...process.env, ...env } })
}

function read(command: string, args: string[]): string {
  return execFileSync(command, args, { encoding: 'utf8' }).trim()
}

function stop(message: string): never {
  console.error(message)
  process.exit(1)
}

function check(): void {
  const missing = files.filter((file) => !existsSync(file))
  if (missing.length) stop(`Not built: ${missing.join(', ')}. Run pnpm release:mac first.`)
  for (const app of ['dist/mac-arm64/Susun.app', 'dist/mac/Susun.app']) {
    run('codesign', ['--verify', '--deep', '--strict', app])
    run('spctl', ['--assess', '--type', 'execute', '-v', app])
    run('xcrun', ['stapler', 'validate', app])
  }
  for (const image of images) {
    run('spctl', [
      '--assess',
      '--type',
      'open',
      '--context',
      'context:primary-signature',
      '-v',
      image
    ])
    run('xcrun', ['stapler', 'validate', image])
  }
}

function build(): void {
  // Leftovers of another build must not pass for this one's.
  rmSync('dist', { recursive: true, force: true })
  run('pnpm', ['build:mac'], { APPLE_KEYCHAIN_PROFILE: PROFILE })
  check()
  console.log(`Susun ${version} for Mac is built, signed and notarized.`)
}

function upload(): void {
  if (read('git', ['status', '--porcelain'])) stop('There are uncommitted changes.')
  if (!read('git', ['tag', '--points-at', 'HEAD']).split('\n').includes(tag)) {
    stop(`This checkout isn't at ${tag}, so it may not be what the others were built from.`)
  }
  const { isDraft } = JSON.parse(
    read('gh', ['release', 'view', tag, '--repo', REPO, '--json', 'isDraft'])
  ) as { isDraft: boolean }
  if (!isDraft) stop(`${tag} is already published.`)
  check()

  const scratch = mkdtempSync(join(tmpdir(), 'susun-release-'))
  const sums = join(scratch, 'SHA256SUMS.txt')
  run('gh', ['release', 'download', tag, '--repo', REPO, '-p', 'SHA256SUMS.txt', '-D', scratch])
  const names = files.map((file) => file.replace('dist/', ''))
  const others = readFileSync(sums, 'utf8')
    .split('\n')
    .filter((line) => line && !names.includes(line.slice(66)))
  const mine = files.map((file, i) => {
    const hash = createHash('sha256').update(readFileSync(file)).digest('hex')
    return `${hash}  ${names[i]}`
  })
  const all = [...others, ...mine].sort((a, b) => (a.slice(66) < b.slice(66) ? -1 : 1))
  writeFileSync(sums, `${all.join('\n')}\n`)

  run('gh', ['release', 'upload', tag, ...files, sums, '--repo', REPO, '--clobber'])
  rmSync(scratch, { recursive: true })
  // The workflow's title says the Mac files are missing.
  run('gh', ['release', 'edit', tag, '--repo', REPO, '--draft', '--title', `Susun ${version}`])
  console.log(`${tag} has its Mac files. Publish it from ${REPO}'s Releases page.`)
}

const step = process.argv[2]
if (step === 'build') build()
else if (step === 'upload') upload()
else stop('Say which: build or upload.')
