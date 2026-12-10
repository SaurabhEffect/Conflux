import { UUID_RE, can, pageDocName, type PageDto, type PageEvent, type Role, type VersionDto } from '@conflux/shared'
import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition, ySyncPluginKey } from '@tiptap/y-tiptap'
import type { Editor } from '@tiptap/react'
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type * as Y from 'yjs'
import { api } from '../api'
import { useSession } from '../auth'
import { useCollabDoc } from '../collab/useCollabDoc'
import { usePeers } from '../collab/usePeers'
import { useThreads } from '../collab/useThreads'
import { useVersions } from '../collab/useVersions'
import { commentIds, commentRange, removeCommentMark } from '../editor/commentMarks'
import { justCreated } from '../session'
import { useToast } from '../toast'
import { CommentsPanel, type Draft } from './CommentsPanel'
import { HistoryPanel } from './HistoryPanel'
import { Icon } from './Icons'
import { PageEditor } from './PageEditor'
import { Avatars, StatusPill } from './Presence'
import { RoleBadge } from './RoleBadge'
import { MenuButton, NotFound, Splash } from './Shell'
import { VersionPreview } from './VersionPreview'

type Props = {
  page: PageDto
  role: Role
  onRename: (title: string) => void
  onDelete: () => void
  onOpenMenu: () => void
  onHome: () => void
}

type Panel = 'comments' | 'history' | null
type PendingComment = Draft & { anchor: Y.RelativePosition; head: Y.RelativePosition }

function useAfter(active: boolean, ms: number) {
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!active) {
      setLate(false)
      return
    }
    const timer = window.setTimeout(() => setLate(true), ms)
    return () => window.clearTimeout(timer)
  }, [active, ms])
  return late
}

export function PageView({ page, role, onRename, onDelete, onOpenMenu, onHome }: Props) {
  const { user } = useSession()
  const toast = useToast()
  const [editor, setEditor] = useState<Editor | null>(null)
  const [panel, setPanel] = useState<Panel>(null)
  const [draft, setDraft] = useState<PendingComment | null>(null)
  const [activeThread, setActiveThread] = useState<string | null>(null)
  const [previewing, setPreviewing] = useState<VersionDto | null>(null)
  const [anchored, setAnchored] = useState<ReadonlySet<string>>(new Set())
  const threads = useThreads(page.id)
  const versions = useVersions(page.id, panel === 'history')
  const reloadThreads = threads.reload
  const reloadVersions = versions.reload
  const connectedOnce = useRef(false)

  const collab = useCollabDoc(pageDocName(page.id), {
    workspaceId: page.workspaceId,
    onStateless: (payload) => {
      try {
        const event = JSON.parse(payload) as Partial<PageEvent>
        if (event.type === 'comments') void reloadThreads()
        else if (event.type === 'versions') void reloadVersions()
      } catch {
        return
      }
    },
    onAuthenticated: () => {
      if (connectedOnce.current) {
        void reloadThreads()
        void reloadVersions()
      }
      connectedOnce.current = true
    },
  })
  const peers = usePeers(collab?.provider ?? null)
  const titleRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (justCreated.delete(page.id)) titleRef.current?.focus()
  }, [page.id])

  useEffect(() => {
    if (!editor) return
    const scan = () => {
      const found = commentIds(editor.state.doc)
      setAnchored((old) => (old.size === found.size && [...found].every((id) => old.has(id)) ? old : found))
    }
    scan()
    editor.on('update', scan)
    return () => {
      editor.off('update', scan)
    }
  }, [editor])

  const mayEdit = can(role, 'page:edit') && collab?.scope !== 'readonly'
  const mayComment = can(role, 'comment:create') && collab?.scope !== 'readonly'
  const offline = useAfter(Boolean(collab?.ready) && collab?.status !== 'connected', 1500)

  const liveThreads = useMemo(() => (threads.threads ?? []).filter((thread) => !thread.resolvedAt && UUID_RE.test(thread.id)), [threads.threads])
  const markStyle = useMemo(() => {
    if (liveThreads.length === 0) return ''
    const selector = (id: string) => `.doc .comment-mark[data-comment-id="${id}"]`
    const base = `${liveThreads.map((thread) => selector(thread.id)).join(',')}{background:var(--mark);border-bottom:2px solid var(--mark-line)}`
    const active = activeThread && UUID_RE.test(activeThread) ? `${selector(activeThread)}{background:var(--mark-active)}` : ''
    return base + active
  }, [liveThreads, activeThread])

  const jumpTo = useCallback(
    (id: string) => {
      setActiveThread(id)
      if (!editor) return
      const range = commentRange(editor.state.doc, id)
      if (range) editor.chain().setTextSelection(range).scrollIntoView().run()
    },
    [editor],
  )

  function beginComment() {
    if (!editor) return
    const { from, to, empty } = editor.state.selection
    const sync = ySyncPluginKey.getState(editor.state)
    if (empty || !sync) return
    setDraft({
      quote: editor.state.doc.textBetween(from, to, ' ').replace(/\s+/g, ' ').trim().slice(0, 300),
      anchor: absolutePositionToRelativePosition(from, sync.type, sync.binding.mapping),
      head: absolutePositionToRelativePosition(to, sync.type, sync.binding.mapping),
    })
    setActiveThread(null)
    setPanel('comments')
  }

  async function submitDraft(body: string) {
    if (!draft || !editor) return
    const id = crypto.randomUUID()
    await api.startThread(page.id, { id, body, quote: draft.quote })
    const sync = ySyncPluginKey.getState(editor.state)
    const from = sync ? relativePositionToAbsolutePosition(sync.doc, sync.type, draft.anchor, sync.binding.mapping) : null
    const to = sync ? relativePositionToAbsolutePosition(sync.doc, sync.type, draft.head, sync.binding.mapping) : null
    if (from !== null && to !== null && from < to) {
      editor.view.dispatch(editor.state.tr.addMark(from, to, editor.schema.marks.comment.create({ commentId: id })))
    } else {
      toast('The text you commented on was changed, so the comment is not attached to it.', 'error')
    }
    setDraft(null)
    setActiveThread(id)
    await reloadThreads()
  }

  function togglePanel(next: Exclude<Panel, null>) {
    setPanel((current) => (current === next ? null : next))
    setPreviewing(null)
    if (next === 'comments') setDraft(null)
  }

  function showPage(event: React.MouseEvent) {
    const id = (event.target as HTMLElement).closest('[data-comment-id]')?.getAttribute('data-comment-id')
    if (id && liveThreads.some((thread) => thread.id === id)) {
      setPanel('comments')
      setActiveThread(id)
    }
  }

  if (collab?.noAccess) return <NotFound onHome={onHome} onOpenMenu={onOpenMenu} />

  const open = liveThreads.length
  return (
    <section className="page">
      <header className="page-header">
        <MenuButton onClick={onOpenMenu} />
        <TitleInput value={page.title} onChange={onRename} inputRef={titleRef} readOnly={!mayEdit} />
        {!mayEdit && <RoleBadge role={role} />}
        <Avatars peers={peers} />
        <span className="only-mobile">
          <StatusPill status={collab?.status ?? 'connecting'} compact />
        </span>
        <button
          type="button"
          className={`icon-btn${panel === 'comments' ? ' is-active' : ''}`}
          aria-label="Comments"
          aria-pressed={panel === 'comments'}
          title="Comments"
          onClick={() => togglePanel('comments')}
        >
          <Icon name="comment" size={18} />
          {open > 0 && <span className="count-badge">{open}</span>}
        </button>
        <button
          type="button"
          className={`icon-btn${panel === 'history' ? ' is-active' : ''}`}
          aria-label="Version history"
          aria-pressed={panel === 'history'}
          title="Version history"
          onClick={() => togglePanel('history')}
        >
          <Icon name="history" size={18} />
        </button>
        {can(role, 'page:delete') && (
          <button type="button" className="icon-btn" aria-label="Delete page" title="Delete page" onClick={onDelete}>
            <Icon name="trash" size={18} />
          </button>
        )}
      </header>
      {!mayEdit && (
        <p className="banner" role="note">
          <Icon name="eye" size={16} />
          You can read this page, but not change it. Ask an owner for editor access.
        </p>
      )}
      {offline && (
        <p className="banner banner-offline" role="status">
          <Icon name="offline" size={16} />
          You are offline. Keep typing: your changes are saved in this browser and will merge when the connection is back
          {collab && collab.unsynced > 0 ? ` (${collab.unsynced} waiting to sync)` : ''}.
        </p>
      )}
      {markStyle && <style>{markStyle}</style>}
      <div className="page-body">
        <div className="page-main" onClick={showPage}>
          {previewing ? (
            <VersionPreview
              key={previewing.id}
              pageId={page.id}
              role={role}
              version={previewing}
              onClose={() => setPreviewing(null)}
              onRestored={() => {
                setPreviewing(null)
                toast('The page is back to that version.')
                void reloadVersions()
              }}
            />
          ) : collab?.ready ? (
            <PageEditor
              pageId={page.id}
              doc={collab.doc}
              provider={collab.provider}
              user={{ name: user.displayName, color: user.cursorColor }}
              editable={mayEdit}
              onEditor={setEditor}
              onComment={mayComment ? beginComment : undefined}
            />
          ) : (
            <Splash />
          )}
        </div>
        {panel && (
          <aside className="side-panel" aria-label={panel === 'comments' ? 'Comments' : 'Version history'}>
            <div className="panel-head">
              <h2>{panel === 'comments' ? 'Comments' : 'History'}</h2>
              <button type="button" className="icon-btn" aria-label="Close panel" onClick={() => setPanel(null)}>
                <Icon name="close" size={16} />
              </button>
            </div>
            {panel === 'comments' ? (
              <CommentsPanel
                pageId={page.id}
                role={role}
                userId={user.id}
                threads={threads.threads}
                error={threads.error}
                anchored={anchored}
                draft={draft}
                activeId={activeThread}
                onActivate={jumpTo}
                onSubmitDraft={submitDraft}
                onCancelDraft={() => setDraft(null)}
                onChanged={() => void reloadThreads()}
                onThreadDeleted={(id) => {
                  if (editor && can(role, 'page:edit')) removeCommentMark(editor, id)
                  setActiveThread((current) => (current === id ? null : current))
                }}
              />
            ) : (
              <HistoryPanel
                pageId={page.id}
                role={role}
                versions={versions.versions}
                error={versions.error}
                selectedId={previewing?.id ?? null}
                onSelect={setPreviewing}
                onSaved={() => void reloadVersions()}
              />
            )}
          </aside>
        )}
      </div>
    </section>
  )
}

function TitleInput({
  value,
  onChange,
  inputRef,
  readOnly,
}: {
  value: string
  onChange: (title: string) => void
  inputRef: RefObject<HTMLInputElement | null>
  readOnly: boolean
}) {
  const [draft, setDraft] = useState(value)
  const typing = useRef(false)
  useEffect(() => {
    if (!typing.current) setDraft(value)
  }, [value])
  return (
    <input
      ref={inputRef}
      className="title-input"
      value={draft}
      placeholder="Untitled"
      aria-label="Page title"
      maxLength={120}
      readOnly={readOnly}
      onFocus={() => {
        typing.current = true
      }}
      onBlur={() => {
        typing.current = false
        setDraft(value)
      }}
      onChange={(event) => {
        setDraft(event.target.value)
        onChange(event.target.value)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          document.querySelector<HTMLElement>('.doc')?.focus() // jump into the text
        }
      }}
    />
  )
}
