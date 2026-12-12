import { useId, useState, type ComponentProps, type ReactNode } from 'react'
import { SegmentedControl, SegmentedControlItem } from '@ui-sdk/react/segmented-control'
import type { DbType } from '@shared/types'
import { HidePasswordIcon, ShowPasswordIcon } from '@renderer/components/icons'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui-sdk/tooltip'
import { cn } from '@renderer/lib/utils'

// A `className` passed to these components is merged with `cn`, so a caller's utility overrides
// the component's own for the same property (a caller's `px-0` beats the component's `px-3`).
// A press shrinks the button a little, so it answers before whatever it starts does.
const BUTTON_BASE =
  'focus-ring inline-flex shrink-0 items-center justify-center transition-[scale] duration-[160ms] ease-out active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50'

const BUTTON_VARIANTS = {
  primary: 'bg-accent text-on-accent hover:brightness-110',
  secondary: 'border border-line bg-surface text-ink hover:bg-sunken',
  danger: 'border border-line bg-surface text-danger hover:bg-sunken'
}

// Shows the button's tooltip (UI SDK's Tooltip) when given one.
function WithTooltip({
  tooltip,
  button
}: {
  tooltip?: ReactNode
  button: React.JSX.Element
}): React.JSX.Element {
  if (!tooltip) return button
  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  )
}

type ButtonProps = ComponentProps<'button'> & {
  variant?: keyof typeof BUTTON_VARIANTS
  // Shown on hover and focus, e.g. what the button does and its shortcut.
  tooltip?: ReactNode
}

export function Button({
  variant = 'secondary',
  type = 'button',
  tooltip,
  className,
  ...props
}: ButtonProps): React.JSX.Element {
  return (
    <WithTooltip
      tooltip={tooltip}
      button={
        <button
          type={type}
          className={cn(
            BUTTON_BASE,
            // The label raised 1px (by 2px of bottom padding: Chromium places text on whole pixels,
            // so 1px would round away). Centred exactly, most labels look low, since lowercase
            // letters, most of what's seen, sit in the lower part of the line. A whole-pixel line
            // height keeps the label's place the same in every button.
            'h-7 gap-1.5 rounded-[5px] px-3 pb-0.5 leading-[18px] font-medium whitespace-nowrap',
            BUTTON_VARIANTS[variant],
            className
          )}
          {...props}
        />
      }
    />
  )
}

// A button's label that gives way to another for a moment (Copy, then Copied). Both are laid out,
// one over the other, so the button keeps the wider one's width, and they cross-fade.
export function SwapLabel({
  swapped,
  label,
  other
}: {
  swapped: boolean
  label: string
  other: string
}): React.JSX.Element {
  const layer = 'col-start-1 row-start-1 transition-opacity duration-[160ms] ease-out'
  return (
    <span className="inline-grid justify-items-center">
      <span aria-hidden={swapped} className={cn(layer, swapped && 'opacity-0')}>
        {label}
      </span>
      <span aria-hidden={!swapped} className={cn(layer, !swapped && 'opacity-0')}>
        {other}
      </span>
    </span>
  )
}

const ICON_BUTTON_SIZES = {
  md: 'size-7 rounded-[5px]',
  sm: 'size-5 rounded-[4px]'
}

// A borderless square button holding an icon. `label` is its accessible name and its tooltip,
// unless `tooltip` says more. The hover tint is translucent so it shows on any background.
export function IconButton({
  label,
  tooltip,
  size = 'md',
  type = 'button',
  className,
  ...props
}: ComponentProps<'button'> & {
  label: string
  tooltip?: ReactNode
  size?: keyof typeof ICON_BUTTON_SIZES
}): React.JSX.Element {
  return (
    <WithTooltip
      tooltip={tooltip ?? label}
      button={
        <button
          type={type}
          aria-label={label}
          className={cn(
            BUTTON_BASE,
            ICON_BUTTON_SIZES[size],
            'text-muted hover:bg-ink/10 hover:text-ink aria-pressed:text-ink',
            className
          )}
          {...props}
        />
      }
    />
  )
}

export function TextInput({
  className = '',
  ...props
}: ComponentProps<'input'>): React.JSX.Element {
  return (
    <input
      spellCheck={false}
      className={`focus-ring h-7 w-full min-w-0 rounded-[5px] border border-line bg-surface px-2 text-ink placeholder:text-muted/70 ${className}`}
      {...props}
    />
  )
}

// A password field with a button that shows or hides what was typed. It starts hidden; give it a
// `key` that changes with what it holds, so another connection's password starts hidden again.
export function PasswordInput({
  className,
  ...props
}: Omit<ComponentProps<'input'>, 'type'>): React.JSX.Element {
  const [shown, setShown] = useState(false)
  return (
    <div className="relative min-w-0">
      <TextInput
        type={shown ? 'text' : 'password'}
        autoComplete="off"
        className={cn('pr-7', className)}
        {...props}
      />
      <IconButton
        size="sm"
        label={shown ? 'Hide password' : 'Show password'}
        aria-pressed={shown}
        className="absolute top-1/2 right-1 -translate-y-1/2"
        onClick={() => setShown(!shown)}
      >
        {shown ? <HidePasswordIcon /> : <ShowPasswordIcon />}
      </IconButton>
    </div>
  )
}

export function Field({
  label,
  className = '',
  children
}: {
  label: string
  className?: string
  children: ReactNode
}): React.JSX.Element {
  return (
    <label className={`flex min-w-0 flex-col gap-1 ${className}`}>
      <span className="text-[12px] text-muted">{label}</span>
      {children}
    </label>
  )
}

interface SegmentedOption<T> {
  value: T
  label: ReactNode
}

// A row of choices styled as one control (UI SDK's SegmentedControl, a radio group to screen
// readers), named by `legend`.
export function Segmented<T extends string>({
  legend,
  hideLegend = false,
  value,
  options,
  onChange
}: {
  legend: string
  // For screen readers only, where the options say what they choose between.
  hideLegend?: boolean
  value: T
  options: SegmentedOption<T>[]
  onChange: (value: T) => void
}): React.JSX.Element {
  const legendId = useId()
  return (
    <div className="min-w-0">
      <span id={legendId} className={hideLegend ? 'sr-only' : 'mb-1 block text-[12px] text-muted'}>
        {legend}
      </span>
      <SegmentedControl<T>
        aria-labelledby={legendId}
        value={value}
        onValueChange={(next) => next !== null && onChange(next)}
        className="inline-flex rounded-[6px] border border-line bg-sunken p-0.5"
      >
        {options.map((option) => (
          <SegmentedControlItem
            key={option.value}
            value={option.value}
            className="focus-ring inline-flex h-6 items-center gap-1.5 rounded-[4px] px-3 text-muted hover:text-ink data-checked:bg-surface data-checked:text-ink data-checked:shadow-[0_0_0_1px_var(--line)]"
          >
            {option.label}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </div>
  )
}

const DB_MARKS: Record<DbType, string> = {
  postgres: 'bg-postgres',
  mysql: 'bg-mysql',
  mssql: 'bg-mssql',
  sqlite: 'bg-sqlite'
}

// The small square in a database type's colour.
export function DbMark({
  type,
  className = ''
}: {
  type: DbType
  className?: string
}): React.JSX.Element {
  return (
    <span
      aria-hidden
      className={`inline-block size-2 shrink-0 rounded-[2px] ${DB_MARKS[type]} ${className}`}
    />
  )
}
