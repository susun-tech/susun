import { readFileSync } from 'fs'
import { homedir } from 'os'
import { getCACertificates } from 'tls'
import type { SslMode, TlsFiles } from '@shared/types'

export interface TlsOptions {
  rejectUnauthorized: boolean
  ca?: string[]
  cert?: string
  key?: string
}

const FILE_NAMES: Record<keyof TlsFiles, string> = {
  ca: 'CA certificate',
  cert: 'client certificate',
  key: 'client key'
}

function readPem(files: TlsFiles | undefined, which: keyof TlsFiles): string | undefined {
  const path = files?.[which]?.trim()
  if (!path) return undefined
  const full = path === '~' || path.startsWith('~/') ? homedir() + path.slice(1) : path
  try {
    return readFileSync(full, 'utf8')
  } catch (err) {
    throw new Error(`Couldn’t read the ${FILE_NAMES[which]} file: ${(err as Error).message}`)
  }
}

// Node's TLS options for an SslMode, or undefined for a plain connection. `files` add a CA to
// trust besides the system's (checked only by 'verify') and a client certificate and key, for a
// server that asks for one.
export function tlsOptions(mode: SslMode, files?: TlsFiles): TlsOptions | undefined {
  if (mode === 'off') return undefined
  const cert = readPem(files, 'cert')
  const key = readPem(files, 'key')
  if (Boolean(cert) !== Boolean(key)) {
    throw new Error('A client certificate needs its key, and a key its certificate.')
  }
  const client = cert && key ? { cert, key } : {}
  if (mode === 'require') return { rejectUnauthorized: false, ...client }
  const ca = readPem(files, 'ca')
  return { rejectUnauthorized: true, ca: ca ? [...trustedCAs(), ca] : trustedCAs(), ...client }
}

const NODE_HINT = '; if the root CA is installed locally, try running Node.js with --use-system-ca'

// Node ends certificate errors with a hint to run it with --use-system-ca, which doesn't apply
// here: 'verify' already trusts the system store. Call on errors from connecting.
export function withoutNodeHint(err: unknown): unknown {
  if (err instanceof Error) err.message = err.message.replace(NODE_HINT, '')
  return err
}

let cas: string[] | undefined

// Node on its own trusts only its bundled Mozilla CA list (plus NODE_EXTRA_CA_CERTS). Adding the
// OS store lets a CA the user installed, such as Amazon RDS's or a company's, verify too. A `ca`
// option replaces Node's list rather than adding to it, so both are passed.
function trustedCAs(): string[] {
  cas ??= [...new Set([...getCACertificates('default'), ...getCACertificates('system')])]
  return cas
}
