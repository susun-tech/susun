import { useEffect, useId, useState } from 'react'
import { CHAT_PROVIDERS, type ChatKeys, type ChatProvider } from '@shared/chat'
import type { Settings } from '@shared/types'
import { Button, Field, PasswordInput, TextInput } from '@renderer/components/ui'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui-sdk/select'

const MODEL_SETTING = {
  anthropic: 'chatModelAnthropic',
  openai: 'chatModelOpenai',
  custom: 'chatModelCustom'
} as const

const PROVIDER_ITEMS = CHAT_PROVIDERS.map((p) => ({ value: p.id, label: p.name }))

// A text setting that is stored when the field is left, not at each key.
function Stored({
  value,
  onStore,
  ...props
}: {
  value: string
  onStore: (value: string) => void
} & Omit<React.ComponentProps<'input'>, 'value' | 'onChange'>): React.JSX.Element {
  const [text, setText] = useState(value)
  const [from, setFrom] = useState(value)
  if (from !== value) {
    setFrom(value)
    setText(value)
  }
  return (
    <TextInput
      {...props}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text.trim() !== value && onStore(text.trim())}
    />
  )
}

// The Settings window's AI chat section: who serves the model, the API key and the model. The
// key is sent to the main process to keep and never comes back: only whether one is saved.
export function ChatSettings({
  settings,
  change
}: {
  settings: Settings
  change: (changes: Partial<Settings>) => void
}): React.JSX.Element {
  const provider = settings.chatProvider
  const [keys, setKeys] = useState<ChatKeys | null>(null)
  const [key, setKey] = useState('')
  const [models, setModels] = useState<{ of: ChatProvider; ids: string[] } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const providerLabel = useId()
  const modelList = useId()

  useEffect(() => {
    let current = true
    void window.api.chat.keys().then((loaded) => current && setKeys(loaded))
    const stop = window.api.app.onChatKeysChanged(setKeys)
    return () => {
      current = false
      stop()
    }
  }, [])

  const saved = keys?.[provider] ?? false
  const info = CHAT_PROVIDERS.find((p) => p.id === provider)
  const modelSetting = MODEL_SETTING[provider]

  const saveKey = (value: string | null): void => {
    setProblem(null)
    window.api.chat.setKey(provider, value).then(
      () => setKey(''),
      (err: Error) => setProblem(err.message)
    )
  }

  const loadModels = (): void => {
    setProblem(null)
    window.api.chat.models(provider).then(
      (ids) => {
        setModels({ of: provider, ids })
        if (ids.length === 0) setProblem('The provider lists no models.')
      },
      (err: Error) => setProblem(err.message)
    )
  }

  return (
    <>
      <h2 className="mt-3 text-[12px] text-muted">AI chat</h2>
      <p className="text-[12px] text-muted">
        The chat panel in a workspace talks to a model with your own API key. The model reads the
        database through Susun’s read-only tools, under each connection’s “AI access uses”, and can
        ask to change it only where the connection allows that. What it reads goes to the provider
        you choose. The key is kept encrypted on this computer.
      </p>
      <div className="flex flex-col gap-1">
        <span id={providerLabel} className="text-[12px] text-muted">
          Provider
        </span>
        <Select
          items={PROVIDER_ITEMS}
          value={provider}
          onValueChange={(value) => {
            if (value === null) return
            setKey('')
            setProblem(null)
            change({ chatProvider: value })
          }}
        >
          <SelectTrigger aria-labelledby={providerLabel} className="w-64">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PROVIDER_ITEMS.map((p) => (
              <SelectItem key={p.value} value={p.value}>
                {p.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {provider === 'custom' && (
        <Field label="Address">
          <Stored
            key="address"
            placeholder="https://api.x.ai/v1 or http://localhost:11434/v1"
            value={settings.chatBaseUrl}
            onStore={(chatBaseUrl) => change({ chatBaseUrl })}
          />
        </Field>
      )}

      <Field label={saved ? 'API key (one is saved)' : 'API key'}>
        <div className="flex gap-2">
          <div className="min-w-0 flex-1">
            <PasswordInput
              key={provider}
              placeholder={saved ? 'Type a new key to replace it' : info?.keyHint}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          </div>
          <Button disabled={!key.trim()} onClick={() => saveKey(key)}>
            Save key
          </Button>
          {saved && <Button onClick={() => saveKey(null)}>Remove key</Button>}
        </div>
      </Field>

      <Field label="Model">
        <div className="flex gap-2">
          <Stored
            key={provider}
            list={modelList}
            placeholder={provider === 'anthropic' ? 'claude-opus-5-5' : 'The model’s id'}
            value={settings[modelSetting]}
            onStore={(value) => change({ [modelSetting]: value })}
          />
          <datalist id={modelList}>
            {(models?.of === provider ? models.ids : []).map((id) => (
              <option key={id} value={id} />
            ))}
          </datalist>
          <Button
            tooltip="Asks the provider which models this key can use, to choose from as you type."
            onClick={loadModels}
          >
            List models
          </Button>
        </div>
      </Field>
      {models?.of === provider && models.ids.length > 0 && !problem && (
        <p role="status" className="text-[12px] text-muted">
          {models.ids.length} models listed. Click the Model field to choose one.
        </p>
      )}
      {problem && (
        <p role="alert" className="text-[12px] whitespace-pre-wrap text-danger select-text">
          {problem}
        </p>
      )}
    </>
  )
}
