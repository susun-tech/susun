// UI SDK's Command, styled for Susun: a search field over a list of 28px items that stays open,
// like Select's list. The field keeps the keyboard focus; arrow keys move the highlight.
import {
  Command,
  CommandGroup,
  CommandGroupLabel as CommandGroupLabelPart,
  CommandInput as CommandInputPart,
  CommandItem as CommandItemPart,
  CommandList as CommandListPart
} from '@ui-sdk/react/command'
import type { ComponentProps } from 'react'
import { cn } from '@renderer/lib/utils'

function CommandInput({
  className,
  ...props
}: ComponentProps<typeof CommandInputPart>): React.JSX.Element {
  return (
    <CommandInputPart
      spellCheck={false}
      className={cn(
        'h-full min-w-0 flex-1 bg-transparent text-[14px] text-ink outline-hidden placeholder:text-muted/70',
        className
      )}
      {...props}
    />
  )
}

function CommandList({
  className,
  ...props
}: ComponentProps<typeof CommandListPart>): React.JSX.Element {
  return (
    <CommandListPart
      className={cn('max-h-[min(364px,60vh)] overflow-x-hidden overflow-y-auto p-1', className)}
      {...props}
    />
  )
}

function CommandGroupLabel({
  className,
  ...props
}: ComponentProps<typeof CommandGroupLabelPart>): React.JSX.Element {
  return (
    <CommandGroupLabelPart
      className={cn('px-2 pt-2 pb-1 text-[12px] text-muted select-none', className)}
      {...props}
    />
  )
}

function CommandItem({
  className,
  ...props
}: ComponentProps<typeof CommandItemPart>): React.JSX.Element {
  return (
    <CommandItemPart
      className={cn(
        'h-7 w-full items-center gap-2 rounded-[4px] px-2 text-[13px] whitespace-nowrap outline-hidden select-none data-disabled:opacity-50 data-highlighted:bg-ink/10',
        className
      )}
      // Not a class: an item the search hides is hidden by the browser's rule for `hidden`,
      // which a `display` utility would override.
      style={{ display: props.hidden ? undefined : 'flex' }}
      {...props}
    />
  )
}

export { Command, CommandGroup, CommandGroupLabel, CommandInput, CommandItem, CommandList }
