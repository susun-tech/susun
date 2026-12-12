import { createHash } from 'crypto'
import { readFile } from 'fs/promises'
import { Duplex } from 'stream'
import { homedir } from 'os'
import { Client, utils, type ClientChannel, type ConnectConfig } from 'ssh2'
import type { SshConfig } from '@shared/types'

// SSH tunnels: a server connection reached through an SSH server, as a bank's databases usually
// are. A tunnel is one SSH connection, over which each of the database clients' connections is a
// channel to the database's host and port, as `ssh -L` would carry it. The clients' sockets are
// those channels (`Route`), while TLS still names the database's own host. Nothing listens on
// this machine, so no other program (or user, on a shared machine) can use the tunnel.

// The database's host and port, as the SSH server reaches them.
export interface Target {
  host: string
  port: number
}

// Asks whether to trust an SSH server's host key, seen for the first time or changed since it was
// trusted: true to go on. `known` is the fingerprint trusted before, if any.
export type HostCheck = (
  host: string,
  port: number,
  fingerprint: string,
  known?: string
) => Promise<boolean>

// The trusted host keys: the fingerprint each SSH server (by host and port) was trusted with.
export interface HostKeys {
  get(host: string, port: number): string | undefined
  set(host: string, port: number, fingerprint: string): void
}

let hostKeys: HostKeys | undefined
let askHost: HostCheck = async () => false

// Set once at startup (index.ts): where trusted keys are kept, and how the user is asked.
export function setHostKeyCheck(keys: HostKeys, ask: HostCheck): void {
  hostKeys = keys
  askHost = ask
}

// A key's fingerprint as OpenSSH prints it: `SHA256:` and the base64 of its hash, unpadded.
export function fingerprint(key: Buffer): string {
  return `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`
}

// How long an SSH server has to answer, and how often a quiet connection is checked.
const READY_TIMEOUT_MS = 20_000
const KEEPALIVE_MS = 15_000

function expandHome(path: string): string {
  return path === '~' || path.startsWith('~/') ? homedir() + path.slice(1) : path
}

// The ssh2 options for a config: its login, and a check of the server's key against the one
// trusted before. A server seen for the first time, or with a changed key, is asked about.
async function connectConfig(ssh: SshConfig): Promise<ConnectConfig> {
  const options: ConnectConfig = {
    host: ssh.host,
    port: ssh.port,
    username: ssh.user,
    readyTimeout: READY_TIMEOUT_MS,
    keepaliveInterval: KEEPALIVE_MS,
    hostVerifier: (key: Buffer, verified: (ok: boolean) => void) => {
      const seen = fingerprint(key)
      const known = hostKeys?.get(ssh.host, ssh.port)
      if (known === seen) return verified(true)
      askHost(ssh.host, ssh.port, seen, known).then(
        (trusted) => {
          if (trusted) hostKeys?.set(ssh.host, ssh.port, seen)
          verified(trusted)
        },
        () => verified(false)
      )
    }
  }
  switch (ssh.auth) {
    case 'password':
      options.password = ssh.password ?? ''
      break
    case 'key': {
      const path = expandHome(ssh.keyFile ?? '')
      if (!path) throw new Error('Choose the private key file for the SSH login.')
      const key = await readFile(path).catch((err: Error) => {
        throw new Error(`Couldn’t read the SSH key file: ${err.message}`)
      })
      if (key.toString('utf8').includes('PuTTY-User-Key-File')) {
        throw new Error(
          'The SSH key is a PuTTY key (.ppk). Export it in OpenSSH format (PuTTYgen: Conversions, Export OpenSSH key) and choose that file.'
        )
      }
      const parsed = utils.parseKey(key, ssh.passphrase || undefined)
      if (parsed instanceof Error) {
        throw new Error(
          /encrypted|passphrase/i.test(parsed.message)
            ? ssh.passphrase
              ? 'The SSH key’s passphrase is wrong.'
              : 'The SSH key is protected by a passphrase: enter it.'
            : `The SSH key file can’t be read as a private key: ${parsed.message}`
        )
      }
      options.privateKey = key
      if (ssh.passphrase) options.passphrase = ssh.passphrase
      break
    }
    case 'agent': {
      const agent = process.platform === 'win32' ? 'pageant' : process.env.SSH_AUTH_SOCK
      if (!agent) {
        throw new Error(
          'No SSH agent is running (SSH_AUTH_SOCK isn’t set). Choose a key file instead.'
        )
      }
      options.agent = agent
      break
    }
  }
  return options
}

// What an SSH failure means, in plain words, before the library's own message.
function sshError(ssh: SshConfig, err: Error & { level?: string; code?: string }): Error {
  const where = `${ssh.host}:${ssh.port}`
  const plain =
    err.level === 'client-authentication'
      ? `The SSH server ${where} refused the login as “${ssh.user}”.`
      : err.message === 'Host denied (verification failed)'
        ? `The SSH server ${where}’s host key wasn’t trusted, so Susun didn’t connect.`
        : err.level === 'client-timeout'
          ? `The SSH server ${where} didn’t answer in time.`
          : `Couldn’t connect to the SSH server ${where}.`
  return new Error(`${plain}\n\n${err.message}`)
}

// A database connection's socket over an SSH channel, opened when the driver connects it. It is
// a stream like a TCP socket's, with the few socket methods the drivers call, so TLS can run over
// it. No port is opened on this machine: only the client that made it can use the channel.
export class TunnelSocket extends Duplex {
  private channel?: ClientChannel
  private waiting: { chunk: Buffer; callback: (err?: Error | null) => void }[] = []

  constructor(private readonly open: () => Promise<ClientChannel>) {
    super()
  }

  // The port and host are the database's, which the channel already goes to.
  connect(): this {
    this.open().then(
      (channel) => {
        if (this.destroyed) {
          channel.close()
          return
        }
        this.channel = channel
        channel.on('data', (data: Buffer) => {
          if (!this.push(data)) channel.pause()
        })
        channel.on('end', () => this.push(null))
        channel.on('close', () => this.destroy())
        channel.on('error', (err: Error) => this.destroy(err))
        for (const { chunk, callback } of this.waiting) channel.write(chunk, callback)
        this.waiting = []
        this.emit('connect')
      },
      (err: Error) => this.destroy(err)
    )
    return this
  }

  override _read(): void {
    this.channel?.resume()
  }

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (err?: Error | null) => void
  ): void {
    if (this.channel) this.channel.write(chunk, callback)
    else this.waiting.push({ chunk, callback })
  }

  override _final(callback: (err?: Error | null) => void): void {
    this.channel?.end()
    callback()
  }

  override _destroy(err: Error | null, callback: (err?: Error | null) => void): void {
    this.channel?.close()
    for (const { callback: waiting } of this.waiting) waiting(err ?? new Error('Socket closed'))
    this.waiting = []
    callback(err)
  }

  setNoDelay(): this {
    return this
  }

  setKeepAlive(): this {
    return this
  }

  setTimeout(): this {
    return this
  }

  ref(): this {
    return this
  }

  unref(): this {
    return this
  }
}

// How a client reaches the database through a tunnel: a new socket for each connection it makes.
export interface Route {
  socket(): TunnelSocket
}

class Tunnel {
  private refs = 0
  private client = new Client()
  private closed = false
  readonly ready: Promise<void>

  constructor(
    private readonly ssh: SshConfig,
    private readonly target: Target,
    private readonly onClose: () => void
  ) {
    this.ready = this.open()
    // An unhandled 'error' event would crash the main process.
    this.client.on('error', () => this.close())
    this.client.on('close', () => this.close())
  }

  private async open(): Promise<void> {
    const options = await connectConfig(this.ssh)
    await new Promise<void>((resolve, reject) => {
      this.client.once('ready', resolve)
      this.client.once('error', (err) => reject(sshError(this.ssh, err)))
      this.client.connect(options)
    })
  }

  // A channel to the target, as `ssh -L` opens one for each connection.
  channel(): Promise<ClientChannel> {
    if (this.closed) return Promise.reject(new Error('The SSH connection is closed'))
    return new Promise((resolve, reject) =>
      this.client.forwardOut('127.0.0.1', 0, this.target.host, this.target.port, (err, channel) =>
        err
          ? reject(
              new Error(
                `The SSH server couldn’t reach ${this.target.host}:${this.target.port}: ${err.message}`
              )
            )
          : resolve(channel)
      )
    )
  }

  hold(): void {
    this.refs++
  }

  release(): void {
    if (--this.refs <= 0) this.close()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.onClose()
    this.client.end()
  }
}

const tunnels = new Map<string, Tunnel>()

// A route to `target` through the SSH server, and a function to call when the client is done
// with it. Clients going through the same SSH login to the same place share one SSH connection,
// which closes when the last lets go (or the server drops it: their channels close, so each client
// sees its connection lost, and the next to connect opens a new one).
export async function openTunnel(
  ssh: SshConfig,
  target: Target
): Promise<{ route: Route; release: () => void }> {
  const key = JSON.stringify([ssh, target])
  let tunnel = tunnels.get(key)
  if (!tunnel) {
    const created: Tunnel = new Tunnel(ssh, target, () => {
      if (tunnels.get(key) === created) tunnels.delete(key)
    })
    tunnel = created
    tunnels.set(key, created)
  }
  tunnel.hold()
  try {
    await tunnel.ready
    const open = tunnel
    let released = false
    return {
      route: { socket: () => new TunnelSocket(() => open.channel()) },
      release: () => {
        if (released) return
        released = true
        tunnel.release()
      }
    }
  } catch (err) {
    tunnel.close()
    throw err
  }
}
