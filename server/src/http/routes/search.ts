import { searchQuery } from '@conflux/shared'
import type { FastifyInstance } from 'fastify'
import { searchPages, searchTerms } from '../../pages/search'
import { me, requireAuth, take, type AppContext } from '../context'
import { authorizeWorkspace } from '../guards'

export function searchRoutes(ctx: AppContext) {
  const { db, limiters } = ctx
  return async (app: FastifyInstance) => {
    app.get('/api/search', { preHandler: requireAuth(ctx) }, async (request) => {
      const { user } = me(request)
      take(limiters.search, user.id)
      const { q, workspaceId } = searchQuery.parse(request.query)
      if (workspaceId) await authorizeWorkspace(db, user.id, workspaceId, 'page:read')
      return { results: await searchPages(db, user.id, searchTerms(q), workspaceId) }
    })
  }
}
