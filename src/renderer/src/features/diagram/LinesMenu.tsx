import { LinesIcon } from '@renderer/components/icons'
import { IconButton } from '@renderer/components/ui'
import {
  Menu,
  MenuContent,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger
} from '@renderer/components/ui-sdk/menu'
import { useLayout } from '@renderer/store/layout'
import { LINE_STYLES } from './model'

// The header's Lines button: how every diagram's lines are drawn.
export function LinesMenu({ className }: { className?: string }): React.JSX.Element {
  const lineStyle = useLayout((s) => s.diagramLines)
  const setLineStyle = useLayout((s) => s.setDiagramLines)
  return (
    <Menu>
      <MenuTrigger
        render={
          <IconButton label="Lines" tooltip="How the lines are drawn" className={className}>
            <LinesIcon />
          </IconButton>
        }
      />
      <MenuContent align="end" aria-label="Lines">
        <MenuRadioGroup
          value={lineStyle}
          onValueChange={(style) => {
            const chosen = LINE_STYLES.find((l) => l === style)
            if (chosen) setLineStyle(chosen)
          }}
        >
          <MenuRadioItem value="angled" closeOnSelect>
            Right-angled, around tables
          </MenuRadioItem>
          <MenuRadioItem value="curved" closeOnSelect>
            Curved, straight across
          </MenuRadioItem>
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  )
}
