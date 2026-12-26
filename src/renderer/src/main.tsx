import './assets/main.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { AllCommunityModule, ModuleRegistry } from 'ag-grid-community'
import App from './App'
import { listenForAgent } from './features/agent/actions'
import { ChangeWindow } from './features/change/ChangeWindow'
import { listenForChat } from './features/chat/chat'
import { listenForCommands } from './commands'
import { listenForExports } from './features/export/exports'
import { listenForImports } from './features/import/imports'
import { FeedbackWindow } from './features/feedback/FeedbackWindow'
import { SettingsWindow } from './features/settings/SettingsWindow'
import { followUnsaved } from './features/workspace/closing'
import { FRAMELESS } from './platform'
import { followTabs } from './store/kept'
import { useSession } from './store/session'
import { followUpdates } from './store/updates'

ModuleRegistry.registerModules([AllCommunityModule])
if (FRAMELESS) document.documentElement.dataset.frameless = ''

// The other windows load this page too: Settings with #settings (or #settings/<section>), Send
// Feedback with #feedback, and one that asks about a change an AI wants to make with #change.
const page =
  location.hash === '#settings' || location.hash.startsWith('#settings/') ? (
    <SettingsWindow />
  ) : location.hash === '#feedback' ? (
    <FeedbackWindow />
  ) : location.hash === '#change' ? (
    <ChangeWindow />
  ) : null
if (!page) {
  listenForCommands()
  listenForAgent()
  listenForChat()
  listenForExports()
  listenForImports()
  followTabs(() => useSession.getState().session)
  followUnsaved()
}
followUpdates()

createRoot(document.getElementById('root')!).render(<StrictMode>{page ?? <App />}</StrictMode>)
