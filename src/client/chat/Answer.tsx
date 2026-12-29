import { useMemo } from 'react'
import { parseAnswer, type Inline } from './parseAnswer'

interface Props {
  text: string
  /** Every address in the capture, or null while that is not known yet. */
  knownIps: Set<string> | null
  /** Set when the graph is on screen. */
  onSelectIp: ((ip: string) => void) | null
}

/** Renders a model answer as React text nodes. Addresses become buttons. */
export function Answer({ text, knownIps, onSelectIp }: Props) {
  const blocks = useMemo(() => parseAnswer(text), [text])

  const inline = (nodes: Inline[]) =>
    nodes.map((node, i) => {
      switch (node.type) {
        case 'text':
          return node.value
        case 'bold':
          return <strong key={i}>{inline(node.children)}</strong>
        case 'code':
          return <code key={i}>{inline(node.children)}</code>
        case 'ip':
          return <IpAddress key={i} ip={node.value} knownIps={knownIps} onSelectIp={onSelectIp} />
      }
    })

  return (
    <div className="chat-answer">
      {blocks.map((block, i) => {
        if (block.type === 'list') {
          const List = block.ordered ? 'ol' : 'ul'
          return (
            <List key={i}>
              {block.items.map((item, j) => (
                <li key={j}>{inline(item)}</li>
              ))}
            </List>
          )
        }
        return (
          <p key={i} className={block.type === 'heading' ? 'chat-answer-heading' : undefined}>
            {inline(block.children)}
          </p>
        )
      })}
    </div>
  )
}

function IpAddress({ ip, knownIps, onSelectIp }: { ip: string } & Omit<Props, 'text'>) {
  if (knownIps && !knownIps.has(ip)) {
    // The tools never returned this address, so the model may have made it up.
    return (
      <span className="chat-ip chat-ip--unknown" title="This address is not in the capture data">
        {ip} (not in this capture)
      </span>
    )
  }
  if (!onSelectIp) return <span className="chat-ip">{ip}</span>
  return (
    <button type="button" className="chat-ip" title="Show this host on the graph" onClick={() => onSelectIp(ip)}>
      {ip}
    </button>
  )
}
