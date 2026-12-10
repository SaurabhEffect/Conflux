import * as Y from 'yjs'

export function extractText(fragment: Y.XmlFragment): string {
  const lines: string[] = []
  collect(fragment, lines)
  return lines.join('\n')
}

function collect(parent: Y.XmlFragment | Y.XmlElement, lines: string[]) {
  const children = parent.toArray()
  if (children.some((child) => child instanceof Y.XmlText)) {
    const line = children.map(inline).join('').trim()
    if (line) lines.push(line)
    return
  }
  for (const child of children) if (child instanceof Y.XmlElement) collect(child, lines)
}

function inline(node: unknown): string {
  if (node instanceof Y.XmlText) {
    return node
      .toDelta()
      .map((op: { insert?: unknown }) => (typeof op.insert === 'string' ? op.insert : ''))
      .join('')
  }
  return node instanceof Y.XmlElement && node.nodeName === 'hardBreak' ? '\n' : ''
}
