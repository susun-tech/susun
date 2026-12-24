import { DB_TYPES, SSH_AUTHS, SSL_MODES, type SshAuth, type SslMode } from '@shared/types'
import { useId, useState } from 'react'
import { PlusIcon, TrashIcon } from '@renderer/components/icons'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIcon,
  SelectTrigger,
  SelectValue,
  SelectValueIcon
} from '@renderer/components/ui-sdk/select'
import { Switch } from '@renderer/components/ui-sdk/switch'
import {
  Button,
  DbMark,
  Field,
  IconButton,
  PasswordInput,
  Segmented,
  TextInput
} from '@renderer/components/ui'
import {
  DB_LABELS,
  accountLabel,
  addAccount,
  currentAccount,
  editAccount,
  mayWrite,
  removeAccount,
  withType,
  type Draft,
  type DraftSsh
} from './draft'

// The Type dropdown's choices, so its trigger can show the chosen one's label.
const TYPE_ITEMS = DB_TYPES.map((type) => ({ value: type, label: DB_LABELS[type] }))

const SSL_LABELS: Record<SslMode, string> = { off: 'Off', require: 'Require', verify: 'Verify' }

const SSL_HINTS: Record<SslMode, string> = {
  off: 'Not encrypted. Fine for a database on this computer or a private network.',
  require:
    'Encrypted, but the server’s certificate isn’t checked, so it doesn’t protect against a man in the middle.',
  verify:
    'Encrypted, and the server’s certificate and host name are checked against the certificate authorities this computer trusts.'
}

export function ConnectionFields({
  draft,
  namePlaceholder,
  onChange
}: {
  draft: Draft
  namePlaceholder: string
  onChange: (draft: Draft) => void
}): React.JSX.Element {
  const set =
    (key: keyof Draft) =>
    (e: React.ChangeEvent<HTMLInputElement>): void =>
      onChange({ ...draft, [key]: e.target.value })
  const account = currentAccount(draft)
  const accountLabelId = useId()
  const aiLabelId = useId()
  // Whether AI apps may read the database, and as which account.
  const aiChoices = [
    { value: 'off', label: 'Not allowed' },
    ...draft.accounts.map((a, i) => ({ value: String(i), label: accountLabel(a) })),
    { value: 'own', label: 'The account you’re connected as' }
  ]
  const typeLabelId = useId()

  const chooseFile = async (): Promise<void> => {
    const file = await window.api.dialog.openSqliteFile()
    if (file) onChange({ ...draft, file })
  }

  return (
    <div className="flex flex-col gap-4">
      <Field label="Name">
        <TextInput value={draft.name} placeholder={namePlaceholder} onChange={set('name')} />
      </Field>

      <div className="flex flex-col gap-1">
        <span id={typeLabelId} className="text-[12px] text-muted">
          Type
        </span>
        <Select
          items={TYPE_ITEMS}
          value={draft.type}
          onValueChange={(type) => type !== null && onChange(withType(draft, type))}
        >
          <SelectTrigger aria-labelledby={typeLabelId} className="w-48">
            <SelectValueIcon className="flex" />
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {DB_TYPES.map((type) => (
              <SelectItem key={type} value={type}>
                <SelectItemIcon className="flex">
                  <DbMark type={type} />
                </SelectItemIcon>
                {DB_LABELS[type]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {draft.type === 'sqlite' ? (
        <>
          <Field label="File">
            <div className="flex gap-2">
              <TextInput
                value={draft.file}
                placeholder="/path/to/database.db"
                onChange={set('file')}
                className="font-mono text-[12px]"
              />
              <Button onClick={() => void chooseFile()}>Choose…</Button>
            </div>
          </Field>
          <AiWrites draft={draft} onChange={onChange} />
        </>
      ) : (
        <>
          <div className="flex gap-3">
            <Field label="Host" className="flex-1">
              <TextInput value={draft.host} onChange={set('host')} />
            </Field>
            <Field label="Port" className="w-24">
              <TextInput value={draft.port} inputMode="numeric" onChange={set('port')} />
            </Field>
          </div>
          <div className="flex flex-col gap-2">
            {draft.accounts.length > 1 && (
              // As wide as the User field below it, with Add and Remove beside it.
              <div className="flex flex-col gap-1">
                <span id={accountLabelId} className="text-[12px] text-muted">
                  Account
                </span>
                <div className="flex gap-3">
                  <div className="min-w-0 flex-1">
                    <Select
                      items={draft.accounts.map((a, i) => ({
                        value: String(i),
                        label: accountLabel(a)
                      }))}
                      value={String(draft.account)}
                      onValueChange={(i) =>
                        i !== null && onChange({ ...draft, account: Number(i) })
                      }
                    >
                      <SelectTrigger aria-labelledby={accountLabelId} className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {draft.accounts.map((a, i) => (
                          <SelectItem key={i} value={String(i)}>
                            {accountLabel(a)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex flex-1 gap-1">
                    <IconButton label="Add an account" onClick={() => onChange(addAccount(draft))}>
                      <PlusIcon />
                    </IconButton>
                    <IconButton
                      label={`Remove ${accountLabel(account)}`}
                      tooltip="Remove this account (when you save)"
                      onClick={() => onChange(removeAccount(draft))}
                    >
                      <TrashIcon />
                    </IconButton>
                  </div>
                </div>
              </div>
            )}
            <div className="flex gap-3">
              <Field label="User" className="flex-1">
                <TextInput
                  value={account.user}
                  onChange={(e) => onChange(editAccount(draft, { user: e.target.value }))}
                />
              </Field>
              <Field label="Password" className="flex-1">
                <PasswordInput
                  key={`${draft.id ?? 'new'}/${draft.account}`}
                  value={account.password}
                  onChange={(e) => onChange(editAccount(draft, { password: e.target.value }))}
                />
              </Field>
            </div>
            {draft.accounts.length === 1 && (
              <button
                type="button"
                className="focus-ring self-start rounded-[4px] text-[12px] text-muted hover:text-ink"
                onClick={() => onChange(addAccount(draft))}
              >
                Add another account
              </button>
            )}
            <div className="flex flex-col gap-1">
              <span id={aiLabelId} className="text-[12px] text-muted">
                AI access uses
              </span>
              <Select
                items={aiChoices}
                value={String(draft.aiAccess)}
                onValueChange={(v) =>
                  v !== null &&
                  onChange({ ...draft, aiAccess: v === 'off' || v === 'own' ? v : Number(v) })
                }
              >
                <SelectTrigger aria-labelledby={aiLabelId} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {aiChoices.map((c) => (
                    <SelectItem key={c.value} value={c.value}>
                      {c.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="max-w-[46ch] text-[12px] text-muted">
                {draft.aiAccess === 'off'
                  ? 'AI apps can’t read this database. To let them, choose an account, best one that can only read.'
                  : draft.aiAccess === 'own'
                    ? 'An AI app’s queries log in as whichever account you use. They are read-only, but an account that can only read is the stronger limit.'
                    : 'An AI app’s queries log in as this account, whichever one you use. Choose one that can only read.'}{' '}
                It applies once you save.
              </p>
            </div>
            <AiWrites draft={draft} onChange={onChange} />
          </div>
          <Field label="Database">
            <TextInput
              value={draft.database}
              placeholder={
                draft.type === 'postgres'
                  ? 'Same as the user name'
                  : draft.type === 'mssql'
                    ? 'The login’s default'
                    : 'None'
              }
              onChange={set('database')}
            />
          </Field>
          <div>
            <Segmented
              legend="SSL"
              value={draft.ssl}
              options={SSL_MODES.map((mode) => ({ value: mode, label: SSL_LABELS[mode] }))}
              onChange={(ssl) => onChange({ ...draft, ssl })}
            />
            <p className="mt-1.5 max-w-[46ch] text-[12px] text-muted">{SSL_HINTS[draft.ssl]}</p>
            {draft.ssl !== 'off' && <TlsFiles draft={draft} onChange={onChange} />}
          </div>
          <SshFields draft={draft} onChange={onChange} />
        </>
      )}
    </div>
  )
}

// Whether an AI may ask to make changes, which the user then approves one by one. It needs
// somewhere to read first, so it is out of reach while “AI access uses” is Not allowed.
function AiWrites({
  draft,
  onChange
}: {
  draft: Draft
  onChange: (draft: Draft) => void
}): React.JSX.Element {
  return (
    <label className="flex items-start justify-between gap-6">
      <span>
        AI may ask to make changes
        <span className="mt-0.5 block max-w-[46ch] text-[12px] text-muted">
          An AI app or the chat can then ask to run a statement that changes data or tables. You see
          each one first, and it runs only if you press Run
          {draft.type === 'sqlite' ? '' : ', as the account AI access uses'}. It applies once you
          save.
        </span>
      </span>
      <Switch
        checked={mayWrite(draft)}
        disabled={draft.type !== 'sqlite' && draft.aiAccess === 'off'}
        onCheckedChange={(aiWrites) => onChange({ ...draft, aiWrites })}
        className="mt-0.5"
      />
    </label>
  )
}

const SSH_AUTH_LABELS: Record<SshAuth, string> = {
  password: 'Password',
  key: 'Key file',
  agent: 'SSH agent'
}

// A path with a Choose… button that opens the system's file dialog.
function FileField({
  label,
  value,
  kind,
  placeholder,
  onChange
}: {
  label: string
  value: string
  kind: 'ssh' | 'tls'
  placeholder?: string
  onChange: (path: string) => void
}): React.JSX.Element {
  const choose = async (): Promise<void> => {
    const path = await window.api.dialog.openKeyFile(kind)
    if (path) onChange(path)
  }
  return (
    <Field label={label}>
      <div className="flex gap-2">
        <TextInput
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          className="font-mono text-[12px]"
        />
        <Button onClick={() => void choose()}>Choose…</Button>
      </div>
    </Field>
  )
}

// A CA to trust and a client certificate, for servers that need them. Hidden behind a link until
// one is used, since most connections need none.
function TlsFiles({
  draft,
  onChange
}: {
  draft: Draft
  onChange: (draft: Draft) => void
}): React.JSX.Element {
  const used = Object.values(draft.tls).some((path) => path.trim())
  const [shown, setShown] = useState(used)
  const set = (key: keyof Draft['tls']) => (path: string) =>
    onChange({ ...draft, tls: { ...draft.tls, [key]: path } })
  if (!shown && !used) {
    return (
      <button
        type="button"
        className="focus-ring mt-2 rounded-[4px] text-[12px] text-muted hover:text-ink"
        onClick={() => setShown(true)}
      >
        Use certificate files
      </button>
    )
  }
  return (
    <div className="mt-3 flex flex-col gap-3">
      <FileField
        label="CA certificate"
        kind="tls"
        value={draft.tls.ca}
        placeholder="None"
        onChange={set('ca')}
      />
      {draft.ssl === 'require' && draft.tls.ca.trim() && (
        <p className="-mt-2 max-w-[46ch] text-[12px] text-muted">
          Require doesn’t check the server’s certificate, so the CA is used only with Verify.
        </p>
      )}
      <FileField
        label="Client certificate"
        kind="tls"
        value={draft.tls.cert}
        placeholder="None"
        onChange={set('cert')}
      />
      <FileField
        label="Client key"
        kind="tls"
        value={draft.tls.key}
        placeholder="None"
        onChange={set('key')}
      />
    </div>
  )
}

// The SSH server a connection goes through, as `ssh -L` would, and its login.
function SshFields({
  draft,
  onChange
}: {
  draft: Draft
  onChange: (draft: Draft) => void
}): React.JSX.Element {
  const ssh = draft.ssh
  const set = (change: Partial<DraftSsh>): void =>
    onChange({ ...draft, ssh: { ...ssh, ...change } })
  return (
    <div className="flex flex-col gap-3">
      <label className="flex items-center gap-2">
        <Switch
          checked={draft.useSsh}
          onCheckedChange={(useSsh) => onChange({ ...draft, useSsh })}
        />
        Connect through an SSH server
      </label>
      {draft.useSsh && (
        <>
          <p className="-mt-1 max-w-[46ch] text-[12px] text-muted">
            Host and Port above are then where the SSH server finds the database: often localhost.
          </p>
          <div className="flex gap-3">
            <Field label="SSH host" className="flex-1">
              <TextInput value={ssh.host} onChange={(e) => set({ host: e.target.value })} />
            </Field>
            <Field label="SSH port" className="w-24">
              <TextInput
                value={ssh.port}
                inputMode="numeric"
                onChange={(e) => set({ port: e.target.value })}
              />
            </Field>
          </div>
          <Field label="SSH user">
            <TextInput value={ssh.user} onChange={(e) => set({ user: e.target.value })} />
          </Field>
          <Segmented
            legend="SSH login"
            value={ssh.auth}
            options={SSH_AUTHS.map((auth) => ({ value: auth, label: SSH_AUTH_LABELS[auth] }))}
            onChange={(auth) => set({ auth })}
          />
          {ssh.auth === 'password' && (
            <Field label="SSH password">
              <PasswordInput
                key={`${draft.id ?? 'new'}/ssh`}
                value={ssh.password}
                onChange={(e) => set({ password: e.target.value })}
              />
            </Field>
          )}
          {ssh.auth === 'key' && (
            <>
              <FileField
                label="Private key file"
                kind="ssh"
                value={ssh.keyFile}
                placeholder="~/.ssh/id_ed25519"
                onChange={(keyFile) => set({ keyFile })}
              />
              <Field label="Passphrase">
                <PasswordInput
                  key={`${draft.id ?? 'new'}/passphrase`}
                  value={ssh.passphrase}
                  placeholder="None"
                  onChange={(e) => set({ passphrase: e.target.value })}
                />
              </Field>
            </>
          )}
          {ssh.auth === 'agent' && (
            <p className="max-w-[46ch] text-[12px] text-muted">
              Logs in with the keys your SSH agent holds (Pageant on Windows).
            </p>
          )}
        </>
      )}
    </div>
  )
}
