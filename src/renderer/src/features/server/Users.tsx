import { useEffect, useState } from 'react'
import {
  GRANTABLE,
  createUserSql,
  dropUserSql,
  grantSql,
  grantsSql,
  passwordSql,
  usersSql,
  type Grantable
} from '@shared/server'
import type { DbType, QueryResult, TableInfo } from '@shared/types'
import { useSession } from '@renderer/store/session'
import { Button, Field, PasswordInput, Segmented, TextInput } from '@renderer/components/ui'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle
} from '@renderer/components/ui-sdk/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui-sdk/select'

type Loaded = { result: QueryResult } | { error: string }

interface Account {
  user: string
  // MySQL's; Postgres's roles have none.
  host?: string
}

function accountLabel(account: Account): string {
  return account.host === undefined ? account.user : `${account.user}@${account.host}`
}

const MASK = '••••••••'

// The forms: each makes one statement, shown before it runs.
type Form =
  | { kind: 'add' }
  | { kind: 'password'; account: Account }
  | { kind: 'grant'; account: Account }
  | { kind: 'drop'; account: Account }

// The server's accounts: Postgres's roles, MySQL's users. Picking one shows what it was granted;
// the buttons add one, change its password, grant or revoke privileges on tables, or drop it.
export function Users({
  connectionId,
  type,
  version,
  reload
}: {
  connectionId: string
  type: DbType
  version: number
  reload: () => void
}): React.JSX.Element {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [picked, setPicked] = useState<Account | null>(null)
  const [grants, setGrants] = useState<Loaded | null>(null)
  const [form, setForm] = useState<Form | null>(null)
  const [changes, setChanges] = useState(0)

  useEffect(() => {
    const sql = usersSql(type)
    if (!sql) return
    let current = true
    window.api.db.query(connectionId, sql).then(
      (result) => current && setLoaded({ result }),
      (err: Error) => current && setLoaded({ error: err.message })
    )
    return () => {
      current = false
    }
  }, [connectionId, type, version, changes])

  useEffect(() => {
    const sql = picked && grantsSql(type, picked.user, picked.host)
    if (!sql) return
    let current = true
    window.api.db.query(connectionId, sql).then(
      (result) => current && setGrants({ result }),
      (err: Error) => current && setGrants({ error: err.message })
    )
    return () => {
      current = false
    }
  }, [connectionId, type, picked, version, changes])

  const accounts: Account[] =
    loaded && 'result' in loaded
      ? loaded.result.rows.map((r) =>
          type === 'mysql' ? { user: String(r[0]), host: String(r[1]) } : { user: String(r[0]) }
        )
      : []
  const same = (a: Account | null, b: Account): boolean =>
    a !== null && a.user === b.user && a.host === b.host

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex w-72 shrink-0 flex-col border-r border-line">
        <div className="flex shrink-0 items-center gap-2 px-3 py-2">
          <Button onClick={() => setForm({ kind: 'add' })}>Add user…</Button>
        </div>
        {loaded === null && <p className="px-3 text-[12px] text-muted">Loading…</p>}
        {loaded && 'error' in loaded && (
          <p className="px-3 text-[12px] text-danger select-text">{loaded.error}</p>
        )}
        <ul aria-label="Users" className="min-h-0 flex-1 overflow-auto">
          {accounts.map((account) => (
            <li key={accountLabel(account)}>
              <button
                type="button"
                aria-pressed={same(picked, account)}
                onClick={() => {
                  setPicked(account)
                  setGrants(null)
                }}
                className={`focus-ring flex h-7 w-full items-center px-3 text-left ${
                  same(picked, account) ? 'bg-accent/15' : 'hover:bg-sunken'
                }`}
              >
                <span className="truncate">{accountLabel(account)}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        {picked ? (
          <>
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
              <h3 className="mr-auto font-semibold">{accountLabel(picked)}</h3>
              <Button onClick={() => setForm({ kind: 'password', account: picked })}>
                Change password…
              </Button>
              <Button onClick={() => setForm({ kind: 'grant', account: picked })}>
                Grant or revoke…
              </Button>
              <Button variant="danger" onClick={() => setForm({ kind: 'drop', account: picked })}>
                Drop user…
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
              <h4 className="mb-1 text-[12px] font-semibold tracking-wide text-muted uppercase">
                Granted
              </h4>
              {grants === null && <p className="text-[12px] text-muted">Loading…</p>}
              {grants && 'error' in grants && (
                <p className="text-[12px] text-danger select-text">{grants.error}</p>
              )}
              {grants && 'result' in grants && grants.result.rows.length === 0 && (
                <p className="text-[12px] text-muted">Nothing on any table.</p>
              )}
              {grants && 'result' in grants && (
                <ul aria-label="Granted" className="font-mono text-[12px] select-text">
                  {grants.result.rows.map((r) => (
                    <li key={r.join('\u0000')} className="py-0.5">
                      {r.filter((v) => v !== '' && v !== null).join(' on ')}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        ) : (
          <p className="px-4 py-3 text-[12px] text-muted">
            Pick a user to see what it was granted.
          </p>
        )}
      </div>
      <UserForm
        connectionId={connectionId}
        type={type}
        form={form}
        onClose={() => setForm(null)}
        onDone={(dropped) => {
          setForm(null)
          if (dropped) setPicked(null)
          setChanges((n) => n + 1)
          reload()
        }}
      />
    </div>
  )
}

function UserForm({
  connectionId,
  type,
  form,
  onClose,
  onDone
}: {
  connectionId: string
  type: DbType
  form: Form | null
  onClose: () => void
  onDone: (dropped: boolean) => void
}): React.JSX.Element {
  return (
    <Dialog open={form !== null} onOpenChange={(open) => !open && onClose()}>
      {form && (
        <FormBody
          key={JSON.stringify(form)}
          connectionId={connectionId}
          type={type}
          form={form}
          onClose={onClose}
          onDone={onDone}
        />
      )}
    </Dialog>
  )
}

function FormBody({
  connectionId,
  type,
  form,
  onClose,
  onDone
}: {
  connectionId: string
  type: DbType
  form: Form
  onClose: () => void
  onDone: (dropped: boolean) => void
}): React.JSX.Element {
  const [user, setUser] = useState('')
  const [host, setHost] = useState('%')
  const [password, setPassword] = useState('')
  const [grant, setGrant] = useState<'grant' | 'revoke'>('grant')
  const [privileges, setPrivileges] = useState<Grantable[]>(['select'])
  const [on, setOn] = useState('*')
  const [tables, setTables] = useState<TableInfo[]>([])
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [content, setContent] = useState<HTMLElement | null>(null)
  // MySQL's tables are in the connection's database; Postgres's, by default, in public.
  const database = useSession((s) =>
    s.session && s.session.config.type !== 'sqlite' ? s.session.config.database : ''
  )
  const everyTable = type === 'mysql' ? database || undefined : type === 'mssql' ? 'dbo' : 'public'

  useEffect(() => {
    if (form.kind !== 'grant') return
    let current = true
    window.api.db.listTables(connectionId).then(
      (list) => current && setTables(list.filter((t) => t.type === 'table')),
      () => {}
    )
    return () => {
      current = false
    }
  }, [connectionId, form.kind])

  // The statement, and the same with the password hidden, as shown.
  const made = ((): { sql: string[]; shown: string } | { problem: string } => {
    switch (form.kind) {
      case 'add': {
        if (!user.trim()) return { problem: 'Enter a user name.' }
        if (!password) return { problem: 'Enter a password.' }
        const h = host.trim() || '%'
        return {
          sql: [createUserSql(type, user.trim(), password, h)],
          shown: createUserSql(type, user.trim(), MASK, h)
        }
      }
      case 'password':
        if (!password) return { problem: 'Enter the new password.' }
        return {
          sql: [passwordSql(type, form.account.user, password, form.account.host)],
          shown: passwordSql(type, form.account.user, MASK, form.account.host)
        }
      case 'grant': {
        if (privileges.length === 0) return { problem: 'Choose at least one privilege.' }
        if (type === 'mysql' && on === '*' && !everyTable) {
          return { problem: 'The connection has no database: choose a table.' }
        }
        const table = tables.find((t) => `${t.schema ?? ''}\u0000${t.name}` === on)
        const sql = grantSql(
          type,
          grant === 'grant',
          privileges,
          table ?? { all: true, schema: everyTable },
          form.account.user,
          form.account.host
        )
        return { sql: [sql], shown: sql }
      }
      case 'drop': {
        const sql = dropUserSql(type, form.account.user, form.account.host)
        return { sql, shown: sql.join(';\n') }
      }
    }
  })()

  const run = async (): Promise<void> => {
    if ('problem' in made) return
    setRunning(true)
    setError(null)
    try {
      // Postgres's two statements of a drop go together; MySQL's are one each anyway.
      await window.api.db.applyDdl(connectionId, {
        statements: made.sql,
        transaction: type === 'postgres',
        notes: []
      })
      onDone(form.kind === 'drop')
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setRunning(false)
    }
  }

  const title = {
    add: 'Add a user',
    password: `Change the password of ${'account' in form ? accountLabel(form.account) : ''}`,
    grant: `Grant or revoke for ${'account' in form ? accountLabel(form.account) : ''}`,
    drop: `Drop ${'account' in form ? accountLabel(form.account) : ''}?`
  }[form.kind]
  const tableItems = [
    { value: '*', label: `Every table in ${everyTable ?? 'this database'}` },
    ...tables.map((t) => ({
      value: `${t.schema ?? ''}\u0000${t.name}`,
      label: t.schema ? `${t.schema}.${t.name}` : t.name
    }))
  ]

  return (
    <DialogContent ref={setContent} className="w-[min(560px,calc(100vw-48px))]">
      <div className="flex flex-col gap-3 px-5 py-4">
        <div>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {form.kind === 'drop'
              ? type === 'postgres'
                ? 'This also revokes what it was granted in this database, and drops what it owns here. It can’t be undone.'
                : 'The account can no longer log in. This can’t be undone.'
              : 'The statement below runs when you choose Run.'}
          </DialogDescription>
        </div>
        {form.kind === 'add' && (
          <div className="flex gap-3">
            <Field label="User name" className="flex-1">
              <TextInput value={user} onChange={(e) => setUser(e.target.value)} />
            </Field>
            {type === 'mysql' && (
              <Field label="From host" className="w-32">
                <TextInput value={host} onChange={(e) => setHost(e.target.value)} />
              </Field>
            )}
          </div>
        )}
        {(form.kind === 'add' || form.kind === 'password') && (
          <Field label={form.kind === 'add' ? 'Password' : 'New password'}>
            <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
        )}
        {form.kind === 'grant' && (
          <>
            <Segmented
              legend="Do"
              value={grant}
              options={[
                { value: 'grant', label: 'Grant' },
                { value: 'revoke', label: 'Revoke' }
              ]}
              onChange={setGrant}
            />
            <fieldset className="flex gap-4">
              <legend className="mb-1 text-[12px] text-muted">Privileges</legend>
              {GRANTABLE.map((p) => (
                <label key={p} className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    className="size-3.5 accent-(--accent)"
                    checked={privileges.includes(p)}
                    onChange={(e) =>
                      setPrivileges(
                        e.target.checked ? [...privileges, p] : privileges.filter((x) => x !== p)
                      )
                    }
                  />
                  {p.toUpperCase()}
                </label>
              ))}
            </fieldset>
            <div className="flex flex-col gap-1">
              <span className="text-[12px] text-muted">On</span>
              <Select
                container={content ?? undefined}
                items={tableItems}
                value={on}
                onValueChange={(v) => v && setOn(v)}
              >
                <SelectTrigger aria-label="On" className="w-72">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {tableItems.map((t) => (
                    <SelectItem key={t.value} value={t.value}>
                      {t.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </>
        )}
        {'problem' in made ? (
          <p className="text-[12px] text-muted">{made.problem}</p>
        ) : (
          <pre
            aria-label="SQL to run"
            className="rounded-[5px] bg-sunken p-3 font-mono text-[12px] whitespace-pre-wrap select-text"
          >
            {made.shown};
          </pre>
        )}
        {error && (
          <p role="alert" className="text-[12px] text-danger select-text">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button disabled={running} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={form.kind === 'drop' ? 'danger' : 'primary'}
            disabled={running || 'problem' in made}
            onClick={() => void run()}
          >
            {running ? 'Running…' : form.kind === 'drop' ? 'Drop user' : 'Run'}
          </Button>
        </div>
      </div>
    </DialogContent>
  )
}
