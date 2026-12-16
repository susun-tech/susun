import { useCallback, useMemo, useState } from 'react'
import { countChanges, describeCounts } from '@shared/schemaDiff'
import { ResetLayoutIcon } from '@renderer/components/icons'
import { IconButton, Segmented } from '@renderer/components/ui'
import {
  useTabs,
  type DiagramPreview,
  type DiagramTabChanges,
  type DiagramTabState,
  type PreviewMode
} from '@renderer/store/tabs'
import { Canvas, type DiagramLine } from './Canvas'
import { LinesMenu } from './LinesMenu'
import { layout } from './model'
import { previewModel, previewSize, type PreviewModel } from './preview'
import type { Positions } from './primitive'
import type { DiagramTable } from './TableBox'

const NO_REFERENCES = new Map<string, string[]>()

// The tables with their sizes, and where the layout puts them. Laid out as among the changes,
// where every box is at its tallest, so that nothing moves from one side to another.
function build(
  model: PreviewModel,
  aspect: number
): { tables: DiagramTable[]; lines: DiagramLine[]; positions: Positions } {
  const tables = model.tables.map((t): DiagramTable => {
    const { width, heights } = previewSize(t)
    return {
      id: t.id,
      table: t.table,
      columns: [],
      width,
      height: heights.changes,
      own: false,
      references: NO_REFERENCES,
      preview: { status: t.status, was: t.was, rows: t.rows, heights }
    }
  })
  const lines = model.lines.map((l) => ({ ...l, faint: false }))
  return { tables, lines, positions: Object.fromEntries(layout(tables, lines, aspect)) }
}

// A preview's tab: what a change would do to the tables, as a diagram. Among the changes, what
// it adds is green with a plus, what it removes red with a minus, and what it alters shows both
// values. Before and After show one side each, and going from one to the other plays the change:
// rows open and close, tables and lines come and go. Nothing here changes the database.
export function PreviewTab({
  tab,
  preview
}: {
  tab: DiagramTabState
  preview: DiagramPreview
}): React.JSX.Element {
  const updateDiagram = useTabs((s) => s.updateDiagram)
  // Goes up with Reset layout, which draws the canvas afresh.
  const [layouts, setLayouts] = useState(0)
  const { data, mode } = preview
  const scope = tab.scope
  const model = useMemo(() => previewModel(data, scope), [data, scope])
  const counts = useMemo(() => describeCounts(countChanges(model.diffs)), [model])
  // The pane's shape as the tab opened, which the layout aims for (as DiagramTab's).
  const [aspect, setAspect] = useState<number | null>(null)
  const measure = useCallback((el: HTMLDivElement | null): void => {
    if (el && el.clientHeight > 0) {
      const shape = Math.max(0.6, Math.min(3, el.clientWidth / el.clientHeight))
      setAspect((was) => was ?? shape)
    }
  }, [])
  const built = useMemo(() => aspect !== null && build(model, aspect), [model, aspect])
  const change = (changes: DiagramTabChanges): void => updateDiagram(tab.id, changes)
  const schema = model.tables.some((t) => t.table.schema)

  return (
    <div className="flex h-full flex-col bg-surface">
      <div className="@container flex h-10 shrink-0 items-center gap-3 border-b border-line px-3">
        <h2 className="min-w-0 truncate font-semibold select-text">
          <span className="hidden font-normal text-muted @lg:inline">Preview: </span>
          {preview.of}
        </h2>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Segmented<PreviewMode>
            legend="Show"
            hideLegend
            value={mode}
            options={[
              { value: 'before', label: 'Before' },
              { value: 'changes', label: 'Changes' },
              { value: 'after', label: 'After' }
            ]}
            onChange={(next) => change({ preview: { ...preview, mode: next } })}
          />
          <span className="ml-2">
            <Segmented
              legend="Tables"
              hideLegend
              value={scope}
              options={[
                { value: 'related', label: 'Changed' },
                { value: 'all', label: schema ? 'Whole schema' : 'All tables' }
              ]}
              // Another set of tables is laid out afresh.
              onChange={(next) =>
                change({ scope: next, positions: undefined, viewport: undefined })
              }
            />
          </span>
          <LinesMenu className="ml-2" />
          <IconButton
            label="Reset layout"
            tooltip="Lay the tables out again, and fit them in view"
            onClick={() => {
              change({ positions: undefined, viewport: undefined })
              setLayouts((n) => n + 1)
            }}
          >
            <ResetLayoutIcon />
          </IconButton>
        </div>
      </div>
      <div ref={measure} className="relative min-h-0 flex-1 bg-canvas">
        {built && (
          <Canvas
            key={`${preview.made}:${scope}:${layouts}`}
            tab={tab}
            tables={built.tables}
            lines={built.lines}
            layout={{ ...built.positions, ...tab.positions }}
            mode={mode}
          />
        )}
        <div className="pointer-events-none absolute top-3 left-3 max-w-[calc(100%-1.5rem)] rounded-[6px] border border-line bg-surface px-3 py-1.5 text-[12px] shadow-sm">
          <p role="status" aria-label="What would change" className="truncate font-medium">
            {counts.length ? counts.join(' · ') : 'No table would change'}
          </p>
          <p className="truncate text-muted">{preview.how}</p>
        </div>
      </div>
    </div>
  )
}
