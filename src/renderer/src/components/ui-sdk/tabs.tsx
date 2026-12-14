// UI SDK's Tabs, styled for Susun as a column of sections beside their panel (the Settings window's
// sidebar): give `Tabs` `orientation="vertical"`, so the Up and Down arrows move between them.
import {
  Tabs,
  TabsList as TabsListPart,
  TabsPanel as TabsPanelPart,
  TabsTab as TabsTabPart
} from '@ui-sdk/react/tabs'
import type { ComponentProps } from 'react'
import { cn } from '@renderer/lib/utils'

function TabsList({ className, ...props }: ComponentProps<typeof TabsListPart>): React.JSX.Element {
  return <TabsListPart className={cn('flex flex-col gap-px', className)} {...props} />
}

function TabsTab({ className, ...props }: ComponentProps<typeof TabsTabPart>): React.JSX.Element {
  return (
    <TabsTabPart
      className={cn(
        'focus-ring flex h-7 items-center gap-2 rounded-[5px] px-2 text-left text-ink hover:bg-ink/5 data-selected:bg-ink/10',
        className
      )}
      {...props}
    />
  )
}

function TabsPanel({
  className,
  ...props
}: ComponentProps<typeof TabsPanelPart>): React.JSX.Element {
  return <TabsPanelPart className={cn('outline-none', className)} {...props} />
}

export { Tabs, TabsList, TabsPanel, TabsTab }
