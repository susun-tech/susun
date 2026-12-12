import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { LINE_STYLES, type LineStyle } from '@renderer/features/diagram/model'

// The side panels beside the main area, with their default and minimum widths in pixels.
export const SIDE_PANELS = {
  // The saved connections, on the connect screen.
  connections: { width: 256, min: 180 },
  // The workspace's left side: the activity bar and its view (tables, saved queries, history).
  sidebar: { width: 288, min: 216 },
  row: { width: 288, min: 200 },
  // The AI chat, at the workspace's right edge.
  chat: { width: 360, min: 280 }
}

export type SidePanelId = keyof typeof SIDE_PANELS

type Widths = Record<SidePanelId, number>

const DEFAULT_WIDTHS = Object.fromEntries(
  Object.entries(SIDE_PANELS).map(([id, panel]) => [id, panel.width])
) as Widths

// What the sidebar shows, chosen in its activity bar.
export type SidebarView = 'tables' | 'objects' | 'saved' | 'history' | 'ai'

const SIDEBAR_VIEWS: SidebarView[] = ['tables', 'objects', 'saved', 'history', 'ai']

interface LayoutState {
  widths: Widths
  sidebarView: SidebarView
  // How ER diagrams draw their lines.
  diagramLines: LineStyle
  setWidth: (id: SidePanelId, width: number) => void
  setSidebarView: (view: SidebarView) => void
  setDiagramLines: (style: LineStyle) => void
}

// The side panels' widths as last dragged, and other choices about how the window looks, kept in
// localStorage between launches.
export const useLayout = create<LayoutState>()(
  persist(
    (set) => ({
      widths: DEFAULT_WIDTHS,
      sidebarView: 'tables',
      diagramLines: 'angled',
      setWidth: (id, width) => set((s) => ({ widths: { ...s.widths, [id]: width } })),
      setSidebarView: (sidebarView) => set({ sidebarView }),
      setDiagramLines: (diagramLines) => set({ diagramLines })
    }),
    {
      name: 'susun-layout',
      partialize: (s) => ({
        widths: s.widths,
        sidebarView: s.sidebarView,
        diagramLines: s.diagramLines
      }),
      // Takes the saved widths that are numbers and a known view, keeping the defaults for the rest
      // (such as a panel added since they were saved).
      merge: (saved, current) => {
        const {
          widths: savedWidths,
          sidebarView,
          diagramLines
        } = (saved as
          | { widths?: Record<string, unknown>; sidebarView?: unknown; diagramLines?: unknown }
          | undefined) ?? {}
        const widths = { ...current.widths }
        for (const id of Object.keys(widths) as SidePanelId[]) {
          const width = savedWidths?.[id]
          if (typeof width === 'number' && Number.isFinite(width)) widths[id] = width
        }
        const view = SIDEBAR_VIEWS.find((v) => v === sidebarView) ?? current.sidebarView
        const lines = LINE_STYLES.find((l) => l === diagramLines) ?? current.diagramLines
        return { ...current, widths, sidebarView: view, diagramLines: lines }
      }
    }
  )
)
