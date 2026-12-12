// UI SDK's Switch, styled for Susun: the accent when on.
import { Switch as SwitchPart, SwitchThumb } from '@ui-sdk/react/switch'
import type { ComponentProps } from 'react'
import { cn } from '@renderer/lib/utils'

function Switch({
  className,
  ...props
}: Omit<ComponentProps<typeof SwitchPart>, 'children'>): React.JSX.Element {
  return (
    <SwitchPart
      className={cn(
        // The ::after widens what a click can hit, beyond the small switch. Whole pixels, so the
        // 16px thumb sits in an even 1px ring wherever the switch falls between device pixels.
        'focus-ring relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full border border-transparent transition-colors after:absolute after:-inset-x-3 after:-inset-y-2 data-checked:bg-accent data-unchecked:bg-line data-disabled:opacity-50',
        className
      )}
      {...props}
    >
      <SwitchThumb className="pointer-events-none block size-4 rounded-full bg-white shadow-sm transition-transform data-checked:translate-x-[calc(100%-2px)] data-checked:bg-on-accent" />
    </SwitchPart>
  )
}

export { Switch }
