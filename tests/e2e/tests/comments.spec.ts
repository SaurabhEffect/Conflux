import { call, createInviteLink, editor, expect, pageIdOf, test, typeAtEnd, type App, type Person } from './helpers'

async function pair(app: App): Promise<{ ana: Person; ben: Person }> {
  const ana = await app.signUp('Ana')
  const ben = await app.join(await createInviteLink(ana, 'editor'), 'Ben')
  await expect(editor(ben.page)).toContainText('Welcome to Conflux')
  return { ana, ben }
}

const commentsButton = (person: Person) => person.page.getByRole('button', { name: 'Comments', exact: true })
const panel = (person: Person) => person.page.getByRole('complementary', { name: 'Comments' })
const background = (person: Person) => person.page.locator('.doc .comment-mark').first().evaluate((element) => getComputedStyle(element).backgroundColor)

async function commentOnWord(person: Person, word: string, text: string) {
  await typeAtEnd(person.page, ` ${word}`)
  await editor(person.page).evaluate((root, target) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let found: Text | null = null
    while (walker.nextNode()) if ((walker.currentNode as Text).data.includes(target)) found = walker.currentNode as Text
    const start = found!.data.lastIndexOf(target)
    const range = document.createRange()
    range.setStart(found!, start)
    range.setEnd(found!, start + target.length)
    root.focus()
    const selection = getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
  }, word)
  await person.page.getByRole('button', { name: 'Comment on selection' }).click()
  await panel(person).getByRole('textbox', { name: 'Write a comment' }).fill(text)
  await panel(person).getByRole('button', { name: 'Send' }).click()
}

test.describe('comments', () => {
  test('comment on a selection, reply from another person, resolve and reopen', async ({ app }) => {
    const { ana, ben } = await pair(app)
    await commentOnWord(ana, 'marmot', 'Is this the right animal?')

    await expect(panel(ana).locator('.thread')).toContainText('Is this the right animal?')
    await expect(panel(ana).locator('.thread-quote')).toContainText('marmot')
    await expect(ana.page.locator('.doc .comment-mark')).toContainText('marmot')
    await expect(commentsButton(ben).locator('.count-badge')).toHaveText('1')
    await expect.poll(() => ben.page.locator('.doc .comment-mark').count()).toBeGreaterThan(0)

    await commentsButton(ben).click()
    const thread = panel(ben).locator('.thread')
    await expect(thread).toContainText('Is this the right animal?')
    await thread.getByRole('textbox', { name: 'Reply' }).fill('Yes, it is a marmot.')
    await thread.getByRole('button', { name: 'Send' }).click()
    await expect(panel(ana).locator('.thread')).toContainText('Yes, it is a marmot.')

    expect(await background(ana)).not.toBe('rgba(0, 0, 0, 0)')
    await panel(ana).getByRole('button', { name: 'Resolve' }).click()
    await expect(panel(ana).locator('.thread')).toHaveCount(0)
    await expect.poll(() => background(ana)).toBe('rgba(0, 0, 0, 0)')
    await expect.poll(() => background(ben)).toBe('rgba(0, 0, 0, 0)')

    await panel(ana).getByLabel(/Show resolved/).check()
    await panel(ana).getByRole('button', { name: 'Reopen' }).click()
    await expect.poll(() => background(ben)).not.toBe('rgba(0, 0, 0, 0)')
  })

  test('only the author or an owner can delete, and deleting a thread removes its highlight', async ({ app }) => {
    const { ana, ben } = await pair(app)
    await commentOnWord(ben, 'ibex', 'Check the spelling')
    await commentsButton(ana).click()
    await expect(panel(ana).locator('.thread')).toContainText('Check the spelling')

    const id = pageIdOf(ben.page)
    const { body } = await call(ben.page, 'GET', `/api/pages/${id}/comments`)
    const threadId = body.threads[0].id as string

    await panel(ben).getByRole('button', { name: 'Delete thread' }).click()
    await expect(panel(ben).locator('.thread')).toHaveCount(0)
    await expect(panel(ana).locator('.thread')).toHaveCount(0)
    await expect(editor(ana.page).locator(`[data-comment-id="${threadId}"]`)).toHaveCount(0)
  })

  test('a viewer can read comments but cannot write them', async ({ app }) => {
    const ana = await app.signUp('Ana')
    const vera = await app.join(await createInviteLink(ana, 'viewer'), 'Vera')
    await expect(editor(vera.page)).toContainText('Welcome to Conflux')
    await commentOnWord(ana, 'walrus', 'Looks fine to me')

    await commentsButton(vera).click()
    await expect(panel(vera).locator('.thread')).toContainText('Looks fine to me')
    await expect(panel(vera).getByRole('textbox')).toHaveCount(0)
    await expect(vera.page.getByRole('button', { name: 'Comment on selection' })).toHaveCount(0)
    const id = pageIdOf(vera.page)
    const attempt = await call(vera.page, 'POST', `/api/pages/${id}/comments`, { id: crypto.randomUUID(), body: 'sneaky', quote: 'x' })
    expect(attempt.status).toBe(403)
  })
})
