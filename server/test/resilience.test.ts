import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { PAGE_TEXT_FIELD, pageDocName } from '@conflux/shared'
import { eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { openDatabase } from '../src/db/client'
import { pageDocs } from '../src/db/schema'
import { Client, ORIGIN, makeTeam, openDoc, paragraphsOf, sleep, startTestServer, untilUnloaded, waitFor, writeParagraph, type Peer, type TestServer } from './helpers'

const serverDir = fileURLToPath(new URL('..', import.meta.url))

const lines = (peer: Peer) => paragraphsOf(peer).map((html) => html.replace(/<[^>]+>/g, ''))
const online = (peer: Peer) => peer.socket.status === 'connected'
const same = (a: Peer, b: Peer) => lines(a).length === lines(b).length && lines(a).every((line, index) => line === lines(b)[index])

describe('editing while offline', () => {
  let server: TestServer
  before(async () => {
    server = await startTestServer()
  })
  after(async () => {
    await server.close()
  })

  it('merges what two people wrote while both were offline, and keeps all of it', async () => {
    const team = await makeTeam(server)
    const a = openDoc(server, team.owner, team.doc, { attempts: 0 })
    const b = openDoc(server, team.editor, team.doc, { attempts: 0 })
    await Promise.all([a.synced, b.synced])

    a.socket.disconnect()
    b.socket.disconnect()
    await waitFor(() => !online(a) && !online(b), 5000, 'both to be offline')

    for (let index = 0; index < 100; index++) {
      writeParagraph(a, `owner ${index}`)
      writeParagraph(b, `editor ${index}`)
    }
    assert.ok(a.provider.unsyncedChanges > 0 && b.provider.unsyncedChanges > 0, 'offline edits are counted as waiting to sync')
    assert.equal(lines(a).filter((line) => line.startsWith('editor')).length, 0, 'nobody sees the other side yet')

    await a.socket.connect()
    await b.socket.connect()
    await waitFor(() => lines(a).length === 200 && lines(b).length === 200, 10_000, 'both to hold all 200 paragraphs')
    assert.ok(same(a, b), 'both ended up with the same page')
    await waitFor(() => a.provider.unsyncedChanges === 0 && b.provider.unsyncedChanges === 0, 5000, 'nothing left waiting to sync')

    a.destroy()
    b.destroy()
    await untilUnloaded(server)
    const [row] = await server.db.select({ state: pageDocs.state }).from(pageDocs).where(eq(pageDocs.pageId, team.pageId))
    const saved = new Y.Doc()
    Y.applyUpdate(saved, row.state)
    assert.equal(saved.getXmlFragment(PAGE_TEXT_FIELD).length, 200)
  })

  it('does not lose a late reader: someone who opens the page after the merge sees everything', async () => {
    const team = await makeTeam(server)
    const a = openDoc(server, team.owner, team.doc, { attempts: 0 })
    await a.synced
    a.socket.disconnect()
    await waitFor(() => !online(a), 5000, 'offline')
    for (let index = 0; index < 30; index++) writeParagraph(a, `late ${index}`)
    await a.socket.connect()
    await waitFor(() => a.provider.unsyncedChanges === 0, 5000, 'sync')
    const reader = openDoc(server, team.viewer, team.doc)
    await reader.synced
    await waitFor(() => lines(reader).length === 30, 5000, 'the reader to see 30 paragraphs')
    a.destroy()
    reader.destroy()
  })
})

type Child = { process: ChildProcess; output: () => string; stop: (signal: NodeJS.Signals) => Promise<void> }

async function freePort() {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address() as { port: number }
  await new Promise((resolve) => probe.close(resolve))
  return port
}

async function startChild(port: number, dataDir: string, secret: string): Promise<Child> {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: serverDir,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      NODE_ENV: 'test',
      PORT: String(port),
      CONFLUX_DATA_DIR: dataDir,
      CONFLUX_SECRET: secret,
      CONFLUX_ALLOWED_ORIGINS: ORIGIN,
      CONFLUX_RATE_LIMIT_SCALE: '1000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let text = ''
  child.stdout?.on('data', (chunk: Buffer) => (text += chunk.toString()))
  child.stderr?.on('data', (chunk: Buffer) => (text += chunk.toString()))
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  await waitFor(() => text.includes('Conflux is running') || child.exitCode !== null, 60_000, 'the server process to start')
  if (child.exitCode !== null) throw new Error(`server process stopped early:\n${text}`)
  return {
    process: child,
    output: () => text,
    async stop(signal) {
      child.kill(signal)
      await exited
    },
  }
}

describe('the server stopping and starting again', () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'conflux-restart-'))
  const secret = randomBytes(32).toString('base64url')
  let child: Child | null = null
  const peers: Peer[] = []

  after(async () => {
    for (const peer of peers) peer.destroy()
    await child?.stop('SIGKILL')
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  })

  it('loses nothing when the server is killed mid-edit: clients re-send what it missed', async () => {
    const port = await freePort()
    child = await startChild(port, dataDir, secret)
    const origin = { url: `http://127.0.0.1:${port}`, wsUrl: `ws://127.0.0.1:${port}/collab` } as TestServer

    const owner = new Client(origin)
    const { welcomePageId } = await owner.signup('Olive Owner')
    const docName = pageDocName(welcomePageId)
    const patient = async () => {
      for (;;) {
        try {
          const reply = await owner.post('/api/sync-token', { doc: docName })
          if (reply.body?.token) return reply.body.token as string
        } catch {
          // the server is down; try again shortly
        }
        await sleep(100)
      }
    }
    const a = openDoc(origin, owner, docName, { attempts: 0, token: patient })
    const b = openDoc(origin, owner, docName, { attempts: 0, token: patient })
    peers.push(a, b)
    await Promise.all([a.synced, b.synced])

    for (let index = 0; index < 40; index++) {
      writeParagraph(a, `a ${index}`)
      writeParagraph(b, `b ${index}`)
    }
    await waitFor(() => lines(a).length === 80 && lines(b).length === 80, 5000, 'the two to see each other')

    await child.stop('SIGKILL')
    await waitFor(() => !online(a) && !online(b), 10_000, 'both clients to notice')
    for (let index = 0; index < 20; index++) {
      writeParagraph(a, `a offline ${index}`)
      writeParagraph(b, `b offline ${index}`)
    }
    assert.ok(a.provider.unsyncedChanges > 0)

    child = await startChild(port, dataDir, secret)
    await waitFor(() => online(a) && online(b), 30_000, 'both clients to reconnect')
    await waitFor(() => lines(a).length === 120 && lines(b).length === 120 && same(a, b), 15_000, 'both to hold all 120 paragraphs')
    await waitFor(() => a.provider.unsyncedChanges === 0 && b.provider.unsyncedChanges === 0, 10_000, 'nothing left waiting to sync')

    const reader = openDoc(origin, owner, docName, { attempts: 0, token: patient })
    peers.push(reader)
    await reader.synced
    await waitFor(() => lines(reader).length === 120, 10_000, 'a new visitor to see all 120 paragraphs')

    for (const peer of peers) peer.destroy()
    peers.length = 0
    await sleep(1500)
    await child.stop('SIGTERM')
    child = null

    const database = await openDatabase({ url: null, dataDir })
    try {
      const [row] = await database.db.select({ state: pageDocs.state }).from(pageDocs).where(eq(pageDocs.pageId, welcomePageId))
      const saved = new Y.Doc()
      Y.applyUpdate(saved, row.state)
      assert.equal(saved.getXmlFragment(PAGE_TEXT_FIELD).length, 120)
    } finally {
      await database.close()
    }
  })
})
