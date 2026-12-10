import { createInviteLink, editor, expect, pageText, test, typeAtEnd, liveStatus, type App, type Person } from './helpers'

async function pair(app: App): Promise<{ ana: Person; ben: Person }> {
  const ana = await app.signUp('Ana')
  const ben = await app.join(await createInviteLink(ana, 'editor'), 'Ben')
  await expect(editor(ben.page)).toContainText('Welcome to Conflux')
  return { ana, ben }
}

const historyButton = (person: Person) => person.page.getByRole('button', { name: 'Version history' })

test.describe('version history', () => {
  test('saves a version, previews it without touching the page, and restores it for everyone watching', async ({ app }) => {
    const { ana, ben } = await pair(app)
    await typeAtEnd(ana.page, ' first draft')
    await expect(editor(ben.page)).toContainText('first draft')

    await historyButton(ana).click()
    const panel = ana.page.getByRole('complementary', { name: 'Version history' })
    await panel.getByPlaceholder('Name it (optional)').fill('Before the rewrite')
    await panel.getByRole('button', { name: 'Save version' }).click()
    await expect(panel.getByRole('button', { name: /Before the rewrite/ })).toBeVisible()

    await typeAtEnd(ana.page, ' second draft')
    await expect(editor(ben.page)).toContainText('second draft')

    await panel.getByRole('button', { name: /Before the rewrite/ }).click()
    const preview = ana.page.getByRole('region', { name: 'Version preview' })
    await expect(preview).toBeVisible()
    await expect(ana.page.getByLabel('Old version of the page')).toContainText('first draft')
    await expect(ana.page.getByLabel('Old version of the page')).not.toContainText('second draft')
    await expect(editor(ben.page)).toContainText('second draft')

    await preview.getByRole('button', { name: 'Restore this version' }).click()
    await expect(preview).toHaveCount(0)

    for (const person of [ana, ben]) {
      await expect.poll(() => pageText(person.page)).toContain('first draft')
      await expect.poll(() => pageText(person.page)).not.toContain('second draft')
      await expect(liveStatus(person.page)).toContainText('Live')
    }
    await expect(panel.getByRole('button', { name: /Before a restore/ })).toBeVisible()

    await typeAtEnd(ben.page, ' and on we go')
    await expect.poll(() => pageText(ana.page)).toContain('and on we go')
  })

  test('a viewer can look at old versions but not save or restore them', async ({ app }) => {
    const ana = await app.signUp('Ana')
    const vera = await app.join(await createInviteLink(ana, 'viewer'), 'Vera')
    await expect(editor(vera.page)).toContainText('Welcome to Conflux')
    await typeAtEnd(ana.page, ' kept')
    await historyButton(ana).click()
    await ana.page.getByRole('complementary', { name: 'Version history' }).getByRole('button', { name: 'Save version' }).click()

    await historyButton(vera).click()
    const panel = vera.page.getByRole('complementary', { name: 'Version history' })
    await expect(panel.getByRole('button', { name: 'Save version' })).toHaveCount(0)
    await panel.getByRole('button', { name: /Saved version/ }).click()
    await expect(vera.page.getByRole('region', { name: 'Version preview' })).toBeVisible()
    await expect(vera.page.getByRole('button', { name: 'Restore this version' })).toHaveCount(0)
  })
})
