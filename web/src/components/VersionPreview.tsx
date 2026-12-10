import { PAGE_TEXT_FIELD, can, type Role, type VersionDto } from '@conflux/shared'
import { Collaboration } from '@tiptap/extension-collaboration'
import { EditorContent, useEditor } from '@tiptap/react'
import { useEffect, useState } from 'react'
import * as Y from 'yjs'
import { api } from '../api'
import { createSchemaExtensions } from '../editor/extensions'
import { formatWhen } from '../util'
import { Splash } from './Shell'
import { useAction } from './useAction'

type Props = {
  pageId: string
  role: Role
  version: VersionDto
  onClose: () => void
  onRestored: () => void
}

function decode(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
}

function Frozen({ doc }: { doc: Y.Doc }) {
  const editor = useEditor({
    editable: false,
    extensions: [...createSchemaExtensions(), Collaboration.configure({ document: doc, field: PAGE_TEXT_FIELD })],
    editorProps: { attributes: { class: 'doc', 'aria-label': 'Old version of the page', 'aria-readonly': 'true' } },
  })
  return (
    <div className="page-scroll">
      <div className="doc-wrap">
        <EditorContent editor={editor} />
      </div>
    </div>
  )
}

export function VersionPreview({ pageId, role, version, onClose, onRestored }: Props) {
  const [doc, setDoc] = useState<Y.Doc | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const { busy, error, run } = useAction()

  useEffect(() => {
    let alive = true
    const copy = new Y.Doc()
    setDoc(null)
    setProblem(null)
    api
      .version(pageId, version.id)
      .then((detail) => {
        Y.applyUpdate(copy, decode(detail.state))
        if (alive) setDoc(copy)
      })
      .catch((failure: Error) => {
        if (alive) setProblem(failure.message)
      })
    return () => {
      alive = false
      copy.destroy()
    }
  }, [pageId, version.id])

  async function restore() {
    if (!window.confirm('Put the page back to this version? Everyone who has it open will see the change. The page as it is now is kept in the history.')) return
    const done = await run(() => api.restoreVersion(pageId, version.id))
    if (done) onRestored()
  }

  return (
    <div className="preview">
      <div className="preview-bar" role="region" aria-label="Version preview">
        <span>
          <strong>{version.label || 'Old version'}</strong>
          <span className="muted small"> · {formatWhen(version.createdAt)}</span>
        </span>
        <span className="preview-actions">
          {can(role, 'version:restore') && (
            <button type="button" className="btn-primary btn-small" disabled={busy || !doc} onClick={() => void restore()}>
              Restore this version
            </button>
          )}
          <button type="button" className="btn-secondary btn-small" onClick={onClose}>
            Back to the page
          </button>
        </span>
      </div>
      {(error || problem) && (
        <p className="form-error preview-error" role="alert">
          {error ?? problem}
        </p>
      )}
      {doc ? <Frozen key={version.id} doc={doc} /> : !problem && <Splash />}
    </div>
  )
}
