import type { VersionDto } from '@conflux/shared'
import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'

export function useVersions(pageId: string, enabled: boolean) {
  const [versions, setVersions] = useState<VersionDto[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    try {
      setVersions((await api.versions(pageId)).versions)
      setError(null)
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not load the history.')
    }
  }, [pageId])

  useEffect(() => {
    if (enabled) void reload()
  }, [enabled, reload])

  return { versions, error, reload }
}
