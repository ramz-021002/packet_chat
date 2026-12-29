/**
 * A very small Markdown reader for model answers. It produces plain data that
 * React renders as text, so no HTML from the model is ever interpreted. Links
 * and images are left as typed on purpose: a fetched image or a clicked link
 * could carry capture data to another site.
 */

export type Inline =
  | { type: 'text'; value: string }
  | { type: 'ip'; value: string }
  | { type: 'bold'; children: Inline[] }
  | { type: 'code'; children: Inline[] }

export type Block =
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'heading'; children: Inline[] }
  | { type: 'list'; ordered: boolean; items: Inline[][] }

const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)'
const IP = new RegExp(`(?<![\\d.])(?:${OCTET}\\.){3}${OCTET}(?!\\d|\\.\\d)`, 'g')
const MARKS = /\*\*([^*\n]+)\*\*|`([^`\n]+)`/g

export function parseAnswer(source: string): Block[] {
  const blocks: Block[] = []
  let paragraph: string[] = []
  let list: Extract<Block, { type: 'list' }> | null = null

  const endParagraph = () => {
    if (paragraph.length > 0) blocks.push({ type: 'paragraph', children: parseInline(paragraph.join('\n')) })
    paragraph = []
  }

  for (const line of source.split('\n')) {
    const item = /^\s*(?:([-*•])|\d{1,3}[.)])\s+(.*)$/.exec(line)
    const heading = /^#{1,6}\s+(.*)$/.exec(line)
    if (item) {
      endParagraph()
      const ordered = item[1] === undefined
      if (!list || list.ordered !== ordered) {
        list = { type: 'list', ordered, items: [] }
        blocks.push(list)
      }
      list.items.push(parseInline(item[2]))
      continue
    }
    if (line.trim() === '') {
      // A blank line between two items does not end the list.
      endParagraph()
      continue
    }
    list = null
    if (heading) {
      endParagraph()
      blocks.push({ type: 'heading', children: parseInline(heading[1]) })
    } else {
      paragraph.push(line)
    }
  }
  endParagraph()
  return blocks
}

export function parseInline(source: string): Inline[] {
  const out: Inline[] = []
  let last = 0
  for (const match of source.matchAll(MARKS)) {
    out.push(...splitIps(source.slice(last, match.index)))
    out.push(
      match[1] !== undefined
        ? { type: 'bold', children: splitIps(match[1]) }
        : { type: 'code', children: splitIps(match[2]) },
    )
    last = match.index + match[0].length
  }
  out.push(...splitIps(source.slice(last)))
  return out
}

function splitIps(source: string): Inline[] {
  const out: Inline[] = []
  let last = 0
  for (const match of source.matchAll(IP)) {
    if (match.index > last) out.push({ type: 'text', value: source.slice(last, match.index) })
    out.push({ type: 'ip', value: match[0] })
    last = match.index + match[0].length
  }
  if (last < source.length) out.push({ type: 'text', value: source.slice(last) })
  return out
}
