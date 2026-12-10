import { LIMITS, can, type CommentDto, type Role, type ThreadDto } from '@conflux/shared'
import { useState } from 'react'
import { api } from '../api'
import { formatWhen, initialOf } from '../util'
import { useAction } from './useAction'

export type Draft = { quote: string }

type Props = {
  pageId: string
  role: Role
  userId: string
  threads: ThreadDto[] | null
  error: string | null
  anchored: ReadonlySet<string>
  draft: Draft | null
  activeId: string | null
  onActivate: (id: string) => void
  onSubmitDraft: (body: string) => Promise<void>
  onCancelDraft: () => void
  onChanged: () => void
  onThreadDeleted: (id: string) => void
}

function Author({ comment }: { comment: CommentDto }) {
  const name = comment.author?.displayName ?? 'Former member'
  return (
    <div className="comment-head">
      <span className="avatar" style={{ background: comment.author?.cursorColor ?? 'var(--faint)' }} aria-hidden="true">
        {initialOf(name)}
      </span>
      <span className="comment-author">{name}</span>
      <span className="small muted">{formatWhen(comment.createdAt)}</span>
    </div>
  )
}

function Composer({ label, submit, cancel, autoFocus = false }: { label: string; submit: (body: string) => Promise<void>; cancel?: () => void; autoFocus?: boolean }) {
  const [body, setBody] = useState('')
  const { busy, error, run } = useAction()

  async function send(event: React.FormEvent) {
    event.preventDefault()
    if (!body.trim()) return
    const done = await run(() => submit(body))
    if (done) setBody('')
  }

  return (
    <form className="composer" onSubmit={(event) => void send(event)}>
      <textarea
        aria-label={label}
        placeholder={label}
        rows={2}
        maxLength={LIMITS.commentBodyMax}
        value={body}
        autoFocus={autoFocus}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void send(event)
        }}
      />
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="composer-actions">
        {cancel && (
          <button type="button" className="btn-secondary btn-small" onClick={cancel}>
            Cancel
          </button>
        )}
        <button type="submit" className="btn-primary btn-small" disabled={busy || !body.trim()}>
          {busy ? 'Sending…' : 'Send'}
        </button>
      </div>
    </form>
  )
}

function Thread({ thread, props }: { thread: ThreadDto; props: Props }) {
  const { pageId, role, userId, anchored, activeId, onActivate, onChanged, onThreadDeleted } = props
  const { busy, error, run } = useAction()
  const mayReply = can(role, 'comment:create')
  const mayResolve = can(role, 'comment:resolve')
  const mayDelete = (comment: CommentDto) => can(role, 'comment:delete') && (role === 'owner' || comment.author?.id === userId)
  const resolved = thread.resolvedAt !== null

  async function change(task: () => Promise<unknown>, after?: () => void) {
    if (await run(task)) {
      after?.()
      onChanged()
    }
  }

  return (
    <li className={`thread${thread.id === activeId ? ' active' : ''}${resolved ? ' resolved' : ''}`} data-thread={thread.id}>
      <button type="button" className="thread-quote" onClick={() => onActivate(thread.id)} aria-label={`Show the text “${thread.quote}” in the page`}>
        {thread.quote || 'Comment'}
      </button>
      {!anchored.has(thread.id) && !resolved && <p className="small muted">The text this comment was about has been changed or removed.</p>}
      <Author comment={thread} />
      <p className="comment-body">{thread.body}</p>
      {thread.replies.map((reply) => (
        <div key={reply.id} className="reply">
          <Author comment={reply} />
          <p className="comment-body">{reply.body}</p>
          {mayDelete(reply) && (
            <button type="button" className="link-btn small" disabled={busy} onClick={() => void change(() => api.deleteComment(pageId, reply.id))}>
              Delete
            </button>
          )}
        </div>
      ))}
      {resolved && <p className="small muted">Resolved {formatWhen(thread.resolvedAt!)}</p>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="thread-actions">
        {mayResolve && (
          <button type="button" className="btn-secondary btn-small" disabled={busy} onClick={() => void change(() => api.resolveThread(pageId, thread.id, !resolved))}>
            {resolved ? 'Reopen' : 'Resolve'}
          </button>
        )}
        {mayDelete(thread) && (
          <button type="button" className="link-btn small" disabled={busy} onClick={() => void change(() => api.deleteComment(pageId, thread.id), () => onThreadDeleted(thread.id))}>
            Delete thread
          </button>
        )}
      </div>
      {mayReply && !resolved && <Composer label="Reply" submit={async (body) => void (await api.reply(pageId, thread.id, body), onChanged())} />}
    </li>
  )
}

export function CommentsPanel(props: Props) {
  const { role, threads, error, draft, onSubmitDraft, onCancelDraft } = props
  const [showResolved, setShowResolved] = useState(false)
  const open = threads?.filter((thread) => !thread.resolvedAt) ?? []
  const resolved = threads?.filter((thread) => thread.resolvedAt) ?? []
  const shown = showResolved ? [...open, ...resolved] : open

  return (
    <div className="panel-body">
      {draft && (
        <div className="thread draft">
          <p className="thread-quote static">{draft.quote}</p>
          <Composer label="Write a comment" submit={onSubmitDraft} cancel={onCancelDraft} autoFocus />
        </div>
      )}
      {!draft && can(role, 'comment:create') && <p className="small muted">Select some text in the page, then press the comment button in the toolbar.</p>}
      {!draft && !can(role, 'comment:create') && <p className="small muted">You can read the comments. Editors and owners can write them.</p>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {threads === null && !error && <p className="muted small">Loading…</p>}
      {threads && open.length === 0 && !draft && <p className="muted small">No open comments.</p>}
      {resolved.length > 0 && (
        <label className="small show-resolved">
          <input type="checkbox" checked={showResolved} onChange={(event) => setShowResolved(event.target.checked)} />
          Show resolved ({resolved.length})
        </label>
      )}
      <ul className="thread-list" aria-label="Comments">
        {shown.map((thread) => (
          <Thread key={thread.id} thread={thread} props={props} />
        ))}
      </ul>
    </div>
  )
}
