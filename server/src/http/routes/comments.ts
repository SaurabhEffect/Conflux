import { LIMITS, can, createThreadBody, replyBody, resolveThreadBody, uuidSchema, type Action } from '@conflux/shared'
import { and, asc, count, eq, isNull, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { pageAccess } from '../../access'
import { isUniqueViolation } from '../../db/client'
import { comments, pages, users } from '../../db/schema'
import { me, requireAuth, take, type AppContext } from '../context'
import { toCommentDto, toThreadDto, type CommentRow } from '../dto'
import { HttpError, conflict, forbidden, notFound } from '../errors'
import { idParam, withWorkspaceLock } from '../guards'

const columns = {
  id: comments.id,
  parentId: comments.parentId,
  body: comments.body,
  quote: comments.quote,
  createdAt: comments.createdAt,
  resolvedAt: comments.resolvedAt,
  resolvedBy: comments.resolvedBy,
  authorId: users.id,
  authorName: users.displayName,
  authorColor: users.cursorColor,
}

export function commentRoutes(ctx: AppContext) {
  const { db, sync, limiters } = ctx
  const authed = { preHandler: requireAuth(ctx) }

  async function allowed(userId: string, pageId: string, action: Action) {
    const access = await pageAccess(db, userId, pageId)
    if (!access) throw notFound('Page not found')
    if (!can(access.role, action)) throw forbidden()
    return access
  }

  const rowsOf = (pageId: string) =>
    db.select(columns).from(comments).leftJoin(users, eq(users.id, comments.authorId)).where(eq(comments.pageId, pageId)).orderBy(asc(comments.createdAt), asc(comments.id))

  async function threadsOf(pageId: string) {
    const rows: CommentRow[] = await rowsOf(pageId)
    const replies = new Map<string, CommentRow[]>()
    for (const row of rows) if (row.parentId) replies.set(row.parentId, [...(replies.get(row.parentId) ?? []), row])
    return rows.filter((row) => !row.parentId).map((row) => toThreadDto(row, replies.get(row.id) ?? []))
  }

  async function oneThread(pageId: string, threadId: string) {
    return (await threadsOf(pageId)).find((thread) => thread.id === threadId)
  }

  async function rootOf(pageId: string, threadId: string) {
    const [root] = await db
      .select({ id: comments.id })
      .from(comments)
      .where(and(eq(comments.id, threadId), eq(comments.pageId, pageId), isNull(comments.parentId)))
    if (!root) throw notFound('Comment not found')
  }

  return async (app: FastifyInstance) => {
    app.get('/api/pages/:id/comments', authed, async (request) => {
      const { user } = me(request)
      const pageId = idParam((request.params as { id?: string }).id)
      await allowed(user.id, pageId, 'page:read')
      return { threads: await threadsOf(pageId) }
    })

    app.post('/api/pages/:id/comments', authed, async (request, reply) => {
      const { user } = me(request)
      const pageId = idParam((request.params as { id?: string }).id)
      take(limiters.writes, user.id)
      const body = createThreadBody.parse(request.body)
      const access = await allowed(user.id, pageId, 'comment:create')
      const workspaceId = access.page.workspaceId
      try {
        await withWorkspaceLock(db, user.id, workspaceId, 'comment:create', async (tx) => {
          const [alive] = await tx.select({ id: pages.id }).from(pages).where(and(eq(pages.id, pageId), isNull(pages.deletedAt)))
          if (!alive) throw notFound('Page not found')
          const [stats] = await tx.select({ total: count() }).from(comments).where(and(eq(comments.pageId, pageId), isNull(comments.parentId)))
          if (stats.total >= LIMITS.threadsPerPage) throw new HttpError(403, 'quota_exceeded', `A page can have up to ${LIMITS.threadsPerPage} comment threads`)
          await tx.insert(comments).values({ id: body.id, pageId, authorId: user.id, body: body.body, quote: body.quote })
        })
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('id_taken', 'That comment already exists')
        throw error
      }
      sync.notifyPage(pageId, 'comments')
      return reply.code(201).send(await oneThread(pageId, body.id))
    })

    app.post('/api/pages/:id/comments/:threadId/replies', authed, async (request, reply) => {
      const { user } = me(request)
      const params = request.params as { id?: string; threadId?: string }
      const pageId = idParam(params.id)
      const threadId = idParam(params.threadId)
      take(limiters.writes, user.id)
      const body = replyBody.parse(request.body)
      const access = await allowed(user.id, pageId, 'comment:create')
      const id = crypto.randomUUID()
      await withWorkspaceLock(db, user.id, access.page.workspaceId, 'comment:create', async (tx) => {
        const [root] = await tx
          .select({ id: comments.id })
          .from(comments)
          .innerJoin(pages, eq(pages.id, comments.pageId))
          .where(and(eq(comments.id, threadId), eq(comments.pageId, pageId), isNull(comments.parentId), isNull(pages.deletedAt)))
        if (!root) throw notFound('Comment not found')
        const [stats] = await tx.select({ total: count() }).from(comments).where(eq(comments.parentId, threadId))
        if (stats.total >= LIMITS.repliesPerThread) throw new HttpError(403, 'quota_exceeded', `A thread can have up to ${LIMITS.repliesPerThread} replies`)
        await tx.insert(comments).values({ id, pageId, parentId: threadId, authorId: user.id, body: body.body })
      })
      sync.notifyPage(pageId, 'comments')
      const thread = await oneThread(pageId, threadId)
      return reply.code(201).send(thread?.replies.find((item) => item.id === id) ?? toCommentDto({ id, parentId: threadId, body: body.body, quote: '', createdAt: new Date(), resolvedAt: null, resolvedBy: null, authorId: user.id, authorName: user.displayName, authorColor: user.cursorColor }))
    })

    app.patch('/api/pages/:id/comments/:threadId', authed, async (request) => {
      const { user } = me(request)
      const params = request.params as { id?: string; threadId?: string }
      const pageId = idParam(params.id)
      const threadId = idParam(params.threadId)
      take(limiters.writes, user.id)
      const body = resolveThreadBody.parse(request.body)
      await allowed(user.id, pageId, 'comment:resolve')
      await rootOf(pageId, threadId)
      await db
        .update(comments)
        .set(body.resolved ? { resolvedAt: sql`now()`, resolvedBy: user.id } : { resolvedAt: null, resolvedBy: null })
        .where(eq(comments.id, threadId))
      sync.notifyPage(pageId, 'comments')
      return await oneThread(pageId, threadId)
    })

    app.delete('/api/pages/:id/comments/:commentId', authed, async (request, reply) => {
      const { user } = me(request)
      const params = request.params as { id?: string; commentId?: string }
      const pageId = idParam(params.id)
      const commentId = uuidSchema.safeParse(params.commentId)
      if (!commentId.success) throw notFound()
      take(limiters.writes, user.id)
      const access = await allowed(user.id, pageId, 'comment:delete')
      const [found] = await db
        .select({ id: comments.id, authorId: comments.authorId })
        .from(comments)
        .where(and(eq(comments.id, commentId.data), eq(comments.pageId, pageId)))
      if (!found) throw notFound('Comment not found')
      if (found.authorId !== user.id && access.role !== 'owner') throw forbidden()
      await db.delete(comments).where(eq(comments.id, found.id))
      sync.notifyPage(pageId, 'comments')
      return reply.code(204).send()
    })
  }
}
