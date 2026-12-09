import { DB_TYPES, SSL_MODES, type SslMode } from '@shared/types'
import { useId } from 'react'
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
  removeAccount,
  withType,
  type Draft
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
          </div>
          <Field label="Database">
            <TextInput
              value={draft.database}
              placeholder={draft.type === 'postgres' ? 'Same as the user name' : 'None'}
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
          </div>
        </>
      )}
    </div>
  )
}
