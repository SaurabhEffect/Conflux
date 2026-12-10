import type { SearchResultDto, WorkspaceDto } from '@conflux/shared'
import { Fragment, useEffect, useId, useState } from 'react'
import { api } from '../api'
import { Dialog } from './Dialog'
import { Icon } from './Icons'

type Props = {
  workspaces: WorkspaceDto[]
  onOpen: (workspaceId: string, pageId: string) => void
  onClose: () => void
}

function highlighted(text: string, query: string) {
  const terms = query
    .split(/\s+/)
    .filter(Boolean)
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (terms.length === 0) return text
  return text.split(new RegExp(`(${terms.join('|')})`, 'giu')).map((part, index) =>
    index % 2 === 1 ? <mark key={index}>{part}</mark> : <Fragment key={index}>{part}</Fragment>,
  )
}

export function SearchPalette({ workspaces, onOpen, onClose }: Props) {
  const listId = useId()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SearchResultDto[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const [searching, setSearching] = useState(false)

  useEffect(() => {
    const text = query.trim()
    if (!text) {
      setResults(null)
      setError(null)
      setSearching(false)
      return
    }
    const controller = new AbortController()
    setResults(null)
    setSearching(true)
    const timer = window.setTimeout(() => {
      api
        .search(text, controller.signal)
        .then((answer) => {
          setResults(answer.results)
          setActive(0)
          setError(null)
          setSearching(false)
        })
        .catch((problem: Error) => {
          if (!controller.signal.aborted) {
            setError(problem.message)
            setSearching(false)
          }
        })
    }, 200)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [query])

  const several = workspaces.length > 1
  const current = results?.[active]

  function onKeyDown(event: React.KeyboardEvent) {
    if (!results || results.length === 0) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActive((index) => (index + 1) % results.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((index) => (index + results.length - 1) % results.length)
    } else if (event.key === 'Enter' && current) {
      event.preventDefault()
      onOpen(current.workspaceId, current.pageId)
    }
  }

  return (
    <Dialog title="Search" onClose={onClose} wide>
      <div className="search">
        <div className="search-input">
          <Icon name="search" size={18} />
          <input
            data-autofocus
            type="search"
            role="combobox"
            aria-label="Search pages"
            aria-expanded={Boolean(results && results.length > 0)}
            aria-controls={listId}
            aria-activedescendant={current ? `${listId}-${active}` : undefined}
            placeholder="Search every page you can read"
            maxLength={100}
            autoComplete="off"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
          />
        </div>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {searching && (
          <p className="muted search-empty" role="status">
            Searching…
          </p>
        )}
        {results?.length === 0 && !error && <p className="muted search-empty">No page matches “{query.trim()}”.</p>}
        <ul id={listId} className="search-results" role="listbox" aria-label="Results">
          {results?.map((result, index) => (
            <li
              key={result.pageId}
              role="presentation"
            >
              <button
                type="button"
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === active}
                className={`search-result${index === active ? ' active' : ''}`}
                onMouseMove={() => setActive(index)}
                onClick={() => onOpen(result.workspaceId, result.pageId)}
              >
                <span className="search-title">{highlighted(result.title || 'Untitled', query)}</span>
                {several && <span className="search-where">{result.workspaceName}</span>}
                {result.snippet && <span className="search-snippet">{highlighted(result.snippet, query)}</span>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  )
}
