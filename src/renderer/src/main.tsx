import './assets/main.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { AllCommunityModule, ModuleRegistry } from 'ag-grid-community'
import App from './App'
import { listenForAgent } from './features/agent/actions'
import { listenForChat } from './features/chat/chat'
import { listenForCommands } from './commands'
import { listenForExports } from './features/export/exports'
import { listenForImports } from './features/import/imports'
import { FeedbackWindow } from './features/feedback/FeedbackWindow'
import { SettingsWindow } from './features/settings/SettingsWindow'
import { FRAMELESS } from './platform'
import { followTabs } from './store/kept'
import { useSession } from './store/session'
import { followUpdates } from './store/updates'

ModuleRegistry.registerModules([AllCommunityModule])
if (FRAMELESS) document.documentElement.dataset.frameless = ''

// The Settings and Send Feedback windows load this page too, with #settings (or #settings/<section>)
// and #feedback.
const page =
  location.hash === '#settings' || location.hash.startsWith('#settings/') ? (
    <SettingsWindow />
  ) : location.hash === '#feedback' ? (
    <FeedbackWindow />
  ) : null
if (!page) {
  listenForCommands()
  listenForAgent()
  listenForChat()
  listenForExports()
  listenForImports()
  followTabs(() => useSession.getState().session)
}
followUpdates()

createRoot(document.getElementById('root')!).render(<StrictMode>{page ?? <App />}</StrictMode>)
