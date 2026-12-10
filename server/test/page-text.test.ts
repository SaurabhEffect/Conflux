import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { PAGE_TEXT_FIELD } from '@conflux/shared'
import * as Y from 'yjs'
import { extractText } from '../src/pages/text'
import { replaceContent } from '../src/pages/versions'

function docWith(build: (fragment: Y.XmlFragment) => void) {
  const doc = new Y.Doc()
  build(doc.getXmlFragment(PAGE_TEXT_FIELD))
  return doc
}

function block(name: string, ...children: Array<Y.XmlElement | Y.XmlText | string>) {
  const element = new Y.XmlElement(name)
  element.insert(0, children.map((child) => (typeof child === 'string' ? new Y.XmlText(child) : child)))
  return element
}

describe('extractText', () => {
  it('reads paragraphs, headings, nested lists and code blocks, one line each', () => {
    const doc = docWith((fragment) =>
      fragment.push([
        block('heading', 'Title'),
        block('paragraph', 'First line'),
        block('bulletList', block('listItem', block('paragraph', 'one')), block('listItem', block('paragraph', 'two'))),
        block('codeBlock', 'let x = 1'),
        block('paragraph'),
      ]),
    )
    assert.equal(extractText(doc.getXmlFragment(PAGE_TEXT_FIELD)), 'Title\nFirst line\none\ntwo\nlet x = 1')
  })

  it('keeps the words of formatted text and drops the formatting', () => {
    const doc = docWith((fragment) => {
      const text = new Y.XmlText()
      const paragraph = block('paragraph', text)
      fragment.push([paragraph])
      text.insert(0, 'plain ')
      text.insert(6, 'bold', { bold: {} })
      text.insert(10, ' end')
    })
    assert.equal(extractText(doc.getXmlFragment(PAGE_TEXT_FIELD)), 'plain bold end')
  })

  it('turns a hard break into a new line and keeps Devanagari and Hinglish as they are', () => {
    const doc = docWith((fragment) => fragment.push([block('paragraph', 'नमस्ते दुनिया', block('hardBreak'), 'kal exam hai')]))
    assert.equal(extractText(doc.getXmlFragment(PAGE_TEXT_FIELD)), 'नमस्ते दुनिया\nkal exam hai')
  })

  it('is empty for an empty page', () => {
    assert.equal(extractText(new Y.Doc().getXmlFragment(PAGE_TEXT_FIELD)), '')
  })
})

describe('replaceContent', () => {
  const saved = (doc: Y.Doc) => Y.encodeStateAsUpdate(doc)

  it('makes the live page read exactly like the old version, formatting and comment marks included', () => {
    const old = docWith((fragment) => {
      const text = new Y.XmlText()
      fragment.push([block('heading', 'Old title'), block('paragraph', text)])
      text.insert(0, 'marked', { 'comment--abc': { commentId: 'abc' }, bold: {} })
    })
    const live = docWith((fragment) => fragment.push([block('paragraph', 'something newer')]))
    const before = Y.encodeStateVector(live)
    replaceContent(live, saved(old))
    assert.equal(live.getXmlFragment(PAGE_TEXT_FIELD).toString(), old.getXmlFragment(PAGE_TEXT_FIELD).toString())
    assert.ok(Y.encodeStateAsUpdate(live, before).byteLength > 0, 'the restore is an ordinary edit that other copies can receive')
  })

  it('reaches another copy of the page as a normal update, with no second copy of the text', () => {
    const live = docWith((fragment) => fragment.push([block('paragraph', 'keep me not')]))
    const other = new Y.Doc()
    Y.applyUpdate(other, saved(live))
    const old = docWith((fragment) => fragment.push([block('paragraph', 'old')]))
    replaceContent(live, saved(old))
    Y.applyUpdate(other, saved(live))
    assert.equal(extractText(other.getXmlFragment(PAGE_TEXT_FIELD)), 'old')
    assert.equal(other.getXmlFragment(PAGE_TEXT_FIELD).length, 1)
  })
})
