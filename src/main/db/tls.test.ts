import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import type { ServerConnectionConfig } from '@shared/types'
import { PostgresClient } from './postgres'
import { tlsOptions } from './tls'

const dir = mkdtempSync(join(tmpdir(), 'susun-tls-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

function file(name: string, text: string): string {
  const path = join(dir, name)
  writeFileSync(path, text)
  return path
}

describe('tlsOptions', () => {
  it('is nothing when TLS is off, whatever files are given', () => {
    expect(tlsOptions('off', { ca: '/nowhere' })).toBeUndefined()
  })

  it('adds a client certificate and key, and with Verify a CA besides the system’s', () => {
    const files = {
      ca: file('ca.pem', 'CA'),
      cert: file('c.pem', 'CERT'),
      key: file('c.key', 'KEY')
    }
    expect(tlsOptions('require', files)).toEqual({
      rejectUnauthorized: false,
      cert: 'CERT',
      key: 'KEY'
    })
    const verify = tlsOptions('verify', files)
    expect(verify).toMatchObject({ rejectUnauthorized: true, cert: 'CERT', key: 'KEY' })
    expect(verify?.ca?.at(-1)).toBe('CA')
    expect(verify?.ca?.length).toBeGreaterThan(1)
  })

  it('needs both halves of a client certificate', () => {
    expect(() => tlsOptions('require', { cert: file('only.pem', 'CERT') })).toThrow(
      'A client certificate needs its key'
    )
  })

  it('says which file couldn’t be read', () => {
    expect(() => tlsOptions('verify', { ca: join(dir, 'missing.pem') })).toThrow(
      /Couldn’t read the CA certificate file: ENOENT/
    )
  })
})

// A server that asks for a client certificate: runs when SUSUN_TEST_POSTGRES_CERTS names a folder
// with `ca.pem`, `client.pem` and `client.key`, and SUSUN_TEST_POSTGRES a server whose
// certificate that CA signed for `localhost`, with a login `certuser` that the certificate's
// CN authenticates (pg_hba.conf's `cert` method).
const certs = process.env.SUSUN_TEST_POSTGRES_CERTS
const url = process.env.SUSUN_TEST_POSTGRES

describe.skipIf(!certs || !url)('client certificates on PostgreSQL', () => {
  const { port, pathname } = new URL(url ?? 'x://h:1/d')
  const config: ServerConnectionConfig = {
    type: 'postgres',
    host: 'localhost',
    port: Number(port),
    user: 'certuser',
    password: '',
    database: pathname.slice(1),
    ssl: 'verify',
    tls: {
      ca: join(certs ?? '', 'ca.pem'),
      cert: join(certs ?? '', 'client.pem'),
      key: join(certs ?? '', 'client.key')
    }
  }

  async function whoAmI(c: ServerConnectionConfig): Promise<unknown[]> {
    const client = new PostgresClient(c)
    await client.connect()
    try {
      const { rows } = await client.query(
        'select current_user::text, ssl from pg_stat_ssl where pid = pg_backend_pid()'
      )
      return rows[0]
    } finally {
      await client.disconnect()
    }
  }

  it('logs in by the certificate, checking the server’s against the CA', async () => {
    expect(await whoAmI(config)).toEqual(['certuser', true])
  })

  it('refuses the server’s certificate without its CA', async () => {
    await expect(whoAmI({ ...config, tls: { ...config.tls, ca: undefined } })).rejects.toThrow(
      /certificate/
    )
  })

  it('can’t log in without the client certificate', async () => {
    await expect(whoAmI({ ...config, tls: { ca: config.tls?.ca } })).rejects.toThrow(
      /requires a valid client certificate/
    )
  })
})
