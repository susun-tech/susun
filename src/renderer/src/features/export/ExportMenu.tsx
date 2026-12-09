import { EXPORT_FORMATS, EXPORT_LABELS, type ExportFormat } from '@shared/export'
import { Button } from '@renderer/components/ui'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@renderer/components/ui-sdk/menu'

// The formats as menu items, for a menu of their own or a submenu.
export function ExportItems({
  onExport
}: {
  onExport: (format: ExportFormat) => void
}): React.JSX.Element {
  return (
    <>
      {EXPORT_FORMATS.map((format) => (
        <MenuItem key={format} onSelect={() => onExport(format)}>
          {EXPORT_LABELS[format]}…
        </MenuItem>
      ))}
    </>
  )
}

// An Export button whose menu picks the format. `tooltip` says which rows it exports.
export function ExportMenu({
  tooltip,
  disabled,
  onExport
}: {
  tooltip: string
  disabled?: boolean
  onExport: (format: ExportFormat) => void
}): React.JSX.Element {
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button title={tooltip} disabled={disabled}>
            Export
          </Button>
        }
      />
      <MenuContent align="end" aria-label="Export as">
        <ExportItems onExport={onExport} />
      </MenuContent>
    </Menu>
  )
}
