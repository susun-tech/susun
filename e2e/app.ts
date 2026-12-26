import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page
} from '@playwright/test'
import type { Api } from '@shared/api'
import type { Settings } from '@shared/types'

const ROOT = resolve(__dirname, '..')
const BACKGROUND = join(__dirname, 'background.cjs')

// macOS's own sqlite3; another on the PATH (like Android's) may be older.
const SQLITE3 = process.platform === 'darwin' ? '/usr/bin/sqlite3' : 'sqlite3'

export interface TestApp {
  app: ElectronApplication
  page: Page
  dir: string
  close: () => Promise<void>
}

// The packaged app's executable, where `electron-builder --dir` leaves it for this machine, or an
// installed copy's, which SUSUN_E2E_APP names.
function packagedApp(): string {
  if (process.env.SUSUN_E2E_APP) return process.env.SUSUN_E2E_APP
  const arch = process.arch
  const file =
    process.platform === 'darwin'
      ? `${arch === 'x64' ? 'mac' : `mac-${arch}`}/Susun.app/Contents/MacOS/Susun`
      : process.platform === 'win32'
        ? `${arch === 'x64' ? 'win' : `win-${arch}`}-unpacked/susun.exe`
        : `${arch === 'x64' ? 'linux' : `linux-${arch}`}-unpacked/susun`
  const path = join(ROOT, 'dist', file)
  if (!existsSync(path)) throw new Error(`No packaged app at ${path}: run pnpm build:unpack first`)
  return path
}

// Starts the app on a scratch user-data folder and the mock keychain, so saved connections and
// settings never touch the real ones. It is the built app (out/, run by the Electron in
// node_modules), or the packaged one when playwright.packaged.config.ts sets SUSUN_E2E_PACKAGED.
// Its windows are kept out of sight (background.cjs) unless Playwright was given --headed.
// `env` adds to the app's environment. `again` is an earlier launch's `dir`, to start a copy that
// was closed (not with `close`, which deletes it) on the same data.
export async function launch(env: Record<string, string> = {}, again?: string): Promise<TestApp> {
  // The temp folder by its full name: Windows may give a short one (RUNNER~1).
  const dir = again ?? mkdtempSync(join(realpathSync.native(tmpdir()), 'susun-e2e-'))
  const packaged = Boolean(process.env.SUSUN_E2E_PACKAGED)
  const background = test.info().project.use.headless !== false
  const app = await electron.launch({
    ...(packaged ? { executablePath: packagedApp() } : {}),
    args: [
      ...(packaged ? [] : [...(background ? ['-r', BACKGROUND] : []), ROOT]),
      `--user-data-dir=${join(dir, 'user-data')}`,
      '--use-mock-keychain',
      // A window behind others gets no animation frames, which leaves popups half-closed.
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling'
    ],
    cwd: ROOT,
    env: { ...(process.env as Record<string, string>), ...env }
  })
  // The packaged app takes no `-r`, so its first window may show for a moment.
  if (packaged && background) {
    await app.evaluate((_electron, file) => {
      process.getBuiltinModule('module').createRequire(file)(file)
    }, BACKGROUND)
  }
  const page = await app.firstWindow()
  // Losing OS focus (another app coming forward during a run) would close menus and editors.
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  return {
    app,
    page,
    dir,
    close: async () => {
      // A test that ends with unsaved work (or fails part way) would otherwise leave the save
      // question on screen while closing.
      await dontSave(app).catch(() => {})
      await app.close()
      // Windows holds on to the app's files for a moment after it has gone.
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
  }
}

// From now on, the app's question about saving unsaved tabs is answered Don't Save; any other
// message box goes on as it was.
async function dontSave(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ dialog }) => {
    const ask = dialog.showMessageBox.bind(dialog)
    dialog.showMessageBox = (async (...args: Parameters<typeof dialog.showMessageBox>) => {
      const options = args.at(-1) as { buttons?: string[] }
      const discard = options.buttons?.indexOf('Don’t Save') ?? -1
      if (discard >= 0) return { response: discard, checkboxChecked: false }
      return ask(...args)
    }) as typeof dialog.showMessageBox
  })
}

// Runs SQL on a SQLite file with another program than the app, and returns what it printed. It
// waits its turn, as the app does, should the app be writing to the file just then. On Windows
// sqlite3 ends its lines with a carriage return too.
export function sqlite(file: string, sql: string): string {
  const args = ['-cmd', '.timeout 5000', file, sql]
  return execFileSync(SQLITE3, args, { encoding: 'utf8' }).replaceAll('\r\n', '\n').trim()
}

// A small SQLite database: authors, their books (with a foreign key) and a view. `more` is SQL to
// run after that.
export function makeDatabase(dir: string, more = ''): string {
  const file = join(dir, 'library.db')
  sqlite(
    file,
    `create table authors (id integer primary key, name text not null);
     create table books (id integer primary key, title text, author_id integer references authors(id));
     create view titles as select title from books;
     insert into authors (name) values ('Ursula K. Le Guin'), ('Octavia E. Butler');
     insert into books (title, author_id) values ('The Dispossessed', 1), ('Kindred', 2), ('Lilith''s Brood', 2);
     ${more}`
  )
  return file
}

// Fills the connect form for a SQLite file and connects.
export async function connectSqlite(page: Page, file: string): Promise<void> {
  await page.getByRole('combobox', { name: 'Type' }).click()
  await page.getByRole('option', { name: 'SQLite' }).click()
  await page.getByPlaceholder('/path/to/database.db').fill(file)
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await page.getByRole('button', { name: /^Connection: / }).waitFor()
}

// The open tooltip. (Found by its part name: not every tooltip library gives it the tooltip role.)
export function tooltip(page: Page): Locator {
  return page.locator('[data-slot="tooltip-content"]:visible')
}

// Waits for a window to close. The app closes one as it answers, but a test hears of the closing
// and of the answer by different ways, so the answer may come a few milliseconds sooner.
export async function expectClosed(window: Page, message?: string): Promise<void> {
  await expect.poll(() => window.isClosed(), { message }).toBe(true)
}

// Presses a button that may close its window. The window can be gone before the click is reported
// done, which Playwright then calls a failure: it was pressed all the same, and what came of it is
// for the test to check.
export async function pressIn(window: Page, name: string): Promise<void> {
  await window
    .getByRole('button', { name, exact: true })
    .click()
    .catch((err: Error) => {
      const pressed = err.message.includes('performing click action')
      if (!pressed || !err.message.includes('has been closed')) throw err
    })
}

// The app's settings, read through the page's window.api.
export function settingsIn(page: Page): Promise<Settings> {
  return page.evaluate(() => (window as unknown as { api: Api }).api.settings.get())
}

// Chooses an item of the app menu by its label, as a click on it would: Electron calls an item's
// click with the window it was chosen in. (A menu's shortcut can't be pressed from a test: the
// keys a test sends go to the page, never to the system's menu.)
export async function chooseMenu(app: ElectronApplication, label: string): Promise<void> {
  await app.evaluate(({ BrowserWindow, Menu }, label) => {
    type Item = Electron.MenuItem
    const find = (items: Item[]): Item | undefined => {
      for (const item of items) {
        if (item.label === label) return item
        const inside = item.submenu ? find(item.submenu.items) : undefined
        if (inside) return inside
      }
      return undefined
    }
    const item = find(Menu.getApplicationMenu()?.items ?? [])
    if (!item) throw new Error(`no menu item ${label}`)
    const click = item.click as unknown as (event: object, window: unknown) => void
    click({}, BrowserWindow.getAllWindows()[0])
  }, label)
}

const WM_QUERYENDSESSION = 0x11

// Asks the app's oldest window whether Windows may shut down, and says what it answered: on Windows
// with the message Windows itself sends, elsewhere with the event Electron makes of that.
export async function mayShutDown(app: ElectronApplication): Promise<boolean> {
  if (process.platform !== 'win32') {
    return app.evaluate(({ BrowserWindow }) => {
      let may = true
      const event = { reasons: ['shutdown'], preventDefault: () => (may = false) }
      const oldest = BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id)[0]
      ;(oldest as NodeJS.EventEmitter).emit('query-session-end', event)
      return may
    })
  }
  const handle = await app.evaluate(({ BrowserWindow }) => {
    const oldest = BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id)[0]
    return oldest.getNativeWindowHandle().readBigUInt64LE().toString()
  })
  const script = `$ProgressPreference = 'SilentlyContinue'
Add-Type -Namespace Susun -Name Messages -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr SendMessageTimeoutW(
  IntPtr window, uint message, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr answer);
'@
$answer = [IntPtr]::Zero
$sent = [Susun.Messages]::SendMessageTimeoutW([IntPtr]${handle}, ${WM_QUERYENDSESSION}, [IntPtr]::Zero, [IntPtr]::Zero, 0, 10000, [ref]$answer)
if ($sent -eq [IntPtr]::Zero) { 'no answer' } else { "answered $answer" }`
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const args = ['-NoProfile', '-EncodedCommand', encoded]
  const said = execFileSync('powershell', args, { encoding: 'utf8' }).trim()
  if (said !== 'answered 0' && said !== 'answered 1') throw new Error(`Susun gave ${said}`)
  return said === 'answered 1'
}
