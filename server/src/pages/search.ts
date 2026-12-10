import { LIMITS, PAGE_TEXT_FIELD, type SearchResultDto } from '@conflux/shared'
import type { FastifyBaseLogger } from 'fastify'
import { and, desc, eq, ilike, isNull, or, sql } from 'drizzle-orm'
import * as Y from 'yjs'
import type { Db, Tx } from '../db/client'
import { memberships, pageDocs, pageText, pages, workspaces } from '../db/schema'
import { extractText } from './text'

export function searchTerms(query: string): string[] {
  const terms = new Set<string>()
  for (const part of query.split(' ')) if (part) terms.add(part.toLowerCase())
  return [...terms].slice(0, LIMITS.searchTermsMax)
}

const likePattern = (term: string) => `%${term.replace(/[\\%_]/g, '\\$&')}%`

export async function searchPages(db: Db, userId: string, terms: string[], workspaceId?: string): Promise<SearchResultDto[]> {
  const patterns = terms.map(likePattern)
  const matchesEveryTerm = and(...patterns.map((pattern) => or(ilike(pages.title, pattern), ilike(pageText.body, pattern))))
  const titleHit = sql<boolean>`(${pages.title} ilike ${patterns[0]})`
  const at = sql`position(${terms[0]} in lower(${pageText.body}))`
  const snippet = sql<string>`case
    when ${pageText.body} is null then ''
    when ${at} > 0 then substring(${pageText.body} from greatest(${at} - 40, 1) for 160)
    else substring(${pageText.body} from 1 for 160)
  end`
  const rows = await db
    .select({
      pageId: pages.id,
      workspaceId: pages.workspaceId,
      workspaceName: workspaces.name,
      title: pages.title,
      updatedAt: pages.updatedAt,
      snippet,
      matchAt: sql<number | null>`${at}`,
    })
    .from(pages)
    .innerJoin(memberships, and(eq(memberships.workspaceId, pages.workspaceId), eq(memberships.userId, userId)))
    .innerJoin(workspaces, eq(workspaces.id, pages.workspaceId))
    .leftJoin(pageText, eq(pageText.pageId, pages.id))
    .where(and(isNull(pages.deletedAt), matchesEveryTerm, workspaceId ? eq(pages.workspaceId, workspaceId) : undefined))
    .orderBy(desc(titleHit), desc(pages.updatedAt), desc(pages.id))
    .limit(LIMITS.searchResultsMax)
  return rows.map(({ matchAt, ...row }) => {
    const text = row.snippet.replace(/\s+/g, ' ').trim()
    const trimmed = Number(matchAt) > 41 ? `…${text.replace(/^\S*\s/, '')}` : text
    return { ...row, snippet: trimmed, updatedAt: row.updatedAt.toISOString() }
  })
}

export async function indexPageText(db: Db | Tx, pageId: string, body: string): Promise<void> {
  await db.execute(sql`
    insert into page_text (page_id, body, updated_at)
    select ${pageId}::uuid, ${body}, now()
    where exists (select 1 from pages where id = ${pageId}::uuid)
    on conflict (page_id) do update set body = excluded.body, updated_at = excluded.updated_at
  `)
}

export async function indexMissingPages(db: Db, log: FastifyBaseLogger): Promise<number> {
  let indexed = 0
  try {
    for (;;) {
      const rows = await db
        .select({ pageId: pageDocs.pageId, state: pageDocs.state })
        .from(pageDocs)
        .innerJoin(pages, eq(pages.id, pageDocs.pageId))
        .leftJoin(pageText, eq(pageText.pageId, pageDocs.pageId))
        .where(and(isNull(pageText.pageId), isNull(pages.deletedAt)))
        .limit(50)
      if (rows.length === 0) break
      for (const row of rows) {
        let body = ''
        try {
          const doc = new Y.Doc()
          Y.applyUpdate(doc, row.state)
          body = extractText(doc.getXmlFragment(PAGE_TEXT_FIELD)).slice(0, LIMITS.searchTextMax)
        } catch (error) {
          log.warn({ err: error, page: row.pageId }, 'could not read a page for search')
        }
        await indexPageText(db, row.pageId, body)
        indexed += 1
      }
    }
    if (indexed > 0) log.info({ pages: indexed }, 'indexed existing pages for search')
  } catch (error) {
    log.error({ err: error }, 'indexing pages for search failed')
  }
  return indexed
}
