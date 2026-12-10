import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, describe, it } from 'node:test'
import { LIMITS } from '@conflux/shared'
import { eq } from 'drizzle-orm'
import { comments } from '../src/db/schema'
import { Client, makeTeam, openDoc, startTestServer, waitFor, type Team, type TestServer } from './helpers'

let server: TestServer

before(async () => {
  server = await startTestServer()
})
after(async () => {
  await server.close()
})

const base = (team: Team) => `/api/pages/${team.pageId}/comments`
const start = (client: Client, team: Team, body = 'Is this right?', quote = 'some words') =>
  client.post(base(team), { id: randomUUID(), body, quote })
const threads = async (client: Client, team: Team) => (await client.get(base(team))).body.threads as Array<any>

describe('comments', () => {
  it('starts a thread on a piece of text, and everyone with access can read it', async () => {
    const team = await makeTeam(server)
    const id = randomUUID()
    const made = await team.editor.post(base(team), { id, body: '  Is this right?  ', quote: 'the   quoted\ntext' })
    assert.equal(made.status, 201)
    assert.equal(made.body.id, id)
    assert.equal(made.body.body, 'Is this right?')
    assert.equal(made.body.quote, 'the quoted text')
    assert.equal(made.body.author.displayName, 'Eddie Editor')
    assert.equal(made.body.resolvedAt, null)
    assert.deepEqual(made.body.replies, [])
    for (const reader of [team.owner, team.editor, team.viewer]) assert.deepEqual((await threads(reader, team)).map((t) => t.id), [id])
  })

  it('lets editors and owners reply, in order, and viewers only read', async () => {
    const team = await makeTeam(server)
    const thread = (await start(team.editor, team)).body
    const url = `${base(team)}/${thread.id}/replies`
    assert.equal((await team.owner.post(url, { body: 'Yes' })).status, 201)
    assert.equal((await team.editor.post(url, { body: 'Thanks' })).status, 201)
    assert.equal((await team.viewer.post(url, { body: 'Can I?' })).status, 403)
    const [seen] = await threads(team.viewer, team)
    assert.deepEqual(seen.replies.map((r: { body: string }) => r.body), ['Yes', 'Thanks'])
    assert.equal(seen.replies[0].author.displayName, 'Olive Owner')
    assert.equal((await start(team.viewer, team)).status, 403)
  })

  it('resolves and reopens a thread, for editors and owners only', async () => {
    const team = await makeTeam(server)
    const thread = (await start(team.editor, team)).body
    const url = `${base(team)}/${thread.id}`
    assert.equal((await team.viewer.patch(url, { resolved: true })).status, 403)
    const done = await team.owner.patch(url, { resolved: true })
    assert.equal(done.status, 200)
    assert.ok(done.body.resolvedAt)
    assert.ok(done.body.resolvedBy)
    assert.ok((await threads(team.viewer, team))[0].resolvedAt)
    const open = await team.editor.patch(url, { resolved: false })
    assert.equal(open.body.resolvedAt, null)
    assert.equal(open.body.resolvedBy, null)
  })

  it('lets people delete their own comments, and owners anyone’s', async () => {
    const team = await makeTeam(server)
    const thread = (await start(team.editor, team)).body
    const reply = (await team.owner.post(`${base(team)}/${thread.id}/replies`, { body: 'owner reply' })).body
    assert.equal((await team.editor.delete(`${base(team)}/${reply.id}`)).status, 403)
    assert.equal((await team.viewer.delete(`${base(team)}/${reply.id}`)).status, 403)
    assert.equal((await team.owner.delete(`${base(team)}/${reply.id}`)).status, 204)
    assert.equal((await team.owner.delete(`${base(team)}/${reply.id}`)).status, 404)
    assert.equal((await team.editor.delete(`${base(team)}/${thread.id}`)).status, 204)
    assert.deepEqual(await threads(team.owner, team), [])
  })

  it('removes the replies together with their thread', async () => {
    const team = await makeTeam(server)
    const thread = (await start(team.editor, team)).body
    await team.owner.post(`${base(team)}/${thread.id}/replies`, { body: 'one' })
    await team.owner.delete(`${base(team)}/${thread.id}`)
    const left = await server.db.select().from(comments)
    assert.equal(left.filter((row) => row.pageId === team.pageId).length, 0)
  })

  it('keeps comments inside their page and workspace', async () => {
    const team = await makeTeam(server)
    const other = await team.owner.createPage(team.ws, 'Another page')
    const thread = (await start(team.owner, team)).body
    assert.equal((await team.owner.post(`/api/pages/${other.id}/comments/${thread.id}/replies`, { body: 'wrong page' })).status, 404)
    assert.equal((await team.owner.patch(`/api/pages/${other.id}/comments/${thread.id}`, { resolved: true })).status, 404)
    assert.equal((await team.owner.delete(`/api/pages/${other.id}/comments/${thread.id}`)).status, 404)
    assert.deepEqual((await team.owner.get(`/api/pages/${other.id}/comments`)).body.threads, [])

    const stranger = new Client(server)
    await stranger.signup('Stranger')
    assert.equal((await stranger.get(base(team))).status, 404)
    assert.equal((await start(stranger, team)).status, 404)
    assert.equal((await stranger.post(`${base(team)}/${thread.id}/replies`, { body: 'hi' })).status, 404)
    assert.equal((await stranger.patch(`${base(team)}/${thread.id}`, { resolved: true })).status, 404)
    assert.equal((await stranger.delete(`${base(team)}/${thread.id}`)).status, 404)
    assert.equal((await new Client(server).get(base(team))).status, 401)
    assert.equal((await threads(team.owner, team)).length, 1)
  })

  it('answers 404 once the page is deleted', async () => {
    const team = await makeTeam(server)
    const page = await team.owner.createPage(team.ws, 'Short-lived')
    await team.owner.delete(`/api/pages/${page.id}`)
    assert.equal((await team.owner.get(`/api/pages/${page.id}/comments`)).status, 404)
    assert.equal((await team.owner.post(`/api/pages/${page.id}/comments`, { id: randomUUID(), body: 'x', quote: 'y' })).status, 404)
  })

  it('refuses a reused id, empty text, long text and unknown fields', async () => {
    const team = await makeTeam(server)
    const first = (await start(team.owner, team)).body
    assert.equal((await team.owner.post(base(team), { id: first.id, body: 'again', quote: 'q' })).status, 409)
    assert.equal((await team.owner.post(base(team), { id: randomUUID(), body: '   ', quote: 'q' })).status, 400)
    assert.equal((await team.owner.post(base(team), { id: randomUUID(), body: 'x'.repeat(LIMITS.commentBodyMax + 1), quote: 'q' })).status, 400)
    assert.equal((await team.owner.post(base(team), { id: 'nope', body: 'x', quote: 'q' })).status, 400)
    assert.equal((await team.owner.post(base(team), { id: randomUUID(), body: 'x', quote: 'q', resolved: true })).status, 400)
    assert.equal((await team.owner.post(base(team), { id: randomUUID(), body: 'bad\u0000text', quote: 'q' })).status, 400)
    const long = await team.owner.post(base(team), { id: randomUUID(), body: 'x', quote: 'q'.repeat(LIMITS.commentQuoteMax + 50) })
    assert.equal(long.body.quote.length, LIMITS.commentQuoteMax)
  })

  it('keeps line breaks in a comment and stores markup as plain text', async () => {
    const team = await makeTeam(server)
    const made = await start(team.owner, team, 'line one\r\n\r\n\r\n\r\nline two <img src=x onerror=alert(1)>')
    assert.equal(made.body.body, 'line one\n\nline two <img src=x onerror=alert(1)>')
  })

  it('stops at the number of threads a page may have, and replies a thread may have', async () => {
    const team = await makeTeam(server)
    await server.db.insert(comments).values(
      Array.from({ length: LIMITS.threadsPerPage }, (_, i) => ({ id: randomUUID(), pageId: team.pageId, body: `t${i}`, quote: '' })),
    )
    const refused = await start(team.owner, team)
    assert.equal(refused.status, 403)
    assert.equal(refused.body.error.code, 'quota_exceeded')

    const roomy = await makeTeam(server)
    const thread = (await start(roomy.owner, roomy)).body
    await server.db.insert(comments).values(
      Array.from({ length: LIMITS.repliesPerThread }, (_, i) => ({ id: randomUUID(), pageId: roomy.pageId, parentId: thread.id, body: `r${i}`, quote: '' })),
    )
    assert.equal((await roomy.owner.post(`${base(roomy)}/${thread.id}/replies`, { body: 'one too many' })).status, 403)
  })

  it('tells everybody who has the page open that the comments changed, and nobody else', async () => {
    const team = await makeTeam(server)
    const other = await team.owner.createPage(team.ws, 'Elsewhere')
    const heard: string[] = []
    const elsewhere: string[] = []
    const viewer = openDoc(server, team.viewer, team.doc)
    const away = openDoc(server, team.viewer, `page.${other.id}`)
    viewer.provider.on('stateless', ({ payload }: { payload: string }) => heard.push(payload))
    away.provider.on('stateless', ({ payload }: { payload: string }) => elsewhere.push(payload))
    await Promise.all([viewer.synced, away.synced])
    const thread = (await start(team.editor, team)).body
    await waitFor(() => heard.length === 1, 3000, 'the viewer to hear about the new thread')
    assert.deepEqual(JSON.parse(heard[0]), { type: 'comments' })
    await team.owner.post(`${base(team)}/${thread.id}/replies`, { body: 'reply' })
    await team.owner.patch(`${base(team)}/${thread.id}`, { resolved: true })
    await waitFor(() => heard.length === 3, 3000, 'two more notices')
    assert.deepEqual(elsewhere, [])
    viewer.destroy()
    away.destroy()
  })

  it('shows a former member’s comments without a name', async () => {
    const team = await makeTeam(server)
    const made = (await start(team.editor, team)).body
    await server.db.update(comments).set({ authorId: null }).where(eq(comments.pageId, team.pageId))
    const [seen] = await threads(team.owner, team)
    assert.equal(seen.id, made.id)
    assert.equal(seen.author, null)
  })
})
