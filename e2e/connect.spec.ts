import { expect, test } from '@playwright/test'
import { launch, tooltip, type TestApp } from './app'

let t: TestApp
test.beforeAll(async () => {
  t = await launch()
})
test.afterAll(async () => {
  await t.close()
})

test('the Type dropdown lists the databases and changes the form', async () => {
  const { page } = t
  const type = page.getByRole('combobox', { name: 'Type' })
  await expect(type).toHaveText(/PostgreSQL/)
  await expect(page.getByLabel('Port')).toHaveValue('5432')

  await type.click()
  const options = page.getByRole('option')
  await expect(options).toHaveText(['PostgreSQL', 'MySQL', 'SQL Server', 'SQLite'])
  await page.getByRole('option', { name: 'MySQL' }).click()
  await expect(options).toHaveCount(0)
  await expect(type).toHaveText(/MySQL/)
  await expect(page.getByLabel('Port')).toHaveValue('3306')

  // The keyboard works too: open with Enter, move down, choose with Enter.
  await type.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('option', { name: 'SQLite' })).toBeVisible()
  // From MySQL, past SQL Server.
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(type).toHaveText(/SQLite/)
  await expect(page.getByPlaceholder('/path/to/database.db')).toBeVisible()
  await expect(page.getByLabel('Port')).toHaveCount(0)

  // Escape closes the list without choosing.
  await type.click()
  await expect(page.getByRole('option', { name: 'PostgreSQL' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('option')).toHaveCount(0)
  await expect(type).toHaveText(/SQLite/)
})

test('the SSL control picks a mode and explains it', async () => {
  const { page } = t
  await page.getByRole('combobox', { name: 'Type' }).click()
  await page.getByRole('option', { name: 'PostgreSQL' }).click()

  const radio = (name: string): ReturnType<typeof page.getByRole> =>
    page.getByRole('radio', { name, exact: true })
  await expect(radio('Off')).toBeChecked()
  await expect(page.getByText('Not encrypted.', { exact: false })).toBeVisible()

  await page.getByText('Verify', { exact: true }).click()
  await expect(radio('Verify')).toBeChecked()
  await expect(radio('Off')).not.toBeChecked()
  await expect(
    page.getByText('certificate and host name are checked', { exact: false })
  ).toBeVisible()

  // Arrow keys move the choice, as in any radio group.
  await radio('Verify').focus()
  await page.keyboard.press('ArrowLeft')
  await expect(radio('Require')).toBeChecked()
})

test('the password field shows and hides its text', async () => {
  const { page } = t
  const password = page.getByLabel('Password', { exact: true })
  await password.fill('secret')
  await expect(password).toHaveAttribute('type', 'password')
  const show = page.getByRole('button', { name: 'Show password' })
  // Its tooltip says what it does.
  await show.hover()
  await expect(tooltip(page)).toHaveText('Show password')
  await show.click()
  await expect(password).toHaveAttribute('type', 'text')
  await expect(page.getByRole('button', { name: 'Hide password' })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
})

test('AI access is not allowed on a server connection until an account is chosen', async () => {
  const { page } = t
  const type = page.getByRole('combobox', { name: 'Type' })
  await type.click()
  await page.getByRole('option', { name: 'PostgreSQL' }).click()
  await page.getByRole('textbox', { name: 'User' }).fill('owner')

  const ai = page.getByRole('combobox', { name: 'AI access uses' })
  await expect(ai).toHaveText(/Not allowed/)
  await expect(page.getByText('AI apps can’t read this database.')).toBeVisible()
  await ai.click()
  await expect(page.getByRole('option')).toHaveText([
    'Not allowed',
    'owner',
    'The account you’re connected as'
  ])
  await page.getByRole('option', { name: 'owner' }).click()
  await expect(ai).toHaveText(/owner/)
  await expect(page.getByText(/Choose one that can only read/)).toBeVisible()

  // A SQLite file has no accounts.
  await type.click()
  await page.getByRole('option', { name: 'SQLite' }).click()
  await expect(ai).toHaveCount(0)
  await page.getByRole('textbox', { name: 'User' }).or(type).first().waitFor()
})
