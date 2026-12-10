import { Mark, mergeAttributes } from '@tiptap/core'

export const Comment = Mark.create({
  name: 'comment',
  inclusive: false,
  excludes: '',
  addAttributes() {
    return {
      commentId: {
        default: null,
        renderHTML: (attributes: { commentId?: string | null }) => (attributes.commentId ? { 'data-comment-id': attributes.commentId } : {}),
      },
    }
  },
  parseHTML() {
    return []
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes({ class: 'comment-mark' }, HTMLAttributes), 0]
  },
})
