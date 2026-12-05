// UI SDK's Select, styled for Susun: a 28px trigger with a chevron, and a list below it of 28px
// items, the chosen one checked. Give `Select` its `items` (value and label) so the trigger
// shows the label before the list has ever opened.
import {
  Select as SelectRoot,
  SelectContent as SelectContentPart,
  SelectItem as SelectItemPart,
  SelectItemIcon,
  SelectItemIndicator,
  SelectTrigger as SelectTriggerPart,
  SelectValue as SelectValuePart,
  SelectValueIcon
} from '@ui-sdk/react/select'
import type { ComponentProps, ReactNode } from 'react'
import { CheckIcon, ChevronDownIcon } from 'lucide-react'
import { cn } from '@renderer/lib/utils'

// The list renders at the end of the page rather than beside its trigger, so it never sits inside
// a label (whose name would take in its options' text) while open.
function Select<T = string>({
  container = document.body,
  ...props
}: ComponentProps<typeof SelectRoot<T>>): React.JSX.Element {
  return <SelectRoot<T> container={container} {...props} />
}

function SelectTrigger({
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof SelectTriggerPart>, 'children'> & {
  children?: ReactNode
}): React.JSX.Element {
  return (
    <SelectTriggerPart
      className={cn(
        'focus-ring flex h-7 w-fit items-center justify-between gap-1.5 rounded-[5px] border border-line bg-surface pr-1.5 pl-2 text-[13px] whitespace-nowrap select-none disabled:opacity-50 data-placeholder:text-muted',
        className
      )}
      {...props}
    >
      {children}
      <ChevronDownIcon className="pointer-events-none size-4 shrink-0 text-muted" />
    </SelectTriggerPart>
  )
}

function SelectValue({
  className,
  ...props
}: ComponentProps<typeof SelectValuePart>): React.JSX.Element {
  return (
    <SelectValuePart className={cn('min-w-0 flex-1 truncate text-left', className)} {...props} />
  )
}

function SelectContent({
  className,
  sideOffset = 4,
  ...props
}: ComponentProps<typeof SelectContentPart>): React.JSX.Element {
  return (
    <SelectContentPart
      sideOffset={sideOffset}
      className={cn(
        'max-h-(--available-height) w-(--anchor-width) min-w-36 overflow-x-hidden overflow-y-auto rounded-[6px] border-0 bg-surface p-1 text-ink shadow-md ring-1 ring-line app-no-drag',
        className
      )}
      {...props}
    />
  )
}

function SelectItem({
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof SelectItemPart>, 'children'> & {
  children?: ReactNode
}): React.ReactNode {
  return (
    <SelectItemPart
      className={cn(
        "relative flex h-7 w-full items-center gap-1.5 rounded-[4px] pr-8 pl-2 text-[13px] whitespace-nowrap outline-hidden select-none data-highlighted:bg-ink/10 data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      {children}
      <SelectItemIndicator className="pointer-events-none absolute right-2 flex size-4 items-center justify-center">
        <CheckIcon />
      </SelectItemIndicator>
    </SelectItemPart>
  )
}

export {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIcon,
  SelectTrigger,
  SelectValue,
  SelectValueIcon
}
