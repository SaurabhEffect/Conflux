import type { Editor } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'

function withMark(doc: Node, visit: (id: string, from: number, to: number) => void) {
  doc.descendants((node, pos) => {
    for (const mark of node.marks) if (mark.type.name === 'comment' && mark.attrs.commentId) visit(String(mark.attrs.commentId), pos, pos + node.nodeSize)
  })
}

export function commentIds(doc: Node): Set<string> {
  const ids = new Set<string>()
  withMark(doc, (id) => ids.add(id))
  return ids
}

export function commentRange(doc: Node, id: string): { from: number; to: number } | null {
  let range: { from: number; to: number } | null = null
  withMark(doc, (found, from, to) => {
    if (found === id) range = { from: range ? Math.min(range.from, from) : from, to: range ? Math.max(range.to, to) : to }
  })
  return range
}

export function removeCommentMark(editor: Editor, id: string) {
  const mark = editor.schema.marks.comment.create({ commentId: id })
  const range = commentRange(editor.state.doc, id)
  if (range) editor.view.dispatch(editor.state.tr.removeMark(range.from, range.to, mark))
}
