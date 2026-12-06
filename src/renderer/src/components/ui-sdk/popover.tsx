// UI SDK's Popover, styled for Susun: a small panel beside its trigger, which Escape or a press
// outside closes.
import {
  Popover as PopoverRoot,
  PopoverClose,
  PopoverContent as PopoverContentPart,
  PopoverDescription as PopoverDescriptionPart,
  PopoverTitle as PopoverTitlePart,
  PopoverTrigger
} from '@ui-sdk/react/popover'
import type { ComponentProps } from 'react'
import { cn } from '@renderer/lib/utils'

// The panel renders at the end of the page rather than beside its trigger, as the menus do.
function Popover({
  container = document.body,
  ...props
}: ComponentProps<typeof PopoverRoot>): React.JSX.Element {
  return <PopoverRoot container={container} {...props} />
}

function PopoverContent({
  className,
  sideOffset = 6,
  ...props
}: ComponentProps<typeof PopoverContentPart>): React.JSX.Element {
  return (
    <PopoverContentPart
      sideOffset={sideOffset}
      // No display utility: a closed popover is hidden by the browser's own rule, which any
      // `display` would override. Lay its content out in an element inside it.
      className={cn(
        'w-72 rounded-[6px] border-0 bg-surface p-3 text-[13px] text-ink shadow-md ring-1 ring-line outline-none app-no-drag',
        className
      )}
      {...props}
    />
  )
}

function PopoverTitle({
  className,
  ...props
}: ComponentProps<typeof PopoverTitlePart>): React.JSX.Element {
  return <PopoverTitlePart className={cn('font-semibold', className)} {...props} />
}

function PopoverDescription({
  className,
  ...props
}: ComponentProps<typeof PopoverDescriptionPart>): React.JSX.Element {
  return (
    <PopoverDescriptionPart className={cn('mt-1 text-[12px] text-muted', className)} {...props} />
  )
}

export { Popover, PopoverClose, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger }
