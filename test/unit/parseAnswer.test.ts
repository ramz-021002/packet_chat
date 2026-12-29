import { describe, expect, it } from 'vitest'
import { parseAnswer, parseInline, type Inline } from '../../src/client/chat/parseAnswer'

const ips = (nodes: Inline[]): string[] =>
  nodes.flatMap((n) => (n.type === 'ip' ? [n.value] : 'children' in n ? ips(n.children) : []))

describe('parseInline', () => {
  it('finds addresses in plain text, bold, code and next to punctuation', () => {
    expect(ips(parseInline('**10.0.0.66** scanned `10.0.0.20`, then 10.0.0.1:53. Done at 10.0.0.2.'))).toEqual([
      '10.0.0.66',
      '10.0.0.20',
      '10.0.0.1',
      '10.0.0.2',
    ])
  })

  it('ignores numbers that only look like addresses', () => {
    expect(ips(parseInline('version 1.2.3, 999.1.1.1, 1.2.3.4.5, 256.0.0.1'))).toEqual([])
  })

  it('keeps every character of the source', () => {
    const source = 'From 10.0.0.1 to 10.0.0.2: 5 packets'
    const rebuilt = parseInline(source).map((n) => ('value' in n ? n.value : '')).join('')
    expect(rebuilt).toBe(source)
  })
})

describe('parseAnswer', () => {
  it('builds paragraphs, headings and lists', () => {
    const blocks = parseAnswer('## Summary\nFirst.\n\n1. one\n\n2. two\n\n- three\nLast.')
    expect(blocks.map((b) => (b.type === 'list' ? `${b.ordered ? 'ol' : 'ul'}${b.items.length}` : b.type))).toEqual([
      'heading',
      'paragraph',
      'ol2',
      'ul1',
      'paragraph',
    ])
  })

  it('treats HTML, links and images as plain text', () => {
    const source = '<img src=x onerror=alert(1)> ![a](https://evil.example/?d=1) [b](javascript:alert(1))'
    expect(parseAnswer(source)).toEqual([{ type: 'paragraph', children: [{ type: 'text', value: source }] }])
  })
})
