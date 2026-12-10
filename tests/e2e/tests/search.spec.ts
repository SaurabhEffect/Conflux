import { call, editor, expect, pageIdOf, pageList, test, typeAtEnd, workspaceIdOf, type App, type Person } from './helpers'

async function newPageWith(person: Person, title: string, text: string) {
  const before = pageIdOf(person.page)
  await person.page.getByRole('button', { name: 'New page' }).click()
  await expect.poll(() => pageIdOf(person.page)).not.toBe(before)
  await expect(person.page.getByLabel('Page title')).toHaveValue('')
  await person.page.getByLabel('Page title').fill(title)
  await typeAtEnd(person.page, text)
  return pageIdOf(person.page)
}

const searchable = (person: Person, term: string) =>
  expect.poll(async () => ((await call(person.page, 'GET', `/api/search?q=${encodeURIComponent(term)}`)).body.results ?? []).length).toBeGreaterThan(0)

const open = (person: Person) => person.page.keyboard.press('Control+k')
const palette = (person: Person) => person.page.getByRole('dialog', { name: 'Search' })

test.describe('search', () => {
  test('finds a page by what is written in it and opens it from the keyboard', async ({ app }: { app: App }) => {
    const ana = await app.signUp('Ana')
    const id = await newPageWith(ana, 'Trip notes', 'Remember the marmot whistle on the glacier.')
    await ana.page.getByRole('link', { name: 'Welcome to Conflux' }).click()
    await expect(editor(ana.page)).toContainText('This page is live')
    await searchable(ana, 'marmot whistle')

    await open(ana)
    await expect(palette(ana)).toBeVisible()
    await palette(ana).getByRole('combobox', { name: 'Search pages' }).fill('whistle marmot')
    const result = palette(ana).getByRole('option', { name: /Trip notes/ })
    await expect(result).toBeVisible()
    await expect(result.locator('mark').first()).toBeVisible()

    await ana.page.keyboard.press('Enter')
    await expect(palette(ana)).toHaveCount(0)
    await expect.poll(() => pageIdOf(ana.page)).toBe(id)
    await expect(editor(ana.page)).toContainText('marmot whistle')
    await expect(pageList(ana.page).getByRole('link', { name: 'Trip notes' })).toHaveAttribute('aria-current', 'page')
  })

  test('also finds titles and text in Hindi and Hinglish', async ({ app }: { app: App }) => {
    const ana = await app.signUp('Ana')
    await newPageWith(ana, 'Chai plan', 'kal subah ki chai बनाओ aur namkeen laao')
    await searchable(ana, 'बनाओ')

    await ana.page.getByRole('button', { name: /^Search/ }).click()
    await palette(ana).getByRole('combobox', { name: 'Search pages' }).fill('बनाओ')
    await expect(palette(ana).getByRole('option', { name: /Chai plan/ })).toBeVisible()
    await palette(ana).getByRole('combobox', { name: 'Search pages' }).fill('chai')
    await expect(palette(ana).getByRole('option', { name: /Chai plan/ })).toBeVisible()
  })

  test('never shows pages from workspaces you are not in', async ({ app }: { app: App }) => {
    const ana = await app.signUp('Ana')
    await newPageWith(ana, 'Secret plans', 'the pineapple codeword is zanzibar')
    await searchable(ana, 'zanzibar')

    const eve = await app.signUp('Eve')
    expect(workspaceIdOf(eve.page)).not.toBe(workspaceIdOf(ana.page))
    expect((await call(eve.page, 'GET', '/api/search?q=zanzibar')).body.results).toEqual([])
    await open(eve)
    await palette(eve).getByRole('combobox', { name: 'Search pages' }).fill('zanzibar')
    await expect(palette(eve).getByText('No page matches')).toBeVisible()
  })
})
