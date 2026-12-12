// UI SDK's Autocomplete, styled for Susun: a text field whose suggestions fill it in, though any
// text is allowed, with a list below it of 28px items, like Select's.
import {
  Autocomplete as AutocompleteRoot,
  AutocompleteContent as AutocompleteContentPart,
  AutocompleteInput as AutocompleteInputPart,
  AutocompleteItem as AutocompleteItemPart,
  AutocompleteList,
  AutocompleteTrigger as AutocompleteTriggerPart
} from '@ui-sdk/react/autocomplete'
import type { ComponentProps } from 'react'
import { ChevronDownIcon } from 'lucide-react'
import { cn } from '@renderer/lib/utils'

// The list renders at the end of the page rather than beside its field, as Select's does.
function Autocomplete({
  container = document.body,
  ...props
}: ComponentProps<typeof AutocompleteRoot>): React.JSX.Element {
  return <AutocompleteRoot container={container} {...props} />
}

function AutocompleteInput({
  className,
  ...props
}: ComponentProps<typeof AutocompleteInputPart>): React.JSX.Element {
  return (
    <AutocompleteInputPart
      spellCheck={false}
      className={cn(
        'focus-ring h-7 w-full min-w-0 rounded-[5px] border border-line bg-surface px-2 text-ink placeholder:text-muted/70 disabled:opacity-50',
        className
      )}
      {...props}
    />
  )
}

// A chevron button inside the field's right end, which opens the list without typing.
function AutocompleteTrigger({
  className,
  ...props
}: Omit<ComponentProps<typeof AutocompleteTriggerPart>, 'children'>): React.JSX.Element {
  return (
    <AutocompleteTriggerPart
      className={cn(
        'absolute inset-y-0 right-0 flex w-6 items-center justify-center text-muted disabled:opacity-50',
        className
      )}
      {...props}
    >
      <ChevronDownIcon className="pointer-events-none size-4" />
    </AutocompleteTriggerPart>
  )
}

function AutocompleteContent({
  className,
  sideOffset = 4,
  children,
  ...props
}: ComponentProps<typeof AutocompleteContentPart>): React.JSX.Element {
  return (
    <AutocompleteContentPart
      sideOffset={sideOffset}
      className={cn(
        'max-h-(--available-height) w-(--anchor-width) min-w-36 overflow-x-hidden overflow-y-auto rounded-[6px] border-0 bg-surface p-1 text-ink shadow-md ring-1 ring-line app-no-drag',
        className
      )}
      {...props}
    >
      <AutocompleteList>{children}</AutocompleteList>
    </AutocompleteContentPart>
  )
}

function AutocompleteItem({
  className,
  ...props
}: ComponentProps<typeof AutocompleteItemPart>): React.JSX.Element {
  return (
    <AutocompleteItemPart
      className={cn(
        'flex h-7 w-full items-center rounded-[4px] px-2 text-[13px] whitespace-nowrap outline-hidden select-none data-highlighted:bg-ink/10 data-disabled:opacity-50',
        className
      )}
      {...props}
    />
  )
}

export {
  Autocomplete,
  AutocompleteContent,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteTrigger
}
