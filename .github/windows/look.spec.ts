import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { chooseMenu, connectSqlite, launch, makeDatabase, type TestApp } from '../../e2e/app'

// The installed Susun as it looks and answers on a Windows desktop: pictures of the whole screen, and
// keys pressed through Windows itself, which reach the app's menu as a test's own never do. What it
// finds is written down (look/said.txt) rather than checked, but for the steps the next ones need.
const OUT = resolve(__dirname, '../../look')

const powershell = (command: string): string =>
  execFileSync('powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8' })

const shoot = (name: string): string =>
  powershell(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$all = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$picture = New-Object System.Drawing.Bitmap $all.Width, $all.Height
[System.Drawing.Graphics]::FromImage($picture).CopyFromScreen(0, 0, 0, 0, $picture.Size)
$picture.Save('${join(OUT, name)}.png')`)

// As SendKeys writes them: ^ is Ctrl, + is Shift, % is Alt.
const press = (keys: string): string =>
  powershell(`Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait('${keys}')`)

const said: string[] = []
function say(line: string): void {
  said.push(line)
  console.log(`LOOK ${line}`)
}

const about = (t: TestApp): Promise<string> =>
  t.app.evaluate(({ app, BrowserWindow, safeStorage, screen }) => {
    const [window] = BrowserWindow.getAllWindows()
    const { size, workAreaSize, scaleFactor } = screen.getPrimaryDisplay()
    return JSON.stringify({
      version: app.getVersion(),
      packaged: app.isPackaged,
      title: window.getTitle(),
      window: window.getBounds(),
      content: window.getContentSize(),
      screen: size,
      workArea: workAreaSize,
      scaleFactor,
      // Whether Windows can encrypt the passwords of saved connections.
      encrypts: safeStorage.isEncryptionAvailable()
    })
  })

test('look', async () => {
  mkdirSync(OUT, { recursive: true })
  const t = await launch()
  const { app, page } = t
  const query = page.locator('.cm-content[contenteditable=true]:visible')
  const menuBar = (): Promise<boolean> =>
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMenuBarVisible())
  try {
    say(await about(t))
    say(`font: ${await page.evaluate(() => getComputedStyle(document.body).fontFamily)}`)
    await page.waitForTimeout(1500)
    shoot('01-start')

    await connectSqlite(page, makeDatabase(t.dir))
    await page.getByRole('treeitem', { name: /^books/ }).dblclick()
    await expect(page.getByRole('gridcell', { name: 'Kindred' })).toBeVisible()
    shoot('02-table')

    // Focus emulation (e2e/app.ts) hides from the page whether Windows gave it the focus.
    say(
      `the window has the focus: ${await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused())}`
    )
    press('^t')
    await page.waitForTimeout(800)
    say(`Ctrl+T: ${await query.count()} query editors`)
    if (!(await query.count())) await chooseMenu(app, 'New Query')
    await query.click()
    press('select 6 * 7 as answer')
    press('^{ENTER}')
    await page.waitForTimeout(1500)
    say(`typed: ${await query.innerText()}`)
    say(`Ctrl+Enter: ${await page.getByRole('gridcell', { name: '42' }).count()} answers`)
    shoot('03-query')

    press('+%f')
    await page.waitForTimeout(1500)
    say(`Shift+Alt+F: ${JSON.stringify(await query.innerText())}`)

    press('^p')
    await page.waitForTimeout(800)
    say(`Ctrl+P: ${await page.getByRole('dialog', { name: 'Command palette' }).count()} palettes`)
    shoot('04-palette')
    press('{ESC}')

    await page.getByRole('treeitem', { name: /^books/ }).click()
    press('+{F10}')
    await page.waitForTimeout(800)
    say(`Shift+F10 on a table: ${await page.getByRole('menu').count()} menus`)
    shoot('05-table-menu')
    press('{ESC}')

    await page.getByRole('treeitem', { name: /^books/ }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: /^ER Diagram/ }).click()
    await expect(page.getByRole('group', { name: 'ER diagram' })).toBeVisible()
    await page.waitForTimeout(500)
    shoot('06-diagram')

    // Windows' own Open dialog.
    press('^o')
    await page.waitForTimeout(3000)
    shoot('07-open')
    press('{ESC}')
    await page.waitForTimeout(800)

    say(`the menu bar shows: ${await menuBar()}`)
    press('%')
    await page.waitForTimeout(800)
    say(`after Alt: ${await menuBar()}`)
    press('f')
    await page.waitForTimeout(800)
    shoot('08-menu')
    press('{ESC}{ESC}')
    await page.waitForTimeout(500)

    const windows = app.windows().length
    press('^,')
    await page.waitForTimeout(2500)
    say(`Ctrl+,: ${app.windows().length - windows} windows more`)
    if (app.windows().length === windows) {
      const opened = app.waitForEvent('window')
      await chooseMenu(app, 'Settings…')
      await opened
    }
    await page.waitForTimeout(1000)
    shoot('09-settings')
    await app.evaluate(({ nativeTheme }) => {
      nativeTheme.themeSource = 'dark'
    })
    // Playwright answers for the system's theme until it is told not to.
    for (const window of app.windows()) await window.emulateMedia({ colorScheme: null })
    await page.waitForTimeout(800)
    shoot('10-dark-settings')
    press('^w')
    await page.waitForTimeout(1000)
    say(`Ctrl+W in Settings: ${app.windows().length - windows} windows more`)
    shoot('11-dark')
  } finally {
    writeFileSync(join(OUT, 'said.txt'), said.join('\n'))
    await t.close()
  }
})
