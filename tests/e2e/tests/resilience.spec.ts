import { controlSync, createInviteLink, editor, expect, liveStatus, pageText, test, typeAtEnd, type App, type Person } from './helpers'

async function pair(app: App): Promise<{ ana: Person; ben: Person }> {
  const ana = await app.signUp('Ana')
  const ben = await app.join(await createInviteLink(ana, 'editor'), 'Ben')
  await expect(editor(ben.page)).toContainText('Welcome to Conflux')
  return { ana, ben }
}

const words = (prefix: string) => Array.from({ length: 25 }, (_, index) => `${prefix}${index}`)

test.describe('working without a connection', () => {
  test('two people type about 100 characters each while offline and nothing is lost when they come back', async ({ app }) => {
    const { ana, ben } = await pair(app)
    const anaSync = await controlSync(ana.page)
    const benSync = await controlSync(ben.page)

    await Promise.all([anaSync.offline(), benSync.offline()])
    await expect(ana.page.getByRole('status').filter({ hasText: 'You are offline' })).toBeVisible()
    await expect(liveStatus(ben.page)).not.toContainText('Live')

    const anaWords = words('ana')
    const benWords = words('ben')
    await typeAtEnd(ana.page, ` ${anaWords.join(' ')}`)
    await typeAtEnd(ben.page, ` ${benWords.join(' ')}`)
    await expect(ana.page.getByRole('status').filter({ hasText: 'waiting to sync' })).toBeVisible()
    expect(await pageText(ana.page)).not.toContain('ben0')

    anaSync.online()
    benSync.online()
    for (const person of [ana, ben]) {
      await expect(liveStatus(person.page)).toContainText('Live', { timeout: 30_000 })
      await expect.poll(async () => {
        const text = await pageText(person.page)
        return [...anaWords, ...benWords].filter((word) => !text.includes(word))
      }).toEqual([])
    }
    await expect(ana.page.getByRole('status').filter({ hasText: 'You are offline' })).toHaveCount(0)
    await expect.poll(async () => (await pageText(ana.page)) === (await pageText(ben.page))).toBe(true)
  })

  test('what you typed while the connection was down is still there after a reload, and reaches everyone later', async ({ app }) => {
    const { ana, ben } = await pair(app)
    const sync = await controlSync(ana.page)

    await sync.offline()
    await typeAtEnd(ana.page, ' written in the tunnel')
    await expect(editor(ben.page)).not.toContainText('written in the tunnel')

    await ana.page.waitForTimeout(750)
    await ana.page.reload()
    await expect(editor(ana.page)).toContainText('written in the tunnel')
    await expect(editor(ben.page)).not.toContainText('written in the tunnel')

    sync.online()
    await ana.page.reload()
    await expect(editor(ben.page)).toContainText('written in the tunnel', { timeout: 30_000 })
    await expect(editor(ana.page)).toContainText('written in the tunnel')
  })
})
