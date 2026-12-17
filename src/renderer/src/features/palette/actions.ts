// Carries out what was chosen in the command palette, each through the function its button or
// menu item calls, so the palette can't do it differently.
import { runCommand } from '@renderer/commands'
import { tabAction } from '@renderer/features/query/editors'
import { openListedFile } from '@renderer/features/query/files'
import { erDiagram, viewData, viewStructure } from '@renderer/features/sidebar/tableActions'
import { disconnect, editConnection } from '@renderer/features/workspace/connection'
import { focusPaneContent } from '@renderer/features/workspace/shortcuts'
import { useLayout } from '@renderer/store/layout'
import { focusedTab, useTabs } from '@renderer/store/tabs'
import type { PaletteCommand, PaletteTarget } from './entries'

async function command(id: PaletteCommand): Promise<void> {
  const tabs = useTabs.getState()
  const tab = focusedTab(tabs)
  switch (id) {
    case 'new-query':
    case 'open':
    case 'save':
    case 'save-as':
    case 'close-tab':
    case 'reformat':
      return runCommand(id)
    case 'settings':
      return window.api.app.openSettings()
    case 'run':
    case 'preview':
      if (tab) tabAction(tab.id, id)
      return
    case 'split-right':
      if (!tab) return
      tabs.split(tab.id, 'right')
      focusPaneContent(useTabs.getState().focusedPaneId)
      return
    case 'maximize':
      tabs.toggleMaximize(tabs.focusedPaneId)
      return
    case 'table-data':
    case 'table-structure':
    case 'table-diagram': {
      if (tab?.type !== 'table' || tab.creating) return
      const table = { ...tab.table, type: 'table' as const }
      if (id === 'table-data') viewData(table)
      else if (id === 'table-structure') viewStructure(table)
      else erDiagram(table)
      return
    }
    case 'show-tables':
    case 'show-objects':
    case 'show-saved':
    case 'show-history':
    case 'show-ai':
      useLayout.getState().setSidebarView(id.slice(5) as 'tables')
      return
    case 'server-tools':
      tabs.openServer()
      return
    case 'edit-connection':
      return editConnection()
    case 'disconnect':
      return disconnect()
  }
}

export async function carryOut(target: PaletteTarget): Promise<void> {
  switch (target.kind) {
    case 'command':
      return command(target.id)
    case 'tab':
      useTabs.getState().activate(target.tabId)
      focusPaneContent(useTabs.getState().focusedPaneId)
      return
    case 'table':
      viewData(target.table)
      return
    case 'file':
      return openListedFile(target.path)
  }
}
