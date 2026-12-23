// UI SDK's Dialog, styled for Susun: a panel in the middle of the window over a dimmed page,
// which Escape closes. It opens and closes with no animation, as the menus do.
import {
  Dialog as DialogRoot,
  DialogBackdrop,
  DialogClose,
  DialogContent as DialogContentPart,
  DialogDescription as DialogDescriptionPart,
  DialogTitle as DialogTitlePart
} from '@ui-sdk/react/dialog'
import type { ComponentProps } from 'react'
import { cn } from '@renderer/lib/utils'

function Dialog(props: ComponentProps<typeof DialogRoot>): React.JSX.Element {
  return <DialogRoot {...props} />
}

// The content and the shade behind it. A popup inside (a select's list) must render into the
// content, not the page, or the dialog would make it inert: give it `container`.
// The browser puts a backdrop the size of the window behind the content, which would take after its
// app-no-drag and stop the top band from dragging the window for as long as the dialog is open
// (`initial` clears it; Chromium takes `none` to mean the element's own).
function DialogContent({
  className,
  ...props
}: ComponentProps<typeof DialogContentPart>): React.JSX.Element {
  return (
    <>
      <DialogBackdrop className="fixed inset-0 bg-black/30" />
      <DialogContentPart
        className={cn(
          'fixed top-1/2 left-1/2 max-h-[85vh] w-[min(720px,calc(100vw-48px))] -translate-x-1/2 -translate-y-1/2 rounded-[8px] border-0 bg-surface p-0 text-[13px] text-ink shadow-xl ring-1 ring-line outline-none app-no-drag backdrop:[-webkit-app-region:initial]',
          className
        )}
        {...props}
      />
    </>
  )
}

function DialogTitle({
  className,
  ...props
}: ComponentProps<typeof DialogTitlePart>): React.JSX.Element {
  return <DialogTitlePart className={cn('text-[15px] font-semibold', className)} {...props} />
}

function DialogDescription({
  className,
  ...props
}: ComponentProps<typeof DialogDescriptionPart>): React.JSX.Element {
  return (
    <DialogDescriptionPart className={cn('mt-1 text-[12px] text-muted', className)} {...props} />
  )
}

export { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle }
