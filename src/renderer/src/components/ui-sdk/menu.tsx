// UI SDK's Menu, styled for Susun. One set of parts serves both kinds of menu: a MenuTrigger
// opens it from a button (the connection bar's menu), a MenuContextTrigger on a right-click (a
// table's, a tab's, a cell's). An item runs its `onSelect`, from the pointer or the keyboard.
import {
  Menu as MenuRoot,
  MenuContent as MenuContentPart,
  MenuContextTrigger as MenuContextTriggerPart,
  MenuGroup,
  MenuGroupLabel as MenuGroupLabelPart,
  MenuItem as MenuItemPart,
  MenuItemIcon,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem as MenuRadioItemPart,
  MenuSeparator as MenuSeparatorPart,
  MenuShortcut as MenuShortcutPart,
  MenuSub,
  MenuSubContent as MenuSubContentPart,
  MenuSubTrigger as MenuSubTriggerPart,
  MenuTrigger
} from '@ui-sdk/react/menu'
import type { ComponentProps, ReactNode } from 'react'
import { CheckIcon, ChevronRightIcon } from 'lucide-react'
import { cn } from '@renderer/lib/utils'

// The list: in the top layer, over the page (and over the macOS title band, which would
// otherwise take its clicks).
const CONTENT =
  'max-h-(--available-height) min-w-56 overflow-x-hidden overflow-y-auto rounded-[6px] border-0 bg-surface p-1 text-ink shadow-md ring-1 ring-line outline-none app-no-drag'

// An item, a submenu's trigger or a radio item: 28px rows of 13px text, an ink tint where the
// pointer or the arrow keys are.
const ITEM =
  "relative flex h-7 items-center gap-1.5 rounded-[4px] px-2 text-[13px] outline-hidden select-none data-highlighted:bg-ink/10 data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"

// The list renders at the end of the page rather than beside its trigger, so it never sits inside
// a tree, tab list or label (whose name would take in its text) while open.
function Menu({
  container = document.body,
  ...props
}: ComponentProps<typeof MenuRoot>): React.JSX.Element {
  return <MenuRoot container={container} {...props} />
}

function MenuContent({
  className,
  sideOffset = 4,
  ...props
}: ComponentProps<typeof MenuContentPart>): React.JSX.Element {
  return <MenuContentPart sideOffset={sideOffset} className={cn(CONTENT, className)} {...props} />
}

// A right-click area. `select-none` so a long press or right-click doesn't select its text.
function MenuContextTrigger({
  className,
  ...props
}: ComponentProps<typeof MenuContextTriggerPart>): React.JSX.Element {
  return <MenuContextTriggerPart className={cn('select-none', className)} {...props} />
}

// `destructive` (Drop, Truncate) is in the danger colour.
function MenuItem({
  className,
  ...props
}: ComponentProps<typeof MenuItemPart>): React.JSX.Element | null {
  return (
    <MenuItemPart
      className={cn(
        ITEM,
        'data-destructive:text-danger data-destructive:data-highlighted:bg-danger/10',
        className
      )}
      {...props}
    />
  )
}

// The keys of the item's `shortcut`, at its right.
function MenuShortcut({
  className,
  ...props
}: ComponentProps<typeof MenuShortcutPart>): React.JSX.Element | null {
  return (
    <MenuShortcutPart className={cn('ml-auto pl-4 text-xs text-muted', className)} {...props} />
  )
}

function MenuSeparator({
  className,
  ...props
}: ComponentProps<typeof MenuSeparatorPart>): React.JSX.Element | null {
  return <MenuSeparatorPart className={cn('-mx-1 my-1 h-px bg-line', className)} {...props} />
}

function MenuGroupLabel({
  className,
  ...props
}: ComponentProps<typeof MenuGroupLabelPart>): React.JSX.Element | null {
  return (
    <MenuGroupLabelPart
      className={cn('px-2 pt-1.5 pb-1 text-[11px] text-muted', className)}
      {...props}
    />
  )
}

function MenuSubTrigger({
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof MenuSubTriggerPart>, 'children'> & {
  children?: ReactNode
}): React.JSX.Element | null {
  return (
    <MenuSubTriggerPart className={cn(ITEM, 'data-open:bg-ink/10', className)} {...props}>
      {children}
      <ChevronRightIcon className="ml-auto" />
    </MenuSubTriggerPart>
  )
}

function MenuSubContent({
  className,
  ...props
}: ComponentProps<typeof MenuSubContentPart>): React.JSX.Element {
  return <MenuSubContentPart className={cn(CONTENT, 'shadow-lg', className)} {...props} />
}

// A choice among others (the account to switch to), with a check on the chosen one.
function MenuRadioItem({
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof MenuRadioItemPart>, 'children'> & {
  children?: ReactNode
}): React.JSX.Element {
  return (
    <MenuRadioItemPart className={cn(ITEM, 'pr-8', className)} {...props}>
      {children}
      <MenuItemIndicator className="pointer-events-none absolute right-2 flex">
        <CheckIcon />
      </MenuItemIndicator>
    </MenuRadioItemPart>
  )
}

export {
  Menu,
  MenuContent,
  MenuContextTrigger,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemIcon,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger
}
