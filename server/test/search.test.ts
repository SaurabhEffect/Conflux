import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { pageDocName } from '@conflux/shared'
import { eq } from 'drizzle-orm'
import { pageText } from '../src/db/schema'
import { indexMissingPages } from '../src/pages/search'
import { Client, openDoc, startTestServer, untilUnloaded, writeParagraph, type TestServer } from './helpers'

let server: TestServer

before(async () => {
  server = await startTestServer()
})
after(async () => {
  await server.close()
})

async function person(name: string) {
  const client = new Client(server)
  const account = await client.signup(name)
  return { client, ws: account.workspace.id, welcomePageId: account.welcomePageId }
}

async function pageWith(client: Client, ws: string, title: string, ...paragraphs: string[]) {
  const page = await client.createPage(ws, title)
  if (paragraphs.length > 0) {
    const peer = openDoc(server, client, pageDocName(page.id))
    await peer.synced
    for (const text of paragraphs) writeParagraph(peer, text)
    peer.destroy()
    await untilUnloaded(server)
  }
  return page
}

const search = (client: Client, q: string, extra = '') => client.get(`/api/search?q=${encodeURIComponent(q)}${extra}`)
const titles = (reply: { body: { results: { title: string }[] } }) => reply.body.results.map((result) => result.title).sort()

describe('search', () => {
  it('finds words inside a page and shows where they appear', async () => {
    const ana = await person('Ana')
    const page = await pageWith(ana.client, ana.ws, 'Physics', 'Today we covered the photoelectric effect in detail.')
    const reply = await search(ana.client, 'photoelectric')
    assert.equal(reply.status, 200)
    assert.deepEqual(reply.body.results.map((result: { pageId: string }) => result.pageId), [page.id])
    assert.match(reply.body.results[0].snippet, /photoelectric effect/)
    assert.equal(reply.body.results[0].workspaceId, ana.ws)
  })

  it('starts a snippet on a whole word when the match is deep inside a long page', async () => {
    const ana = await person('Ana')
    await pageWith(ana.client, ana.ws, 'Long', `${'alpha beta gamma delta '.repeat(12)}and then the quokka appears`)
    const [result] = (await search(ana.client, 'quokka')).body.results
    assert.match(result.snippet, /^…(alpha|beta|gamma|delta) /)
    assert.match(result.snippet, /quokka appears/)
  })

  it('finds titles, ignores case, and needs every word', async () => {
    const ana = await person('Ana')
    await pageWith(ana.client, ana.ws, 'Thermodynamics notes', 'entropy always grows')
    await pageWith(ana.client, ana.ws, 'Other', 'entropy only')
    assert.deepEqual(titles(await search(ana.client, 'THERMO')), ['Thermodynamics notes'])
    assert.deepEqual(titles(await search(ana.client, 'entropy grows')), ['Thermodynamics notes'])
    assert.deepEqual(titles(await search(ana.client, 'entropy')), ['Other', 'Thermodynamics notes'])
    assert.deepEqual(titles(await search(ana.client, 'entropy banana')), [])
  })

  it('lists title matches before text matches', async () => {
    const ana = await person('Ana')
    await pageWith(ana.client, ana.ws, 'Misc', 'all about graphs here')
    await pageWith(ana.client, ana.ws, 'Graphs', 'nothing relevant')
    assert.deepEqual((await search(ana.client, 'graphs')).body.results.map((result: { title: string }) => result.title), ['Graphs', 'Misc'])
  })

  it('only returns pages the person can read: two people, two workspaces', async () => {
    const ana = await person('Ana')
    const raj = await person('Raj')
    await pageWith(ana.client, ana.ws, 'Ana secret', 'the launch code is zebra-77')
    await pageWith(raj.client, raj.ws, 'Raj notes', 'zebra stripes are unique')
    assert.deepEqual(titles(await search(ana.client, 'zebra')), ['Ana secret'])
    assert.deepEqual(titles(await search(raj.client, 'zebra')), ['Raj notes'])
    assert.deepEqual(titles(await search(raj.client, 'launch')), [])
    assert.equal((await search(raj.client, 'zebra', `&workspaceId=${ana.ws}`)).status, 404)
    assert.deepEqual(titles(await search(raj.client, 'zebra', `&workspaceId=${raj.ws}`)), ['Raj notes'])
  })

  it('includes a workspace that was shared, and drops it when the person is removed', async () => {
    const ana = await person('Ana')
    const raj = await person('Raj')
    await pageWith(ana.client, ana.ws, 'Shared', 'mitochondria powerhouse')
    await ana.client.invite(ana.ws, raj.client, 'viewer')
    assert.deepEqual(titles(await search(raj.client, 'mitochondria')), ['Shared'])
    const members = await ana.client.get(`/api/workspaces/${ana.ws}/members`)
    const rajId = members.body.members.find((member: { displayName: string }) => member.displayName === 'Raj').userId
    assert.equal((await ana.client.delete(`/api/workspaces/${ana.ws}/members/${rajId}`)).status, 204)
    assert.deepEqual(titles(await search(raj.client, 'mitochondria')), [])
  })

  it('does not return pages that were deleted', async () => {
    const ana = await person('Ana')
    const page = await pageWith(ana.client, ana.ws, 'Doomed', 'unique-doomed-word')
    assert.deepEqual(titles(await search(ana.client, 'unique-doomed-word')), ['Doomed'])
    assert.equal((await ana.client.delete(`/api/pages/${page.id}`)).status, 204)
    assert.deepEqual(titles(await search(ana.client, 'unique-doomed-word')), [])
  })

  it('searches Devanagari and Hinglish', async () => {
    const ana = await person('Ana')
    await pageWith(ana.client, ana.ws, 'हिंदी नोट्स', 'नमस्ते दुनिया, आज परीक्षा है', 'kal exam hai, notes share karna')
    assert.deepEqual(titles(await search(ana.client, 'परीक्षा')), ['हिंदी नोट्स'])
    assert.deepEqual(titles(await search(ana.client, 'दुनिया आज')), ['हिंदी नोट्स'])
    assert.deepEqual(titles(await search(ana.client, 'नोट्स')), ['हिंदी नोट्स'])
    assert.deepEqual(titles(await search(ana.client, 'EXAM share')), ['हिंदी नोट्स'])
  })

  it('treats % and _ as ordinary characters', async () => {
    const ana = await person('Ana')
    await pageWith(ana.client, ana.ws, 'Percent', 'I scored 100% today')
    await pageWith(ana.client, ana.ws, 'Underscore', 'the snake_case name')
    await pageWith(ana.client, ana.ws, 'Plain', 'nothing special 100 snake case')
    assert.deepEqual(titles(await search(ana.client, '%')), ['Percent'])
    assert.deepEqual(titles(await search(ana.client, '_')), ['Underscore'])
    assert.deepEqual(titles(await search(ana.client, 'e_c')), ['Underscore'])
    assert.deepEqual(titles(await search(ana.client, '\\')), [])
  })

  it('finds pages that were saved before search existed, once they are indexed', async () => {
    const ana = await person('Ana')
    const page = await pageWith(ana.client, ana.ws, 'Old page', 'legacy-content-here')
    await server.db.delete(pageText).where(eq(pageText.pageId, page.id))
    assert.deepEqual(titles(await search(ana.client, 'legacy-content-here')), [])
    const log = { info() {}, warn() {}, error() {} } as never
    assert.ok((await indexMissingPages(server.db, log)) >= 1)
    assert.deepEqual(titles(await search(ana.client, 'legacy-content-here')), ['Old page'])
  })

  it('keeps the index in step with edits', async () => {
    const ana = await person('Ana')
    const page = await pageWith(ana.client, ana.ws, 'Live', 'first-version-word')
    const peer = openDoc(server, ana.client, pageDocName(page.id))
    await peer.synced
    const fragment = peer.doc.getXmlFragment('content')
    fragment.delete(0, fragment.length)
    writeParagraph(peer, 'second-version-word')
    peer.destroy()
    await untilUnloaded(server)
    assert.deepEqual(titles(await search(ana.client, 'first-version-word')), [])
    assert.deepEqual(titles(await search(ana.client, 'second-version-word')), ['Live'])
  })

  it('rejects empty, oversized and unknown queries, and strangers', async () => {
    const ana = await person('Ana')
    assert.equal((await search(ana.client, '   ')).status, 400)
    assert.equal((await search(ana.client, 'x'.repeat(101))).status, 400)
    assert.equal((await ana.client.get('/api/search?q=a&other=1')).status, 400)
    assert.equal((await ana.client.get('/api/search?q=a&workspaceId=nope')).status, 400)
    assert.equal((await new Client(server).get('/api/search?q=a')).status, 401)
  })

  it('caps the number of results', async () => {
    const ana = await person('Ana')
    for (let i = 0; i < 25; i += 1) await ana.client.createPage(ana.ws, `Cap ${i}`)
    assert.equal((await search(ana.client, 'cap')).body.results.length, 20)
  })
})
