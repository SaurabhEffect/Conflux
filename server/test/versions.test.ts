import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { LIMITS, PAGE_TEXT_FIELD } from '@conflux/shared'
import { eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { pageVersions, pages } from '../src/db/schema'
import { Client, makeTeam, openDoc, paragraphsOf, startTestServer, untilUnloaded, waitFor, writeParagraph, type TestServer } from './helpers'

let server: TestServer

before(async () => {
  server = await startTestServer({ patch: (config) => ({ ...config, versionIntervalMs: 300 }) })
})
after(async () => {
  await server.close()
})

const save = (client: Client, pageId: string, label = '') => client.post(`/api/pages/${pageId}/versions`, { label })
const list = async (client: Client, pageId: string) => (await client.get(`/api/pages/${pageId}/versions`)).body.versions as Array<{ id: string; kind: string; label: string; author: { displayName: string } | null }>
const texts = (peer: ReturnType<typeof openDoc>) => paragraphsOf(peer).join('|')

describe('version history', () => {
  it('saves a version of what is on the page right now, even before it has been written to the database', async () => {
    const team = await makeTeam(server)
    const peer = openDoc(server, team.editor, team.doc)
    await peer.synced
    writeParagraph(peer, 'draft one')
    await waitFor(() => server.sync.pageState(team.pageId) !== null && Y.encodeStateAsUpdate(peer.doc).byteLength === server.sync.pageState(team.pageId)!.byteLength)
    const reply = await save(team.editor, team.pageId, 'Before the exam')
    assert.equal(reply.status, 201)
    assert.equal(reply.body.label, 'Before the exam')
    assert.equal(reply.body.kind, 'manual')
    assert.equal(reply.body.author.displayName, 'Eddie Editor')
    const detail = await team.owner.get(`/api/pages/${team.pageId}/versions/${reply.body.id}`)
    assert.equal(detail.status, 200)
    const copy = new Y.Doc()
    Y.applyUpdate(copy, new Uint8Array(Buffer.from(detail.body.state, 'base64')))
    assert.match(copy.getXmlFragment(PAGE_TEXT_FIELD).toString(), /draft one/)
    peer.destroy()
  })

  it('lets everyone read the list, but only editors and owners save', async () => {
    const team = await makeTeam(server)
    assert.equal((await save(team.owner, team.pageId, 'Owner')).status, 201)
    assert.equal((await save(team.editor, team.pageId, 'Editor')).status, 201)
    assert.equal((await save(team.viewer, team.pageId, 'Viewer')).status, 403)
    const seen = await list(team.viewer, team.pageId)
    assert.deepEqual(seen.map((v) => v.label), ['Editor', 'Owner'])
    assert.equal((await team.viewer.get(`/api/pages/${team.pageId}/versions/${seen[0].id}`)).status, 200)
  })

  it('keeps strangers out of every version route', async () => {
    const team = await makeTeam(server)
    const stranger = new Client(server)
    await stranger.signup('Stranger')
    const made = await save(team.owner, team.pageId, 'Private')
    const base = `/api/pages/${team.pageId}/versions`
    assert.equal((await stranger.get(base)).status, 404)
    assert.equal((await stranger.get(`${base}/${made.body.id}`)).status, 404)
    assert.equal((await save(stranger, team.pageId)).status, 404)
    assert.equal((await stranger.post(`${base}/${made.body.id}/restore`, {})).status, 404)
    assert.equal((await new Client(server).get(base)).status, 401)
  })

  it('does not mix up pages: a version id only works on its own page', async () => {
    const team = await makeTeam(server)
    const other = await team.owner.createPage(team.ws, 'Other')
    const made = await save(team.owner, team.pageId)
    assert.equal((await team.owner.get(`/api/pages/${other.id}/versions/${made.body.id}`)).status, 404)
    assert.equal((await team.owner.post(`/api/pages/${other.id}/versions/${made.body.id}/restore`, {})).status, 404)
    assert.equal((await team.owner.get(`/api/pages/${team.pageId}/versions/not-an-id`)).status, 404)
  })

  it('restores an older version as a new edit: a second person watching sees it live and stays connected', async () => {
    const team = await makeTeam(server)
    const owner = openDoc(server, team.owner, team.doc)
    const watcher = openDoc(server, team.editor, team.doc)
    await Promise.all([owner.synced, watcher.synced])
    writeParagraph(owner, 'the good version')
    await waitFor(() => texts(watcher).includes('the good version'))
    const good = await save(team.owner, team.pageId, 'Good')
    writeParagraph(watcher, 'then somebody broke it')
    await waitFor(() => texts(owner).includes('broke it'))

    const restored = await team.owner.post(`/api/pages/${team.pageId}/versions/${good.body.id}/restore`, {})
    assert.equal(restored.status, 200)
    await waitFor(() => !texts(watcher).includes('broke it') && !texts(owner).includes('broke it'), 5000, 'both people to see the restored page')
    assert.match(texts(watcher), /the good version/)
    assert.equal(texts(watcher), texts(owner))
    assert.deepEqual(watcher.closes, [])
    assert.deepEqual(owner.closes, [])
    assert.equal(watcher.provider.isAuthenticated, true)

    const kinds = (await list(team.owner, team.pageId)).map((v) => v.kind)
    assert.ok(kinds.includes('before_restore'), 'the page as it was before the restore is kept, so a restore can be undone')

    writeParagraph(watcher, 'typing still works')
    await waitFor(() => texts(owner).includes('typing still works'))
    owner.destroy()
    watcher.destroy()
  })

  it('can restore a page nobody has open, and writes the result to the database', async () => {
    const team = await makeTeam(server)
    const peer = openDoc(server, team.owner, team.doc)
    await peer.synced
    writeParagraph(peer, 'original')
    await waitFor(() => server.sync.pageState(team.pageId) !== null)
    const made = await save(team.owner, team.pageId, 'Original')
    writeParagraph(peer, 'later addition')
    peer.destroy()
    await untilUnloaded(server)

    assert.equal((await team.owner.post(`/api/pages/${team.pageId}/versions/${made.body.id}/restore`, {})).status, 200)
    await untilUnloaded(server)
    const reader = openDoc(server, team.viewer, team.doc)
    await reader.synced
    assert.match(texts(reader), /original/)
    assert.doesNotMatch(texts(reader), /later addition/)
    reader.destroy()
  })

  it('only editors and owners may restore, and a viewer restoring changes nothing', async () => {
    const team = await makeTeam(server)
    const peer = openDoc(server, team.owner, team.doc)
    await peer.synced
    writeParagraph(peer, 'kept')
    await waitFor(() => server.sync.pageState(team.pageId) !== null)
    const made = await save(team.owner, team.pageId)
    writeParagraph(peer, 'newer')
    const before = (await list(team.owner, team.pageId)).length
    assert.equal((await team.viewer.post(`/api/pages/${team.pageId}/versions/${made.body.id}/restore`, {})).status, 403)
    assert.equal((await list(team.owner, team.pageId)).length, before)
    assert.match(texts(peer), /newer/)
    peer.destroy()
  })

  it('keeps only the newest versions, dropping automatic ones before manual ones', async () => {
    const team = await makeTeam(server)
    const page = team.pageId
    const auto = await server.db
      .insert(pageVersions)
      .values({ pageId: page, kind: 'auto', state: Y.encodeStateAsUpdate(new Y.Doc()), digest: 'a', createdAt: new Date(Date.now() - 100_000) })
      .returning()
    for (let i = 0; i < LIMITS.versionsPerPage; i += 1) assert.equal((await save(team.owner, page, `v${i}`)).status, 201)
    const all = await list(team.owner, page)
    assert.equal(all.length, LIMITS.versionsPerPage)
    assert.ok(!all.some((v) => v.id === auto[0].id), 'the automatic version went first')
    assert.equal(all[0].label, `v${LIMITS.versionsPerPage - 1}`)
    assert.equal((await save(team.owner, page, 'one more')).status, 201)
    const next = await list(team.owner, page)
    assert.equal(next.length, LIMITS.versionsPerPage)
    assert.ok(!next.some((v) => v.label === 'v0'), 'then the oldest manual one')
  })

  it('saves a checkpoint by itself once enough time has passed, and not again for the same text', async () => {
    const team = await makeTeam(server)
    const peer = openDoc(server, team.owner, team.doc)
    await peer.synced
    await new Promise((resolve) => setTimeout(resolve, 400))
    writeParagraph(peer, 'a thing worth keeping')
    peer.destroy()
    await untilUnloaded(server)
    const first = await list(team.owner, team.pageId)
    assert.deepEqual(first.map((v) => v.kind), ['auto'])
    assert.equal(first[0].author, null)

    const again = openDoc(server, team.owner, team.doc)
    await again.synced
    await new Promise((resolve) => setTimeout(resolve, 400))
    again.destroy()
    await untilUnloaded(server)
    assert.equal((await list(team.owner, team.pageId)).length, 1)
  })

  it('does not save a checkpoint straight after a page is created', async () => {
    const team = await makeTeam(server)
    const page = await team.owner.createPage(team.ws, 'Fresh')
    const peer = openDoc(server, team.owner, `page.${page.id}`)
    await peer.synced
    writeParagraph(peer, 'first words')
    peer.destroy()
    await untilUnloaded(server)
    assert.deepEqual(await list(team.owner, page.id), [])
  })

  it('removes versions together with their page for good', async () => {
    const team = await makeTeam(server)
    await save(team.owner, team.pageId)
    assert.equal((await server.db.select().from(pageVersions).where(eq(pageVersions.pageId, team.pageId))).length, 1)
    await server.db.delete(pages).where(eq(pages.id, team.pageId))
    assert.equal((await server.db.select().from(pageVersions).where(eq(pageVersions.pageId, team.pageId))).length, 0)
  })

  it('rejects a label that is too long and unknown fields', async () => {
    const team = await makeTeam(server)
    assert.equal((await save(team.owner, team.pageId, 'x'.repeat(LIMITS.versionLabelMax + 1))).status, 400)
    assert.equal((await team.owner.post(`/api/pages/${team.pageId}/versions`, { label: 'ok', state: 'x' })).status, 400)
  })
})
