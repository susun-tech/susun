import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { connect, createServer, Server as NetServer } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { Server, utils, type Connection } from 'ssh2'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { SshConfig } from '@shared/types'
import { MssqlClient } from './mssql'
import { MysqlClient } from './mysql'
import { PostgresClient } from './postgres'
import {
  fingerprint,
  openTunnel,
  setHostKeyCheck,
  type HostCheck,
  type Route,
  type Target
} from './ssh'
import { TunneledClient } from './tunneled'

// The tunnel against a stand-in SSH server on this machine (ssh2's own server), forwarding to an
// echo server. No real SSH server is involved.

// ssh2's generator drops a leading zero byte from an ed25519 public key, about 1 key in 256, and
// neither ssh2 nor OpenSSH can read what that leaves: such a pair is made again.
function keyPair(passphrase?: string): { private: string; public: string } {
  for (;;) {
    const pair = passphrase
      ? utils.generateKeyPairSync('ed25519', { passphrase, cipher: 'aes256-cbc', rounds: 16 })
      : utils.generateKeyPairSync('ed25519')
    const readable = [utils.parseKey(pair.private, passphrase), utils.parseKey(pair.public)]
    if (!readable.some((key) => key instanceof Error)) return pair
  }
}

const HOST_KEY = keyPair()
const OTHER_HOST_KEY = keyPair()
const USER_KEY = keyPair('secret')

let echo: NetServer
let target: Target
let dir: string

// The SSH server: password `pw` or the user's key logs in as `me`, and forwards anywhere.
function sshServer(hostKey: string): {
  server: Server
  port: () => number
  connections: Connection[]
} {
  const connections: Connection[] = []
  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    connections.push(client)
    client.on('error', () => {})
    client.on('authentication', (ctx) => {
      if (ctx.username !== 'me') return ctx.reject()
      if (ctx.method === 'password' && ctx.password === 'pw') return ctx.accept()
      if (ctx.method === 'publickey') {
        const allowed = utils.parseKey(USER_KEY.public)
        if (!(allowed instanceof Error) && ctx.key.data.equals(allowed.getPublicSSH())) {
          return ctx.accept()
        }
      }
      ctx.reject(['password', 'publickey'])
    })
    client.on('ready', () => {
      client.on('tcpip', (accept, _reject, info) => {
        const channel = accept()
        const socket = connect(info.destPort, info.destIP)
        socket.on('error', () => channel.close())
        channel.pipe(socket).pipe(channel)
      })
    })
  })
  return {
    server,
    connections,
    port: () => (server.address() as { port: number }).port
  }
}

// The servers listening in this process.
function getActiveHandles(): number {
  const handles = (process as unknown as { _getActiveHandles: () => unknown[] })._getActiveHandles()
  return handles.filter((h) => h instanceof NetServer || h instanceof Server).length
}

async function listen(server: Server | NetServer): Promise<void> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
}

// Sends `text` through one of the route's sockets and resolves to what comes back. It is written
// before the channel opens, as a driver does.
function roundTrip(route: Route, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = route.socket().connect()
    socket.write(text)
    socket.on('data', (data: Buffer) => {
      resolve(data.toString())
      socket.end()
    })
    socket.on('error', reject)
  })
}

const known = new Map<string, string>()
let asked: { fingerprint: string; known?: string }[] = []
let answer = true
const ask: HostCheck = async (_host, _port, seen, before) => {
  asked.push({ fingerprint: seen, known: before })
  return answer
}

beforeAll(async () => {
  echo = createServer((socket) => socket.pipe(socket))
  await listen(echo)
  target = { host: '127.0.0.1', port: (echo.address() as { port: number }).port }
  dir = mkdtempSync(join(tmpdir(), 'susun-ssh-'))
  setHostKeyCheck(
    {
      get: (host, port) => known.get(`${host}:${port}`),
      set: (host, port, value) => known.set(`${host}:${port}`, value)
    },
    ask
  )
})
afterAll(() => {
  echo.close()
  rmSync(dir, { recursive: true, force: true })
})
afterEach(() => {
  known.clear()
  asked = []
  answer = true
})

describe('openTunnel', () => {
  it('carries connections to the target, asking once to trust the host key', async () => {
    const ssh = sshServer(HOST_KEY.private)
    await listen(ssh.server)
    const config: SshConfig = {
      host: '127.0.0.1',
      port: ssh.port(),
      user: 'me',
      auth: 'password',
      password: 'pw'
    }
    const first = await openTunnel(config, target)
    expect(await roundTrip(first.route, 'hello')).toBe('hello')
    const parsed = utils.parseKey(HOST_KEY.public)
    if (parsed instanceof Error) throw parsed
    expect(asked).toEqual([{ fingerprint: fingerprint(parsed.getPublicSSH()), known: undefined }])
    first.release()
    // Trusted now: the next connection isn't asked about.
    const second = await openTunnel(config, target)
    expect(await roundTrip(second.route, 'again')).toBe('again')
    expect(asked).toHaveLength(1)
    second.release()
    ssh.server.close()
  })

  it('shares one SSH connection between clients, closing it after the last', async () => {
    const ssh = sshServer(HOST_KEY.private)
    await listen(ssh.server)
    const config: SshConfig = {
      host: '127.0.0.1',
      port: ssh.port(),
      user: 'me',
      auth: 'password',
      password: 'pw'
    }
    const [a, b] = await Promise.all([openTunnel(config, target), openTunnel(config, target)])
    expect(await roundTrip(a.route, 'one')).toBe('one')
    expect(ssh.connections).toHaveLength(1)
    a.release()
    expect(await roundTrip(b.route, 'still')).toBe('still')
    b.release()
    await expect(roundTrip(b.route, 'gone')).rejects.toThrow()
    ssh.server.close()
  })

  it('refuses a host key the user doesn’t trust, and asks again when it changes', async () => {
    const ssh = sshServer(OTHER_HOST_KEY.private)
    await listen(ssh.server)
    const config: SshConfig = {
      host: '127.0.0.1',
      port: ssh.port(),
      user: 'me',
      auth: 'password',
      password: 'pw'
    }
    known.set(`127.0.0.1:${ssh.port()}`, 'SHA256:the-old-key')
    answer = false
    await expect(openTunnel(config, target)).rejects.toThrow(/host key wasn’t trusted/)
    expect(asked[0].known).toBe('SHA256:the-old-key')
    expect(known.get(`127.0.0.1:${ssh.port()}`)).toBe('SHA256:the-old-key')
    ssh.server.close()
  })

  it('says when the login is refused', async () => {
    const ssh = sshServer(HOST_KEY.private)
    await listen(ssh.server)
    const config: SshConfig = {
      host: '127.0.0.1',
      port: ssh.port(),
      user: 'me',
      auth: 'password',
      password: 'wrong'
    }
    await expect(openTunnel(config, target)).rejects.toThrow(/refused the login as “me”/)
    ssh.server.close()
  })

  it('logs in with a key file protected by a passphrase', async () => {
    const ssh = sshServer(HOST_KEY.private)
    await listen(ssh.server)
    const keyFile = join(dir, 'id_ed25519')
    writeFileSync(keyFile, USER_KEY.private)
    const config: SshConfig = {
      host: '127.0.0.1',
      port: ssh.port(),
      user: 'me',
      auth: 'key',
      keyFile
    }
    await expect(openTunnel(config, target)).rejects.toThrow(/protected by a passphrase/)
    await expect(openTunnel({ ...config, passphrase: 'nope' }, target)).rejects.toThrow(
      /passphrase is wrong/
    )
    const tunnel = await openTunnel({ ...config, passphrase: 'secret' }, target)
    expect(await roundTrip(tunnel.route, 'key')).toBe('key')
    tunnel.release()
    ssh.server.close()
  })

  it('opens no port on this machine', async () => {
    const ssh = sshServer(HOST_KEY.private)
    await listen(ssh.server)
    const config: SshConfig = {
      host: '127.0.0.1',
      port: ssh.port(),
      user: 'me',
      auth: 'password',
      password: 'pw'
    }
    const listening = (): Promise<number> =>
      new Promise((resolve) => process.nextTick(() => resolve(getActiveHandles())))
    const before = await listening()
    const tunnel = await openTunnel(config, target)
    expect(await roundTrip(tunnel.route, 'x')).toBe('x')
    // Earlier tests' servers may still be closing, so there can be fewer, never more.
    expect(await listening()).toBeLessThanOrEqual(before)
    tunnel.release()
    ssh.server.close()
  })

  it('says a PuTTY key must be exported first', async () => {
    const keyFile = join(dir, 'key.ppk')
    writeFileSync(keyFile, 'PuTTY-User-Key-File-3: ssh-ed25519\n')
    const config: SshConfig = { host: '127.0.0.1', port: 1, user: 'me', auth: 'key', keyFile }
    await expect(openTunnel(config, target)).rejects.toThrow(/PuTTY key/)
  })

  it('closes the tunnel’s connections when the SSH server drops', async () => {
    const ssh = sshServer(HOST_KEY.private)
    await listen(ssh.server)
    const config: SshConfig = {
      host: '127.0.0.1',
      port: ssh.port(),
      user: 'me',
      auth: 'password',
      password: 'pw'
    }
    const tunnel = await openTunnel(config, target)
    const socket = tunnel.route.socket().connect()
    await new Promise((resolve) => socket.on('connect', resolve))
    const closed = new Promise((resolve) => socket.on('close', resolve))
    socket.on('error', () => {})
    for (const c of ssh.connections) c.end()
    await closed
    tunnel.release()
    // The next one opens a new SSH connection.
    const next = await openTunnel(config, target)
    expect(await roundTrip(next.route, 'back')).toBe('back')
    expect(ssh.connections).toHaveLength(2)
    next.release()
    ssh.server.close()
  })
})

// A database client through the tunnel, on a real server: runs when SUSUN_TEST_MARIADB (or
// SUSUN_TEST_MYSQL) names one, as in readonly.conformance.test.ts. Postgres is tried in
// e2e/ssh.spec.ts.
const mysqlUrl = process.env.SUSUN_TEST_MARIADB ?? process.env.SUSUN_TEST_MYSQL

describe.skipIf(!mysqlUrl)('MySQL through the tunnel', () => {
  it('connects, queries and cancels over one SSH connection', async () => {
    const ssh = sshServer(HOST_KEY.private)
    await listen(ssh.server)
    const { hostname, port, username, password, pathname } = new URL(mysqlUrl ?? 'x://h')
    const config = {
      type: 'mysql' as const,
      host: hostname,
      port: Number(port) || 3306,
      user: decodeURIComponent(username),
      password: decodeURIComponent(password),
      database: pathname.slice(1),
      ssl: 'off' as const,
      ssh: {
        host: '127.0.0.1',
        port: ssh.port(),
        user: 'me',
        auth: 'password' as const,
        password: 'pw'
      }
    }
    const client = new TunneledClient(
      config.ssh,
      { host: config.host, port: config.port },
      (route) => new MysqlClient(config, route)
    )
    await client.connect()
    expect((await client.query('select 6 * 7')).rows).toEqual([[42]])
    // A cancel takes a second connection, which goes through the tunnel too.
    const slow = client.query('select sleep(5)')
    await new Promise((resolve) => setTimeout(resolve, 300))
    await client.cancel()
    await slow.catch(() => {})
    expect(ssh.connections).toHaveLength(1)
    await client.disconnect()
    ssh.server.close()
  })
})

// TLS over the tunnel's channel, the server's certificate checked against the database's own host
// name and a client certificate logging in: runs with the variables of tls.test.ts.
const certs = process.env.SUSUN_TEST_POSTGRES_CERTS
const postgresUrl = process.env.SUSUN_TEST_POSTGRES

describe.skipIf(!certs || !postgresUrl)('PostgreSQL with TLS through the tunnel', () => {
  it('verifies the server and logs in by certificate', async () => {
    const ssh = sshServer(HOST_KEY.private)
    await listen(ssh.server)
    const { port, pathname } = new URL(postgresUrl ?? 'x://h:1/d')
    const config = {
      type: 'postgres' as const,
      host: 'localhost',
      port: Number(port),
      user: 'certuser',
      password: '',
      database: pathname.slice(1),
      ssl: 'verify' as const,
      tls: {
        ca: join(certs ?? '', 'ca.pem'),
        cert: join(certs ?? '', 'client.pem'),
        key: join(certs ?? '', 'client.key')
      }
    }
    const sshConfig: SshConfig = {
      host: '127.0.0.1',
      port: ssh.port(),
      user: 'me',
      auth: 'password',
      password: 'pw'
    }
    const client = new TunneledClient(
      sshConfig,
      { host: config.host, port: config.port },
      (route) => new PostgresClient(config, route)
    )
    await client.connect()
    const { rows } = await client.query(
      'select current_user::text, ssl from pg_stat_ssl where pid = pg_backend_pid()'
    )
    expect(rows).toEqual([['certuser', true]])
    await client.disconnect()
    ssh.server.close()
  })
})

// SQL Server through the tunnel: tedious takes the channel as its socket, with its own TLS inside
// the TDS protocol. Runs when SUSUN_TEST_MSSQL names a server (as in mssql.conformance.test.ts).
const mssqlUrl = process.env.SUSUN_TEST_MSSQL

describe.skipIf(!mssqlUrl)('SQL Server through the tunnel', () => {
  it('connects with TLS, queries and cancels over one SSH connection', async () => {
    const ssh = sshServer(HOST_KEY.private)
    await listen(ssh.server)
    const { hostname, port, username, password, pathname } = new URL(mssqlUrl ?? 'x://h')
    const config = {
      type: 'mssql' as const,
      host: hostname,
      port: Number(port) || 1433,
      user: decodeURIComponent(username),
      password: decodeURIComponent(password),
      database: pathname.slice(1),
      ssl: 'require' as const
    }
    const sshConfig: SshConfig = {
      host: '127.0.0.1',
      port: ssh.port(),
      user: 'me',
      auth: 'password',
      password: 'pw'
    }
    const client = new TunneledClient(
      sshConfig,
      { host: config.host, port: config.port },
      (route) => new MssqlClient(config, route)
    )
    await client.connect()
    const { rows } = await client.query(
      'select encrypt_option from sys.dm_exec_connections where session_id = @@spid'
    )
    expect(rows).toEqual([['TRUE']])
    const slow = client.query("waitfor delay '00:00:20'").catch((err: Error) => err.message)
    await new Promise((resolve) => setTimeout(resolve, 300))
    await client.cancel()
    expect(await slow).toMatch(/cancel/i)
    expect(ssh.connections).toHaveLength(1)
    await client.disconnect()
    ssh.server.close()
  })
})
