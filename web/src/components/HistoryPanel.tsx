import { can, type Role, type VersionDto } from '@conflux/shared'
import { useState } from 'react'
import { api } from '../api'
import { formatWhen } from '../util'
import { useAction } from './useAction'

type Props = {
  pageId: string
  role: Role
  versions: VersionDto[] | null
  error: string | null
  selectedId: string | null
  onSelect: (version: VersionDto) => void
  onSaved: () => void
}

const KIND_LABEL: Record<VersionDto['kind'], string> = {
  manual: 'Saved version',
  auto: 'Automatic checkpoint',
  before_restore: 'Before a restore',
}

export function HistoryPanel({ pageId, role, versions, error, selectedId, onSelect, onSaved }: Props) {
  const [label, setLabel] = useState('')
  const { busy, error: saveError, run } = useAction()

  async function save(event: React.FormEvent) {
    event.preventDefault()
    const done = await run(() => api.saveVersion(pageId, label))
    if (done) {
      setLabel('')
      onSaved()
    }
  }

  return (
    <div className="panel-body">
      {can(role, 'version:create') && (
        <form className="version-form" onSubmit={(event) => void save(event)}>
          <label htmlFor="version-label" className="small muted">
            Keep a copy of the page as it is now
          </label>
          <div className="version-row">
            <input
              id="version-label"
              value={label}
              maxLength={80}
              placeholder="Name it (optional)"
              onChange={(event) => setLabel(event.target.value)}
            />
            <button type="submit" className="btn-primary btn-small" disabled={busy}>
              Save version
            </button>
          </div>
          {saveError && (
            <p className="form-error" role="alert">
              {saveError}
            </p>
          )}
        </form>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {versions === null && !error && <p className="muted small">Loading…</p>}
      {versions?.length === 0 && <p className="muted small">No versions yet. Press “Save version” to keep one, or just keep writing: checkpoints are saved for you.</p>}
      <ul className="version-list" aria-label="Versions">
        {versions?.map((version) => (
          <li key={version.id}>
            <button type="button" className={version.id === selectedId ? 'active' : undefined} aria-pressed={version.id === selectedId} onClick={() => onSelect(version)}>
              <span className="version-name">{version.label || KIND_LABEL[version.kind]}</span>
              <span className="small muted">
                {formatWhen(version.createdAt)}
                {version.author ? ` · ${version.author.displayName}` : ''}
                {version.label ? ` · ${KIND_LABEL[version.kind].toLowerCase()}` : ''}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
