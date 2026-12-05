// UI SDK's Tooltip, styled for Susun. Tooltips group on their own: once one is open, or was a
// moment ago, the next opens at once.
import {
  Tooltip as TooltipRoot,
  TooltipContent as TooltipContentPart,
  TooltipTrigger
} from '@ui-sdk/react/tooltip'
import type { ComponentProps } from 'react'
import { cn } from '@renderer/lib/utils'

// The first tooltip waits this long, rather than UI SDK's 600ms. Its content renders at the end of
// the page, not in place beside its trigger, where its (hidden) text would join that of whatever
// holds the trigger: a field's <label> would name the field with it.
function Tooltip({
  delay = 400,
  container = document.body,
  ...props
}: ComponentProps<typeof TooltipRoot>): React.JSX.Element {
  return <TooltipRoot delay={delay} container={container} {...props} />
}

function TooltipContent({
  className,
  ...props
}: ComponentProps<typeof TooltipContentPart>): React.JSX.Element {
  return (
    <TooltipContentPart
      // No display utility: the content stays in the page while closed, hidden by the browser's
      // rule for a closed popover, which any `display` would override.
      className={cn(
        'w-fit max-w-xs rounded-[4px] bg-ink px-2 py-1 text-[12px] text-surface app-no-drag',
        className
      )}
      {...props}
    />
  )
}

export { Tooltip, TooltipContent, TooltipTrigger }
