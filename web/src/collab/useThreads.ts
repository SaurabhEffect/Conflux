import type { ThreadDto } from '@conflux/shared'
import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'

export function useThreads(pageId: string) {
  const [threads, setThreads] = useState<ThreadDto[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    try {
      setThreads((await api.comments(pageId)).threads)
      setError(null)
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not load the comments.')
    }
  }, [pageId])

  useEffect(() => {
    void reload()
  }, [reload])

  return { threads, error, reload }
}
