import { LIMITS, can, createVersionBody, type Action } from '@conflux/shared'
import { and, desc, eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { pageAccess } from '../../access'
import { pageVersions, users } from '../../db/schema'
import { addVersion, currentState, digestOf, latestVersion, replaceContent } from '../../pages/versions'
import { me, requireAuth, take, type AppContext } from '../context'
import { toVersionDto } from '../dto'
import { HttpError, forbidden, notFound } from '../errors'
import { idParam } from '../guards'

export function versionRoutes(ctx: AppContext) {
  const { db, sync, limiters } = ctx
  const authed = { preHandler: requireAuth(ctx) }
  const listColumns = {
    id: pageVersions.id,
    kind: pageVersions.kind,
    label: pageVersions.label,
    createdAt: pageVersions.createdAt,
    bytes: sql<number>`octet_length(${pageVersions.state})`,
    authorId: users.id,
    authorName: users.displayName,
  }

  async function allowed(userId: string, pageId: string, action: Action) {
    const access = await pageAccess(db, userId, pageId)
    if (!access) throw notFound('Page not found')
    if (!can(access.role, action)) throw forbidden()
    return access
  }

  return async (app: FastifyInstance) => {
    app.get('/api/pages/:id/versions', authed, async (request) => {
      const { user } = me(request)
      const pageId = idParam((request.params as { id?: string }).id)
      await allowed(user.id, pageId, 'page:read')
      const rows = await db
        .select(listColumns)
        .from(pageVersions)
        .leftJoin(users, eq(users.id, pageVersions.createdBy))
        .where(eq(pageVersions.pageId, pageId))
        .orderBy(desc(pageVersions.createdAt), desc(pageVersions.id))
      return { versions: rows.map(toVersionDto) }
    })

    app.get('/api/pages/:id/versions/:versionId', authed, async (request) => {
      const { user } = me(request)
      const params = request.params as { id?: string; versionId?: string }
      const pageId = idParam(params.id)
      const versionId = idParam(params.versionId)
      await allowed(user.id, pageId, 'page:read')
      const [row] = await db
        .select({ ...listColumns, state: pageVersions.state })
        .from(pageVersions)
        .leftJoin(users, eq(users.id, pageVersions.createdBy))
        .where(and(eq(pageVersions.id, versionId), eq(pageVersions.pageId, pageId)))
      if (!row) throw notFound('Version not found')
      return { ...toVersionDto(row), state: Buffer.from(row.state).toString('base64') }
    })

    app.post('/api/pages/:id/versions', authed, async (request, reply) => {
      const { user } = me(request)
      const pageId = idParam((request.params as { id?: string }).id)
      take(limiters.writes, user.id)
      const body = createVersionBody.parse(request.body)
      await allowed(user.id, pageId, 'version:create')
      const state = await currentState(db, sync, pageId)
      if (state.byteLength > LIMITS.versionMaxBytes) throw new HttpError(413, 'too_large', 'This page is too large to keep versions of')
      const version = await addVersion(db, { pageId, kind: 'manual', label: body.label, state, createdBy: user.id })
      sync.notifyPage(pageId, 'versions')
      return reply.code(201).send(toVersionDto({ ...version, bytes: state.byteLength, authorId: user.id, authorName: user.displayName }))
    })

    app.post('/api/pages/:id/versions/:versionId/restore', authed, async (request) => {
      const { user } = me(request)
      const params = request.params as { id?: string; versionId?: string }
      const pageId = idParam(params.id)
      const versionId = idParam(params.versionId)
      take(limiters.writes, user.id)
      await allowed(user.id, pageId, 'version:restore')
      const [version] = await db
        .select({ state: pageVersions.state })
        .from(pageVersions)
        .where(and(eq(pageVersions.id, versionId), eq(pageVersions.pageId, pageId)))
      if (!version) throw notFound('Version not found')
      const before = await currentState(db, sync, pageId)
      const last = await latestVersion(db, pageId)
      if (before.byteLength <= LIMITS.versionMaxBytes && last?.digest !== digestOf(before)) {
        await addVersion(db, { pageId, kind: 'before_restore', state: before, createdBy: user.id })
      }
      await sync.editPage(pageId, (doc) => replaceContent(doc, version.state))
      request.log.info({ user: user.id, page: pageId, version: versionId }, 'version restored')
      sync.notifyPage(pageId, 'versions')
      return { ok: true }
    })
  }
}
