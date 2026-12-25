import { expect, test } from '@playwright/test'
import { connectSqlite, launch, makeDatabase, settingsIn, type TestApp } from './app'

let t: TestApp
test.beforeAll(async () => {
  t = await launch()
})
test.afterAll(async () => {
  await t.close()
})

test('the Settings window turns a setting off and on', async () => {
  const { app, page } = t
  // Settings… in the app menu.
  const opened = app.waitForEvent('window')
  await app.evaluate(({ Menu }) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
      for (const item of items) {
        if (item.label === 'Settings…') return item
        const inner = item.submenu && find(item.submenu.items)
        if (inner) return inner
      }
      return undefined
    }
    find(Menu.getApplicationMenu()?.items ?? [])?.click()
  })
  const settings = await opened

  const ask = settings.getByRole('switch', { name: /Ask to save a query tab’s SQL/ })
  await expect(ask).toBeChecked()
  await ask.click()
  await expect(ask).not.toBeChecked()
  expect(await settingsIn(page)).toMatchObject({
    askToSaveQueries: false
  })

  // Space toggles it from the keyboard.
  await ask.focus()
  await settings.keyboard.press('Space')
  await expect(ask).toBeChecked()
  expect(await settingsIn(page)).toMatchObject({
    askToSaveQueries: true
  })
})

test('the Settings window has a section per tab, and a search that narrows them', async () => {
  // Left open by the test before.
  const settings = t.app.windows().find((w) => w.url().includes('#settings'))
  if (!settings) throw new Error('No Settings window')
  const tabs = settings.getByRole('tablist', { name: 'Sections' }).getByRole('tab')
  await expect(tabs).toHaveText(['Query tabs', 'Updates', 'Usage reports', 'AI access', 'AI chat'])

  await settings.getByRole('tab', { name: 'AI access' }).click()
  await expect(settings.getByRole('switch', { name: /Let AI apps/ })).toBeVisible()
  await settings.keyboard.press('ArrowDown')
  await expect(settings.getByRole('tab', { name: 'AI chat' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  await expect(settings.getByRole('combobox', { name: 'Provider' })).toBeVisible()

  const search = settings.getByRole('searchbox', { name: 'Search settings' })
  await search.fill('telemetry')
  await expect(tabs).toHaveText(['Usage reports'])
  await expect(
    settings.getByRole('switch', { name: /Share anonymous usage reports/ })
  ).toBeVisible()

  // Only the matching settings of a section show.
  await search.fill('capitals')
  await expect(tabs).toHaveText(['Query tabs'])
  await expect(
    settings.getByRole('switch', { name: /Complete keywords in capitals/ })
  ).toBeVisible()
  await expect(settings.getByRole('switch', { name: /Ask to save/ })).toHaveCount(0)

  await search.fill('claude')
  await expect(tabs).toHaveText(['AI access', 'AI chat'])

  await search.fill('nothing like this')
  await expect(tabs).toHaveCount(0)
  await expect(settings.getByText('No settings match “nothing like this”.')).toBeVisible()

  // Escape clears the search.
  await search.press('Escape')
  await expect(search).toHaveValue('')
  await expect(tabs).toHaveCount(5)
})

test('Help > Support Susun… opens the support page in the browser', async () => {
  const url = await t.app.evaluate(({ Menu, shell }) => {
    // Stands in for the system browser.
    let opened = ''
    shell.openExternal = async (target: string): Promise<void> => {
      opened = target
    }
    const help = Menu.getApplicationMenu()?.items.find((item) => item.role === 'help')
    help?.submenu?.items.find((item) => item.label === 'Support Susun…')?.click()
    return opened
  })
  expect(url).toBe('https://ko-fi.com/taufiqdev')
})

// The name macOS's keychain item ("Susun Safe Storage") and the app's data folder take.
test('the app is named Susun', async () => {
  expect(await t.app.evaluate(({ app }) => app.getName())).toBe('Susun')
})

test('Help > Send Feedback… sends what was typed, and says what goes with it', async () => {
  const { app } = t
  // Stands in for susun.tech: keeps what was posted.
  await app.evaluate(({ net }) => {
    const posts: unknown[] = []
    ;(globalThis as unknown as { feedbackPosts: unknown[] }).feedbackPosts = posts
    net.fetch = async (url, init): Promise<Response> => {
      posts.push({ url, body: JSON.parse(init?.body as string) })
      return new Response('{"ok":true}', { status: 200 })
    }
  })
  const opened = app.waitForEvent('window')
  await app.evaluate(({ Menu }) => {
    const help = Menu.getApplicationMenu()?.items.find((item) => item.role === 'help')
    help?.submenu?.items.find((item) => item.label === 'Send Feedback…')?.click()
  })
  const feedback = await opened
  const version = await app.evaluate(({ app }) => app.getVersion())
  await expect(
    feedback.getByText(`Susun’s version (${version}) and your system (${process.platform}-`)
  ).toBeVisible()

  const send = feedback.getByRole('button', { name: 'Send' })
  await expect(send).toBeDisabled()
  // Too short: refused before anything is posted.
  await feedback.getByLabel('What’s on your mind?').fill('Hi')
  await send.click()
  await expect(feedback.getByRole('alert')).toHaveText('Write a little more first.')

  await feedback.getByLabel('What’s on your mind?').fill('The diagram view is lovely.')
  await send.click()
  await expect(feedback.getByRole('status')).toContainText('Your feedback was sent.')
  const posts = await app.evaluate(
    () => (globalThis as unknown as { feedbackPosts: unknown[] }).feedbackPosts
  )
  expect(posts).toEqual([
    {
      url: 'https://susun.tech/api/feedback',
      body: {
        product: 'susun',
        client: 'desktop',
        version,
        platform: `${process.platform}-${process.arch}`,
        message: 'The diagram view is lovely.'
      }
    }
  ])

  const closed = feedback.waitForEvent('close')
  await feedback.getByRole('button', { name: 'Close' }).click()
  await closed
})

test('a Settings button is always in sight, on the connect screen and in a workspace', async () => {
  const { app, page } = t
  const opens = async (): Promise<void> => {
    const opened = app.waitForEvent('window')
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const settings = await opened
    await expect(settings.getByRole('tablist', { name: 'Sections' })).toBeVisible()
    // The window says so too, where it has a title bar.
    const titles = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((window) => window.getTitle())
    )
    expect(titles).toContain('Settings')
    await settings.close()
  }
  const open = app.windows().find((w) => w.url().includes('#settings'))
  await open?.close()
  await opens()
  await connectSqlite(page, makeDatabase(t.dir))
  await opens()
})
