import { createHash } from 'node:crypto'
import { LIMITS, PAGE_TEXT_FIELD } from '@conflux/shared'
import { desc, eq, inArray } from 'drizzle-orm'
import * as Y from 'yjs'
import type { Db } from '../db/client'
import { pageDocs, pageVersions, pages } from '../db/schema'
import type { Sync } from '../sync/server'

export type VersionRow = typeof pageVersions.$inferSelect
type NewVersion = { pageId: string; kind: VersionRow['kind']; label?: string; state: Uint8Array; createdBy: string | null }

export const digestOf = (state: Uint8Array) => createHash('sha256').update(state).digest('hex')

export async function addVersion(db: Db, input: NewVersion): Promise<VersionRow> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(pageVersions)
      .values({ pageId: input.pageId, kind: input.kind, label: input.label ?? '', state: input.state, digest: digestOf(input.state), createdBy: input.createdBy })
      .returning()
    const all = await tx
      .select({ id: pageVersions.id, kind: pageVersions.kind })
      .from(pageVersions)
      .where(eq(pageVersions.pageId, input.pageId))
      .orderBy(desc(pageVersions.createdAt), desc(pageVersions.id))
    const excess = all.length - LIMITS.versionsPerPage
    if (excess > 0) {
      const oldestFirst = all.reverse()
      const drop = [...oldestFirst.filter((v) => v.kind !== 'manual'), ...oldestFirst.filter((v) => v.kind === 'manual')].slice(0, excess)
      await tx.delete(pageVersions).where(inArray(pageVersions.id, drop.map((v) => v.id)))
    }
    return row
  })
}

export async function latestVersion(db: Db, pageId: string): Promise<{ createdAt: Date; digest: string } | null> {
  const [row] = await db
    .select({ createdAt: pageVersions.createdAt, digest: pageVersions.digest })
    .from(pageVersions)
    .where(eq(pageVersions.pageId, pageId))
    .orderBy(desc(pageVersions.createdAt), desc(pageVersions.id))
    .limit(1)
  return row ?? null
}

export async function checkpointIfDue(db: Db, pageId: string, state: Uint8Array, intervalMs: number): Promise<boolean> {
  if (state.byteLength > LIMITS.versionMaxBytes) return false
  const last = await latestVersion(db, pageId)
  let since = last?.createdAt
  if (!since) {
    const [page] = await db.select({ createdAt: pages.createdAt }).from(pages).where(eq(pages.id, pageId))
    since = page?.createdAt
  }
  if (!since || Date.now() - since.getTime() < intervalMs) return false
  if (last?.digest === digestOf(state)) return false
  await addVersion(db, { pageId, kind: 'auto', state, createdBy: null })
  return true
}

export async function currentState(db: Db, sync: Pick<Sync, 'pageState'>, pageId: string): Promise<Uint8Array> {
  const live = sync.pageState(pageId)
  if (live) return live
  const [saved] = await db.select({ state: pageDocs.state }).from(pageDocs).where(eq(pageDocs.pageId, pageId))
  return saved?.state ?? Y.encodeStateAsUpdate(new Y.Doc())
}

export function replaceContent(doc: Y.Doc, state: Uint8Array): void {
  const old = new Y.Doc()
  Y.applyUpdate(old, state)
  const from = old.getXmlFragment(PAGE_TEXT_FIELD)
  const to = doc.getXmlFragment(PAGE_TEXT_FIELD)
  doc.transact(() => {
    to.delete(0, to.length)
    to.insert(0, from.toArray().flatMap((node) => (node instanceof Y.XmlHook ? [] : [node.clone()])))
  })
}
